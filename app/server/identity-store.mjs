import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Secret, TOTP } from 'otpauth'
import { audit } from './database.mjs'

export const capabilities = ['edit', 'review', 'publish', 'accounts', 'audit']
export const firstGrants = [
  ['edit', 'accounts', 'audit'],
  ['review', 'publish', 'accounts', 'audit'],
]
export const minutes = (n) => n * 60_000
export const randomToken = () => randomBytes(32).toString('base64url')
export const digest = (config, domain, value) =>
  createHmac('sha256', config.secret)
    .update(domain + '\0')
    .update(value)
    .digest('hex')
export function emailOf(raw) {
  const email = typeof raw === 'string' ? raw.trim().normalize('NFKC').toLowerCase() : ''
  return email.length <= 254 && /^[^@\s/<>]+@[^@\s/<>.]+(?:\.[^@\s/<>.]+)+$/.test(email) ? email : ''
}

export function installIdentity(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','admin')),
      status TEXT NOT NULL CHECK(status IN ('pending','active','disabled','deleted','invited')),
      password_hash TEXT, mfa TEXT, last_counter INTEGER NOT NULL DEFAULT -1,
      terms_version TEXT, privacy_version TEXT, accepted_at INTEGER,
      verified_at INTEGER, created_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS user_caps (
      user_id TEXT NOT NULL REFERENCES users(id), cap TEXT NOT NULL,
      granted_at INTEGER NOT NULL, PRIMARY KEY(user_id,cap)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, checked_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS identity_tokens (
      digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), purpose TEXT NOT NULL,
      expires_at INTEGER NOT NULL, used_at INTEGER, secret TEXT, request_id TEXT
    );
    CREATE INDEX IF NOT EXISTS identity_user ON identity_tokens(user_id,purpose);
    CREATE INDEX IF NOT EXISTS identity_expiry ON identity_tokens(expires_at);
    CREATE TABLE IF NOT EXISTS access_requests (
      id TEXT PRIMARY KEY, initiator TEXT NOT NULL REFERENCES users(id),
      target TEXT NOT NULL REFERENCES users(id), target_revision INTEGER NOT NULL,
      role TEXT NOT NULL, caps TEXT NOT NULL, reason TEXT NOT NULL, state TEXT NOT NULL,
      created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, approver TEXT, decided_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS identity_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
}

// Keep hashing work outside SQLite transactions. Limit simultaneous memory use.
const derive = promisify(scrypt)
let busy = 0
export async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  if (busy >= 3) throw Object.assign(new Error('身份验证繁忙，请稍后重试'), { status: 429 })
  busy++
  try {
    const key = await derive(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 })
    return 'scrypt-v1$' + salt + '$' + key.toString('hex')
  } finally {
    busy--
  }
}

export async function validPassword(password, saved) {
  const salt = saved?.split('$')[1]
  const result = await passwordHash(password, salt)
  return Boolean(
    saved && result.length === saved.length && timingSafeEqual(Buffer.from(result), Buffer.from(saved)),
  )
}

function encryptionKey(config) {
  return Buffer.from(digest(config, 'mfa', 'aes-256-gcm-v1'), 'hex')
}

