import { randomUUID, timingSafeEqual } from 'node:crypto'
import { handleAccounts, ensurePromotion } from './identity-access.mjs'
import {
  digest,
  emailOf,
  endAccess,
  getCaps,
  getUser,
  grant,
  installIdentity,
  issue,
  minutes,
  notifyReset,
  otpFor,
  passwordHash,
  randomToken,
  validPassword,
} from './identity-store.mjs'

const cookieName = 'sixuan_session'
const safeText = (value) => (typeof value === 'string' ? value.trim() : '')
const safePassword = (value) => (typeof value === 'string' && value.length <= 128 ? value : '')
const publicUser = (db, account) => ({
  id: account.id,
  name: account.name,
  email: account.email,
  role: account.role,
  caps: account.role === 'admin' ? getCaps(db, account.id) : [],
})

function requireAgreement(ctx) {
  if (ctx.body.terms !== '1.0' || ctx.body.privacy !== '1.0') ctx.fail(400, '请先确认服务条款和隐私告知')
}

function newPassword(ctx) {
  const value = safePassword(ctx.body.password)
  if (value.trim().length < 12) ctx.fail(400, '密码长度须为 12 至 128 个字符')
  return value
}

function profileName(ctx, fallback = '') {
  const name = safeText(ctx.body.name) || fallback
  if (!name || name.length > 48 || /[\p{Cc}]/u.test(name)) ctx.fail(400, '昵称须为 1 至 48 个字符')
  return name
}

function requireUser(ctx) {
  if (!ctx.user) ctx.fail(401, '请先登录')
  return ctx.user
}

function cookie(ctx, value, seconds) {
  const secure = ctx.config.origin.startsWith('https://') || !ctx.config.local
  ctx.res.setHeader(
    'Set-Cookie',
    `${cookieName}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`,
  )
}

function openSession(ctx, account, prior = null) {
  const { db, config } = ctx
  if (ctx.session) db.prepare('DELETE FROM sessions WHERE id=?').run(ctx.session.id)
  const now = Date.now()
  const end = prior?.expires_at ?? now + minutes(account.role === 'admin' ? 480 : 7 * 24 * 60)
  const token = randomToken()
  db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(now)
  db.prepare(
    'INSERT INTO sessions(id,user_id,created_at,last_seen,checked_at,expires_at) VALUES (?,?,?,?,?,?)',
  ).run(digest(config, 'session', token), account.id, prior?.created_at ?? now, now, now, end)
  cookie(ctx, token, Math.ceil((end - now) / 1000))
  ctx.user = publicUser(db, account)
  ctx.csrf = digest(config, 'csrf', token)
}

function clearSession(ctx) {
  if (ctx.session) ctx.db.prepare('DELETE FROM sessions WHERE id=?').run(ctx.session.id)
  cookie(ctx, '', 0)
  ctx.user = null
  ctx.csrf = ''
}

function sessionState(ctx) {
  return { user: ctx.user, csrf: ctx.csrf }
}

function tokenFor(ctx, purpose) {
  const token = safeText(ctx.body.token)
  const row = ctx.db
    .prepare(
      'SELECT * FROM identity_tokens WHERE digest=? AND purpose=? AND used_at IS NULL AND expires_at>?',
    )
    .get(digest(ctx.config, purpose, token), purpose, Date.now())
  if (!row) ctx.fail(400, '链接无效、已使用或已过期')
  return row
}

function consume(ctx, row) {
  const now = Date.now()
  const result = ctx.db
    .prepare(
      'UPDATE identity_tokens SET used_at=?,secret=NULL WHERE digest=? AND used_at IS NULL AND expires_at>?',
    )
    .run(now, row.digest, now)
  if (!result.changes) ctx.fail(409, '此链接已失效')
}

function factorCounter(ctx, account, sealed = account.mfa) {
  const token = safeText(ctx.body.otp)
  if (!sealed || !/^\d{6}$/.test(token)) ctx.fail(403, '需要六位动态口令', 'MFA')
  const totp = otpFor(ctx.config, account, sealed)
  const timestamp = Date.now()
  const delta = totp.validate({ token, timestamp, window: 1 })
  const counter = Math.floor(timestamp / 30000) + delta
  if (delta === null || counter <= account.last_counter) {
    ctx.fail(403, '动态口令无效或已使用，请等待下一组口令', 'MFA')
  }
  return counter
}

