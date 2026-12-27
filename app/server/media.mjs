import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { MAX_UPLOAD_BYTES, imageExtension } from './validation.mjs'
import { validateDimensions } from './remote-image.mjs'
import { uid, now, check, can, need, text, fail, importEditor } from './database.mjs'

sharp.cache({ files: 0, memory: 32, items: 24 })
const mimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
export const untilForever = '9999-12-31T23:59:59.999Z'
export const checksum = (bytes) => createHash('sha256').update(bytes).digest('hex')
const opts = { limitInputPixels: 36000000, failOn: 'warning', sequentialRead: true }
let running = 0
async function bounded(process) {
  check(running < 4, '正在处理其他图片，请稍后重试', 429)
  running++
  try {
    return await process()
  } finally {
    running--
  }
}
export function external(value) {
  const s = text(value, 2048)
  if (!s) return ''
  check(URL.canParse(s), '请填写有效的 HTTPS 地址')
  const u = new URL(s)
  check(
    u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      /[.][a-z]{2,}$/i.test(u.hostname) &&
      !/(?:^|\.)(?:internal|local|localhost|lan|home|arpa)$/i.test(u.hostname),
    '请使用 HTTPS 公共地址',
  )
  return u.href
}
export function emptyRights(sourceUrl = '') {
  return {
    holder: '',
    credit: '',
    sourceUrl,
    evidence: '',
    region: '',
    expiresAt: '',
    display: false,
    copy: false,
    crop: false,
    cache: false,
  }
}

export function normalizeRights(raw) {
  check(raw && typeof raw === 'object', '请登记授权信息')
  const r = {
    holder: text(raw.holder, 180, true),
    credit: text(raw.credit, 240, true),
    sourceUrl: external(raw.sourceUrl),
    evidence: text(raw.evidence, 1000, true),
    region: text(raw.region, 120, true),
    expiresAt: text(raw.expiresAt, 16, true),
  }
  const permanent = r.expiresAt === 'permanent'
  const stamp = Date.parse(r.expiresAt + 'T00:00:00Z')
  check(
    permanent ||
      (/^\d{4}-\d{2}-\d{2}$/.test(r.expiresAt) &&
        Number.isFinite(stamp) &&
        new Date(stamp).toISOString().startsWith(r.expiresAt)),
    '授权有效期无效',
  )
  const until = permanent ? untilForever : new Date(stamp + 86400000).toISOString()
  for (const k of ['display', 'copy', 'crop', 'cache']) r[k] = raw[k] === true
  return { rights: r, until, ready: Number(r.display && r.copy && r.crop && r.cache && until > now()) }
}

export function privateUrl(id, view = 'hd') {
  return id ? '/api/admin/media/' + id + '/' + view : ''
}
export function assetDTO(row, ctx) {
  return {
    canEdit: !!ctx && can(ctx, 'edit') && (row.owner === ctx.user.id || (!row.owner && importEditor(ctx))),
    id: row.id,
    url: privateUrl(row.id),
    thumb: privateUrl(row.id, 'thumb'),
    name: row.name,
    width: row.width,
    height: row.height,
    revision: row.revision,
    rights: JSON.parse(row.rights),
    ready: Boolean(row.ready && row.until > now()),
  }
}
export function findAsset(db, id) {
  if (!id) return null
  const row = db.prepare('SELECT * FROM assets WHERE id=?').get(id)
  check(row, '没有找到所选图片', 404)
  return row
}
export function stageAsset(row, sourceUrl = '') {
  return { ...row, rights: JSON.stringify(emptyRights(sourceUrl)), ready: 0, until: null, revision: 1 }
}
export function registerAsset(db, row) {
  db.prepare(
    'INSERT INTO assets(id,object_key,hash,name,width,height,owner,rights,revision,ready,until,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    row.id,
    row.object_key,
    row.hash,
    row.name,
    row.width,
    row.height,
    row.owner,
    row.rights,
    row.revision,
    row.ready,
    row.until,
    row.created,
  )
}