function newFactor(config, id) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(config), iv)
  cipher.setAAD(Buffer.from(id))
  const encrypted = Buffer.concat([cipher.update(new Secret({ size: 20 }).base32), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}

export function otpFor(config, row, sealed = row.mfa) {
  const buffer = Buffer.from(sealed, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(config), buffer.subarray(0, 12))
  decipher.setAAD(Buffer.from(row.id))
  decipher.setAuthTag(buffer.subarray(12, 28))
  const base32 = Buffer.concat([decipher.update(buffer.subarray(28)), decipher.final()]).toString()
  return new TOTP({
    issuer: 'Sixuan',
    label: row.email,
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(base32),
  })
}

export function getUser(db, id) {
  return db.prepare('SELECT * FROM users WHERE id=?').get(id)
}

export function getCaps(db, id) {
  return db
    .prepare('SELECT cap FROM user_caps WHERE user_id=? ORDER BY cap')
    .all(id)
    .map((row) => row.cap)
}

export function grant(db, id, caps) {
  db.prepare('DELETE FROM user_caps WHERE user_id=?').run(id)
  const add = db.prepare('INSERT INTO user_caps(user_id,cap,granted_at) VALUES (?,?,?)')
  for (const cap of caps) add.run(id, cap, Date.now())
}

export function endAccess(db, id) {
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(id)
  db.prepare('DELETE FROM identity_tokens WHERE user_id=?').run(id)
}

// No HTTP endpoint reads this directory. Only a local operator can inspect a
// simulated message. URL fragments do not reach the server access log.
function mail(config, user, subject, path = '', token = '', expiresAt = null) {
  if (!config.local && config.mailMode !== 'file') throw new Error('未配置邮件交付方式')
  mkdirSync(config.mailDir, { recursive: true, mode: 0o700 })
  const record = {
    to: user.email,
    subject,
    createdAt: Date.now(),
    expiresAt,
    url: token ? config.origin + '/account/' + path + '#token=' + token : '',
  }
  writeFileSync(
    join(config.mailDir, Date.now() + '-' + randomUUID() + '.json'),
    JSON.stringify(record, null, 2),
    { flag: 'wx', mode: 0o600 },
  )
}

export function notifyReset(config, user) {
  mail(config, user, '密码已重置，所有设备均已退出。如非本人操作，请联系管理员。')
}

export function issue(db, config, user, purpose, requestId = null) {
  const expiry = { verify: 30, reset: 15, invite: 1440 }
  const subjects = { verify: '验证邮箱', reset: '重置密码', invite: '绑定管理员身份与动态口令' }
  const token = randomToken()
  const now = Date.now()
  const expires = now + minutes(expiry[purpose])
  const secret = purpose === 'invite' ? newFactor(config, user.id) : null
  db.prepare('DELETE FROM identity_tokens WHERE expires_at<=? OR (user_id=? AND purpose=?)').run(
    now,
    user.id,
    purpose,
  )
  db.prepare(
    'INSERT INTO identity_tokens(digest,user_id,purpose,expires_at,secret,request_id) VALUES (?,?,?,?,?,?)',
  ).run(digest(config, purpose, token), user.id, purpose, expires, secret, requestId)
  mail(config, user, subjects[purpose], purpose, token, expires)
}

// Local CLI only. Once the two-person roster is sealed, only an outstanding
// invitation on that exact roster can be reissued. Active factors never change.
export function inviteAdmins(db, config, emails, reissue = false) {
  // This function is invoked by the local CLI only, never an HTTP route.
  const roster = emails.map(emailOf)
  if (roster.length !== 2 || !roster.every(Boolean) || new Set(roster).size !== 2) {
    throw new Error('需指定两位不同的管理员邮箱')
  }
  installIdentity(db)
  db.exec('BEGIN IMMEDIATE')
  try {
    const stored = db.prepare("SELECT value FROM identity_settings WHERE key='roster'").get()
    const fingerprint = digest(config, 'roster', JSON.stringify(roster))
    if (stored && (!reissue || stored.value !== fingerprint)) throw new Error('初始名册已锁定')
    if (!stored && reissue) throw new Error('尚无待重新发送的邀请')
    if (!stored) db.prepare("INSERT INTO identity_settings VALUES ('roster',?)").run(fingerprint)
    let count = 0
    for (const [index, email] of roster.entries()) {
      let user = db.prepare('SELECT * FROM users WHERE email=?').get(email)
      if (stored) {
        if (user?.status !== 'invited') continue
      } else {
        if (user) throw new Error('名册与已有账号冲突，请核实后重新初始化')
        const id = randomUUID()
        db.prepare(
          "INSERT INTO users(id,email,name,role,status,created_at) VALUES (?,?,?,'admin','invited',?)",
        ).run(id, email, index === 0 ? '编辑管理员' : '审核管理员', Date.now())
        grant(db, id, firstGrants[index])
        if (index === 0)
          db.prepare("INSERT INTO identity_settings(key,value) VALUES('import-editor',?)").run(id)
        audit(
          { db, requestId: randomUUID() },
          'roster.invite',
          id,
          null,
          { grants: firstGrants[index] },
          '本机受控名册初始化',
        )
        user = getUser(db, id)
      }
      issue(db, config, user, 'invite')
      count++
    }
    if (!count) throw new Error('两位管理员均已激活，初始化入口已关闭')
    db.exec('COMMIT')
    return count
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
