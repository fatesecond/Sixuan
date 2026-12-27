import {
  createReadStream,
  createWriteStream,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { normalizeRights, checksum } from '../server/media.mjs'

export function ensure(valid, message) {
  if (!valid) throw new Error(message)
}
export function inside(root, target) {
  const path = relative(root, target)
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path)
}
export function regular(file) {
  const info = lstatSync(file)
  ensure(info.isFile() && relative(resolve(file), realpathSync.native(file)) === '', '文件不存在或包含链接')
  return info
}
export function discardStage(path, parent) {
  const full = realpathSync.native(path)
  ensure(
    dirname(full) === realpathSync.native(parent) && /^\.sixuan-stage-[A-Za-z0-9]{6}$/.test(basename(full)),
    '暂存目录不正确',
  )
  rmSync(full, { recursive: true, force: true })
}
export function readKey(path) {
  ensure(regular(path).size <= 256, '备份密钥文件格式有误')
  const value = readFileSync(path, 'utf8').trim()
  ensure(/^[a-f0-9]{64}$/i.test(value), '备份密钥必须为 32 字节的十六进制文本')
  return Buffer.from(value, 'hex')
}
export function loadSecret(file, backupKey) {
  ensure(regular(file).size <= 1024, '应用密钥格式有误')
  const value = readFileSync(file, 'utf8').trim()
  ensure(
    value.length >= 40 && value.toLowerCase() !== backupKey.toString('hex'),
    '需要与备份密钥分离的应用密钥',
  )
  return value
}
export function sealDocument(path, key, value) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from('sixuan-v1/' + basename(path)))
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  writeFileSync(path, Buffer.concat([iv, cipher.getAuthTag(), body]), { mode: 0o600, flag: 'wx' })
}
export function readDocument(path, key) {
  const { size } = regular(path)
  ensure(size > 28 && size <= 128 * 1024 * 1024, '加密清单大小异常')
  const data = readFileSync(path)
  const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
  cipher.setAAD(Buffer.from('sixuan-v1/' + basename(path)))
  cipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString())
}

const mediaPattern =
  /^private-media\/(?:objects\/[a-f0-9-]{36}\/(?:original\.bin|(?:thumb|hd)\.webp)|rendered\/[a-f0-9-]{36}\/(?:hd|thumb|backdrop)\.webp)$/
export function mediaPaths(db) {
  const files = new Map()
  for (const asset of db.prepare('SELECT object_key, hash FROM assets').iterate()) {
    const root = 'private-media/objects/' + asset.object_key + '/'
    for (const file of ['original.bin', 'thumb.webp', 'hd.webp']) {
      files.set(root + file, file === 'original.bin' ? asset.hash : null)
    }
  }
  for (const row of db
    .prepare('SELECT render_key,data FROM versions WHERE render_key IS NOT NULL')
    .iterate()) {
    const root = 'private-media/rendered/' + row.render_key + '/'
    files.set(root + 'thumb.webp', null)
    files.set(root + 'hd.webp', null)
    if (JSON.parse(row.data).backdropId) files.set(root + 'backdrop.webp', null)
  }
  for (const file of files.keys()) ensure(mediaPattern.test(file), '媒体对象路径不符合规则')
  return files
}

// Each file has a unique nonce and an authenticated logical path. The directory
// is never promoted until every streaming GCM tag and plaintext digest checks out.
export async function transfer(key, id, index, directory, file, destination, entry = null) {
  ensure(file === 'site.sqlite' || mediaPattern.test(file), '不支持的恢复路径')
  const slot = join(directory, index + '.enc')
  const read = entry ? slot : destination
  const write = entry ? destination : slot
  const { size } = regular(read)
  ensure(size > 0 && (!entry || entry.size === size), '文件缺失或长度不符')
  const iv = entry ? Buffer.from(entry.iv, 'hex') : randomBytes(12)
  const stream = entry
    ? createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
    : createCipheriv('aes-256-gcm', key, iv)
  stream.setAAD(Buffer.from(JSON.stringify(['sixuan-v1', id, index, file])))
  if (entry) stream.setAuthTag(Buffer.from(entry.tag, 'hex'))
  const hash = createHash('sha256')
  const check = new Transform({
    transform(chunk, _, callback) {
      hash.update(chunk)
      callback(null, chunk)
    },
  })
  mkdirSync(dirname(write), { recursive: true, mode: 0o700 })
  await pipeline(
    createReadStream(read),
    ...(entry ? [stream, check] : [check, stream]),
    createWriteStream(write, { flags: 'wx', mode: 0o600 }),
  )
  const digest = hash.digest('hex')
  if (entry) {
    ensure(digest === entry.hash, '还原文件摘要不符')
    return
  }
  return { file, size, hash: digest, iv: iv.toString('hex'), tag: stream.getAuthTag().toString('hex') }
}