// Recheck state after asynchronous scrypt and consume the TOTP inside the write transaction.
function activeAfterHash(ctx, expected) {
  const account = getUser(ctx.db, expected.id)
  if (
    !account ||
    account.status !== 'active' ||
    account.revision !== expected.revision ||
    account.password_hash !== expected.password_hash
  )
    ctx.fail(409, '账号状态已变更，请重试')
  if (account.role === 'admin') {
    const counter = factorCounter(ctx, account)
    ctx.db.prepare('UPDATE users SET last_counter=? WHERE id=?').run(counter, account.id)
  }
  return account
}

function invite(ctx) {
  const token = tokenFor(ctx, 'invite')
  const account = getUser(ctx.db, token.user_id)
  if (token.request_id) {
    const request = ensurePromotion(ctx, token.request_id, account)
    return { token, account, request }
  }
  if (account?.status !== 'invited' || account.role !== 'admin') ctx.fail(403, '邀请已撤回')
  return { token, account, request: null }
}

async function activate(ctx) {
  const { db, body } = ctx
  const { account, request } = invite(ctx)
  let hash = account.password_hash
  if (request) {
    if (!(await validPassword(safePassword(body.password), hash))) ctx.fail(403, '当前密码不正确')
  } else {
    requireAgreement(ctx)
    hash = await passwordHash(newPassword(ctx))
  }
  ctx.tx(() => {
    const current = invite(ctx)
    if (current.account.revision !== account.revision) ctx.fail(409, '账号状态已变更')
    const counter = factorCounter(ctx, current.account, current.token.secret)
    consume(ctx, current.token)
    if (current.request) {
      grant(db, account.id, JSON.parse(current.request.caps))
      db.prepare("UPDATE access_requests SET state='applied' WHERE id=?").run(current.request.id)
    }
    const now = Date.now()
    db.prepare(
      `UPDATE users SET name=?, role='admin', status='active', verified_at=COALESCE(verified_at,?),
      terms_version='1.0',privacy_version='1.0',accepted_at=COALESCE(accepted_at,?), password_hash=?,
      mfa=?, last_counter=?, revision=revision+1 WHERE id=?`,
    ).run(profileName(ctx, account.name), now, now, hash, current.token.secret, counter, account.id)
    endAccess(db, account.id)
    openSession(ctx, getUser(db, account.id))
    ctx.audit('admin.activate', account.id, null, { caps: ctx.user.caps })
  })
}

function throttle(config) {
  const limits = new Map()
  return (ctx, lane, subject, max = 8) => {
    const now = Date.now()
    if (limits.size > 100) for (const [key, entry] of limits) if (entry.until <= now) limits.delete(key)
    for (const [value, count] of [
      ['ip:' + ctx.req.socket.remoteAddress, max * 8],
      ['subject:' + subject, max],
    ]) {
      const key = digest(config, lane, value)
      let entry = limits.get(key)
      if (!entry || entry.until <= now) {
        if (limits.size > 10000) ctx.fail(429, '操作繁忙，请稍后再试')
        limits.set(key, (entry = { until: now + minutes(10), count: 0 }))
      }
      if (++entry.count > count) ctx.fail(429, '操作过于频繁，请稍后再试')
    }
  }
}