export async function ingest(config, bytes, type, name, owner = null, sourceUrl = '') {
  check(bytes.length > 0 && bytes.length <= MAX_UPLOAD_BYTES, '图片过大或为空', 413)
  check(mimeTypes.has(type), '仅支持 JPEG、PNG、WebP', 415)
  imageExtension(bytes, type)
  validateDimensions(bytes, type)
  return bounded(async () => {
    const id = uid(),
      object_key = uid(),
      folder = join(config.mediaDir, 'objects', object_key)
    const src = sharp(bytes, opts)
    let full
    try {
      const meta = await src.metadata()
      check(meta.pages === undefined || meta.pages === 1, '请选择静态图片')
      full = await src.rotate().webp({ quality: 94 }).toBuffer({ resolveWithObject: true })
    } catch {
      fail(415, '图片无法完整解码或包含动画')
    }
    const { width, height } = full.info
    check(width >= 1 && height >= 1 && width * height <= 36000000, '图片尺寸不符合要求')
    const thumb = await sharp(full.data, opts)
      .resize({ width: 240, height: 320, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer()
    await mkdir(folder, { recursive: true, mode: 0o700 })
    // Source bytes are retained for provenance only. Even staff previews strip metadata.
    await Promise.all(
      [
        ['original.bin', bytes],
        ['hd.webp', full.data],
        ['thumb.webp', thumb],
      ].map(([file, data]) => writeFile(join(folder, file), data, { flag: 'wx', mode: 0o600 })),
    )
    return stageAsset(
      { id, object_key, hash: checksum(bytes), name, owner, width, height, created: now() },
      sourceUrl,
    )
  })
}
export function authorizedAssets(db, data) {
  const cover = findAsset(db, data.coverId)
  const backdrop = findAsset(db, data.backdropId)
  check(cover, '请选择封面')
  for (const a of [cover, backdrop].filter(Boolean))
    check(a.ready && a.until > now(), '图片授权不完整或已过期，无法继续', 409)
  return { cover, backdrop }
}
function renderPath(config, id) {
  return join(config.mediaDir, 'rendered', id)
}
export function readyFiles(config, id, hasBackdrop) {
  const parts = ['hd', 'thumb', ...(hasBackdrop ? ['backdrop'] : [])]
  return parts.every((k) => existsSync(join(renderPath(config, id), k + '.webp')))
}
export async function render(config, data, { cover, backdrop }) {
  return bounded(async () => {
    // A fresh materialization for every attempted submit, including concurrent ones.
    const key = uid(),
      folder = renderPath(config, key)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const source = (a) => join(config.mediaDir, 'objects', a.object_key, 'hd.webp')
    const { x = 0.5, y = 0.5, zoom = 1 } = data.coverArt || {}
    const ratio = data.category === '音乐' ? 1 : 0.704
    const scale = Math.min(cover.width / ratio, cover.height) / zoom
    const width = Math.max(1, Math.floor(scale * ratio)),
      height = Math.max(1, Math.floor(scale))
    const region = {
      width,
      height,
      left: Math.round((cover.width - width) * x),
      top: Math.round((cover.height - height) * y),
    }
    try {
      const photo = () => sharp(source(cover), opts).extract(region)
      await photo()
        .resize({ width: 440, withoutEnlargement: true })
        .webp({ quality: 84 })
        .toFile(join(folder, 'thumb.webp'))
      await photo()
        .resize({ height: 2000, width: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 92 })
        .toFile(join(folder, 'hd.webp'))
      if (backdrop)
        await sharp(source(backdrop), opts)
          .resize({ width: 2560, withoutEnlargement: true })
          .webp({ quality: 91 })
          .toFile(join(folder, 'backdrop.webp'))
    } catch {
      fail(422, '无法生成展示图，请核对原始文件并重试')
    }
    return key
  })
}
export function allowedAsset(ctx, row) {
  if (
    (!row.owner && importEditor(ctx)) ||
    row.owner === ctx.user.id ||
    can(ctx, 'review') ||
    can(ctx, 'publish')
  )
    return true
  return !!ctx.db
    .prepare(
      "SELECT 1 FROM asset_refs r JOIN versions v ON v.id=r.version_id WHERE r.asset_id=? AND (v.editor=? OR v.status IN ('published','superseded')) LIMIT 1",
    )
    .get(row.id, ctx.user.id)
}
export async function mediaRoutes(ctx) {
  const { db, config, method, path, req, send, raw, body } = ctx
  const view = /^\/media\/([0-9a-f-]{36})\/(thumb|hd|backdrop)$/.exec(path)
  if (view && ['GET', 'HEAD'].includes(method)) {
    const stmt = db.prepare(
      'SELECT render_key,backdrop_until FROM published WHERE version_id=? AND cover_until>?',
    )
    const checkCurrent = () => {
      const at = now(),
        current = stmt.get(view[1], at)
      check(current && (view[2] !== 'backdrop' || current.backdrop_until > at), '图片暂不可用', 404)
      return current.render_key
    }
    const file = join(renderPath(config, checkCurrent()), view[2] + '.webp')
    const bytes = await readFile(file)
    checkCurrent()
    return raw(200, 'image/webp', bytes)
  }
  if (!path.startsWith('/api/admin/media')) return false
  need(ctx, 'edit', 'review', 'publish')
  if (path === '/api/admin/media') {
    if (method === 'GET') {
      const rows = db
        .prepare('SELECT * FROM assets ORDER BY created DESC')
        .all()
        .filter((a) => allowedAsset(ctx, a))
      return send({ media: rows.map((row) => assetDTO(row, ctx)) })
    }
    if (method === 'POST') {
      need(ctx, 'edit')
      let name = '上传图片'
      try {
        name = decodeURIComponent(req.headers['x-filename'] || name)
          .split(/[\\/]/)
          .pop()
      } catch {
        fail(400, '无效的文件名')
      }
      const userId = ctx.user.id
      const row = await ingest(
        config,
        body,
        req.headers['content-type']?.split(';')[0],
        text(name, 240, true),
        userId,
      )
      ctx.recheck()
      need(ctx, 'edit')
      check(userId === ctx.user.id, '身份发生变化', 403)
      ctx.tx(() => {
        registerAsset(db, row)
        ctx.audit('media.upload', row.id, null, { width: row.width, height: row.height })
      })
      return send({ media: assetDTO(row, ctx) }, 201)
    }
  }
  const match = /^\/api\/admin\/media\/([0-9a-f-]{36})\/(hd|thumb|rights)$/.exec(path)
  if (!match) return false
  const row = findAsset(db, match[1])
  check(allowedAsset(ctx, row), '当前账号不能访问此素材', 403)
  if (match[2] !== 'rights' && ['GET', 'HEAD'].includes(method)) {
    const buffer = await readFile(join(config.mediaDir, 'objects', row.object_key, match[2] + '.webp'))
    ctx.recheck()
    need(ctx, 'edit', 'review', 'publish')
    check(allowedAsset(ctx, row), '无法读取', 403)
    return raw(200, 'image/webp', buffer)
  }
  if (method === 'POST' && match[2] === 'rights') {
    need(ctx, 'edit')
    ctx.recent()
    check((!row.owner && importEditor(ctx)) || row.owner === ctx.user.id, '不能修改他人的素材', 403)
    check(body.revision === row.revision, '授权已变更，请刷新后再试', 409)
    const update = normalizeRights(body.rights)
    const frozen = db
      .prepare(
        "SELECT 1 FROM asset_refs JOIN versions ON versions.id=asset_refs.version_id WHERE asset_id=? AND status!='draft' LIMIT 1",
      )
      .get(row.id)
    const updated = {
      ...row,
      owner: ctx.user.id,
      rights: JSON.stringify(update.rights),
      ready: update.ready,
      until: update.until,
      revision: row.revision + 1,
    }
    ctx.tx(() => {
      if (frozen) {
        updated.id = uid()
        updated.revision = 1
        updated.created = now()
        registerAsset(db, updated)
      } else {
        db.prepare('UPDATE assets SET rights=?,ready=?,until=?,revision=?,owner=? WHERE id=?').run(
          updated.rights,
          updated.ready,
          updated.until,
          updated.revision,
          updated.owner,
          row.id,
        )
      }
      ctx.audit(
        'media.rights',
        updated.id,
        { id: row.id, revision: row.revision },
        { revision: updated.revision, ready: !!updated.ready, until: updated.until },
      )
    })
    return send({ media: assetDTO(updated, ctx) })
  }
  return false
}