function hasIdentity(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='users'").get()
}

export function inspect(db) {
  ensure(db.prepare('PRAGMA user_version').get().user_version === 1, '数据库版本不支持')
  ensure(
    db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok' &&
      !db.prepare('PRAGMA foreign_key_check').get(),
    '数据库完整性检查未通过',
  )
  const counts = {}
  for (const table of ['users', 'favorites', 'works', 'versions', 'assets', 'published', 'audit']) {
    counts[table] =
      table === 'users' && !hasIdentity(db) ? 0 : db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n
  }
  const audit = createHash('sha256')
  for (const row of db.prepare('SELECT * FROM audit ORDER BY id').iterate())
    audit.update(JSON.stringify(row) + '\n')
  return { counts, audit: audit.digest('hex') }
}

function publicFingerprint(db, row) {
  const version = db.prepare('SELECT * FROM versions WHERE id=? AND work_id=?').get(row.version_id, row.id)
  if (
    row.state !== 'online' ||
    row.live_id !== row.version_id ||
    !version ||
    version.status !== 'published' ||
    !version.approved_by ||
    version.approved_by === version.submitted_by ||
    !version.render_key ||
    version.render_key !== row.render_key
  )
    return null
  const data = JSON.parse(version.data)
  if (data.coverId !== row.cover_id || (data.backdropId || null) !== (row.backdrop_id || null)) return null
  const fields = [data]
  for (const [id, expiry] of [
    [row.cover_id, row.cover_until],
    [row.backdrop_id, row.backdrop_until],
  ]) {
    if (!id) continue
    const asset = db.prepare('SELECT hash,revision,rights,ready,until FROM assets WHERE id=?').get(id)
    if (!asset?.ready || asset.until !== expiry) return null
    const rights = normalizeRights(JSON.parse(asset.rights))
    if (!rights.ready || rights.until !== expiry) return null
    fields.push([asset.hash, asset.revision, asset.rights])
  }
  if (checksum(JSON.stringify(fields)) !== version.digest) return null
  return checksum(JSON.stringify([row.generation, row.version_id, row.doc, version.digest, row.render_key]))
}

export const lineage = (secret) =>
  createHmac('sha256', secret).update('sixuan-local-recovery-v1').digest('hex')
export function restrictions(db, secret, recordedAt) {
  const identities = []
  const caps = hasIdentity(db) && db.prepare('SELECT cap FROM user_caps WHERE user_id=? ORDER BY cap')
  for (const user of caps
    ? db.prepare('SELECT id,role,status,password_hash,mfa,last_counter FROM users').iterate()
    : []) {
    const credential = createHmac('sha256', secret)
      .update(JSON.stringify([user.password_hash, user.mfa]))
      .digest('hex')
    identities.push({
      id: user.id,
      role: user.role,
      status: user.status,
      credential,
      counter: user.last_counter,
      caps: caps.all(user.id).map((row) => row.cap),
    })
  }
  const published = []
  for (const row of db
    .prepare('SELECT p.*,w.generation,w.state,w.live_id FROM published p JOIN works w ON p.id=w.id')
    .iterate()) {
    try {
      const mark = publicFingerprint(db, row)
      if (mark) published.push([row.id, mark])
    } catch {
      /* Incomplete evidence never enters the restore allowlist. */
    }
  }
  const favorites = []
  for (const row of db.prepare('SELECT user_id,work_id FROM favorites').iterate()) {
    favorites.push(checksum(JSON.stringify([row.user_id, row.work_id])))
  }
  const watermark = db.prepare('SELECT COALESCE(MAX(id),0) AS n FROM audit').get().n
  return { lineage: lineage(secret), recordedAt, watermark, identities, published, favorites }
}