export function createIdentity(db, config) {
  installIdentity(db)
  const limit = throttle(config)
  const byEmail = (email) => db.prepare('SELECT * FROM users WHERE email=?').get(email)
  function attach(ctx) {
    ctx.user = null
    ctx.csrf = ''
    ctx.session = null
    ctx.recent = () => {
      requireUser(ctx)
      if (!ctx.session || ctx.session.checked_at <= Date.now() - minutes(5)) {
        ctx.fail(403, '请重新验证身份', 'REAUTH')
      }
    }
    const token = /(?:^|;\s*)sixuan_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(ctx.req.headers.cookie)?.[1]
    if (!token) return
    const row = db.prepare('SELECT * FROM sessions WHERE id=?').get(digest(config, 'session', token))
    if (!row) return
    const account = getUser(db, row.user_id)
    const now = Date.now()
    if (
      row.expires_at <= now ||
      account?.status !== 'active' ||
      (account.role === 'admin' && (!account.mfa || row.last_seen <= now - minutes(30)))
    ) {
      db.prepare('DELETE FROM sessions WHERE id=?').run(row.id)
      return
    }
    ctx.user = publicUser(db, account)
    ctx.session = row
    ctx.csrf = digest(config, 'csrf', token)
    if (!['GET', 'HEAD'].includes(ctx.method)) {
      const supplied = ctx.req.headers['x-csrf-token']
      if (
        typeof supplied !== 'string' ||
        !/^[a-f0-9]{64}$/.test(supplied) ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(ctx.csrf))
      ) {
        ctx.fail(403, '页面身份已更改，请刷新后再试', 'CSRF')
      }
    }
    // Background catalog and session polling must not extend the idle timer.
    if (
      account.role === 'admin' &&
      !['GET', 'HEAD'].includes(ctx.method) &&
      now - row.last_seen >= 15_000
    ) {
      db.prepare('UPDATE sessions SET last_seen=? WHERE id=?').run(now, row.id)
    }
  }

  async function handle(ctx) {
    const { method, path } = ctx
    const body = ctx.body ?? {}
    const reply = (data = { ok: true }, status = 200) => {
      ctx.send(data, status)
      return true
    }
    if (method === 'GET' && path === '/api/session') return reply(sessionState(ctx))
    if (path.startsWith('/api/account/admin/')) return handleAccounts(ctx)
    if (method !== 'POST' && method !== 'PATCH') return false
    if (path === '/api/account/profile') {
      const user = requireUser(ctx)
      const name = profileName(ctx)
      ctx.tx(() => {
        db.prepare('UPDATE users SET name=? WHERE id=?').run(name, user.id)
        ctx.audit('profile.update', user.id, null, { field: 'name' })
      })
      return reply({ user: { ...user, name } })
    }
    if (method !== 'POST') return false
    const email = emailOf(body.email)
    if (path === '/api/account/register') {
      requireAgreement(ctx)
      if (!email) ctx.fail(400, '请输入有效邮箱')
      limit(ctx, 'register', email, 4)
      const name = profileName(ctx, '读者')
      const hash = await passwordHash(newPassword(ctx))
      ctx.tx(() => {
        if (byEmail(email)) return
        const id = randomUUID()
        const now = Date.now()
        db.prepare(
          `INSERT INTO users(id,email,name,role,status,password_hash,terms_version,privacy_version,accepted_at,created_at)
          VALUES (?,?,?,'user','pending',?,'1.0','1.0',?,?)`,
        ).run(id, email, name, hash, now, now)
        issue(db, config, getUser(db, id), 'verify')
        ctx.audit('user.register', id, null, { status: 'pending' })
      })
      return reply({ ok: true }, 202)
    }
    if (path === '/api/account/resend' || path === '/api/account/forgot') {
      const reset = path.endsWith('forgot')
      limit(ctx, path, email, 4)
      const account = byEmail(email)
      if (account?.status === (reset ? 'active' : 'pending')) {
        ctx.tx(() => issue(db, config, account, reset ? 'reset' : 'verify'))
      }
      return reply({ ok: true }, 202)
    }
    if (path === '/api/account/verify') {
      limit(ctx, 'verify', safeText(body.token))
      ctx.tx(() => {
        const token = tokenFor(ctx, 'verify')
        consume(ctx, token)
        const changed = db
          .prepare(
            "UPDATE users SET status='active',verified_at=?,revision=revision+1 WHERE id=? AND status='pending'",
          )
          .run(Date.now(), token.user_id)
        if (!changed.changes) ctx.fail(409, '账号状态不允许验证')
        ctx.audit('user.verify', token.user_id, null, { status: 'active' })
      })
      return reply()
    }
    if (path === '/api/account/reset') {
      limit(ctx, 'reset', safeText(body.token))
      tokenFor(ctx, 'reset')
      const hash = await passwordHash(newPassword(ctx))
      ctx.tx(() => {
        const token = tokenFor(ctx, 'reset')
        const user = getUser(db, token.user_id)
        if (user?.status !== 'active') ctx.fail(403, '账号不可用')
        const counter = user.role === 'admin' ? factorCounter(ctx, user) : -1
        consume(ctx, token)
        db.prepare('UPDATE users SET password_hash=?, last_counter=?, revision=revision+1 WHERE id=?').run(
          hash,
          counter,
          user.id,
        )
        endAccess(db, user.id)
        if (ctx.user?.id === user.id) clearSession(ctx)
        notifyReset(config, user)
        ctx.audit('password.reset', user.id, null, { revoked: true })
      })
      return reply()
    }
    if (path === '/api/account/invite/setup' || path === '/api/account/invite/activate') {
      limit(ctx, path, safeText(body.token))
      if (path.endsWith('setup')) {
        const { token, account, request } = invite(ctx)
        const totp = otpFor(config, account, token.secret)
        return reply({ secret: totp.secret.base32, email: account.email, existing: Boolean(request) })
      }
      await activate(ctx)
      return reply(sessionState(ctx))
    }
    if (path === '/api/login' || path === '/api/account/reauth') {
      const reauth = path !== '/api/login'
      const identity = reauth ? requireUser(ctx).email : email
      limit(ctx, 'login', identity, 12)
      const account = byEmail(identity)
      const ok = await validPassword(safePassword(body.password), account?.password_hash)
      if (!ok || !account) ctx.fail(reauth ? 403 : 401, '邮箱或密码不正确')
      if (account.status === 'pending') ctx.fail(403, '请先验证邮箱', 'UNVERIFIED')
      if (account.status !== 'active') ctx.fail(403, '账号不可用')
      ctx.tx(() => {
        if (
          reauth &&
          !db.prepare('SELECT 1 FROM sessions WHERE id=? AND expires_at>?').get(ctx.session.id, Date.now())
        ) {
          ctx.fail(401, '会话已失效，请重新登录')
        }
        const user = activeAfterHash(ctx, account)
        openSession(ctx, user, reauth ? ctx.session : null)
        ctx.audit(reauth ? 'session.reauth' : 'session.login', user.id, null, { role: user.role })
      })
      return reply(sessionState(ctx))
    }
    if (path === '/api/logout' || path === '/api/account/logout-all') {
      ctx.tx(() => {
        if (ctx.user && path.endsWith('logout-all')) {
          db.prepare('DELETE FROM sessions WHERE user_id=?').run(ctx.user.id)
          ctx.audit('session.logout-all', ctx.user.id, null, null)
        }
        clearSession(ctx)
      })
      return reply(sessionState(ctx))
    }
    if (path === '/api/account/delete') {
      const user = requireUser(ctx)
      ctx.recent()
      if (user.role !== 'user') ctx.fail(403, '管理员须先经双人复核卸任')
      if (body.confirm !== '注销账号') ctx.fail(400, '请输入注销账号以确认')
      ctx.tx(() => {
        endAccess(db, user.id)
        db.prepare('DELETE FROM favorites WHERE user_id=?').run(user.id)
        db.prepare(
          `UPDATE users SET status='deleted',name='',email=?,password_hash=NULL,mfa=NULL,
          terms_version=NULL,privacy_version=NULL,verified_at=NULL,accepted_at=NULL,revision=revision+1 WHERE id=?`,
        ).run('deleted:' + user.id, user.id)
        db.prepare(
          "UPDATE access_requests SET state='cancelled' WHERE target=? AND state IN ('pending','enrolling')",
        ).run(user.id)
        ctx.audit('user.delete', user.id, { status: 'active' }, { status: 'deleted' })
        clearSession(ctx)
      })
      return reply(sessionState(ctx))
    }
    return false
  }
  return { attach, handle }
}
