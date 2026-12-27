import { createServer } from 'node:http'
import { configuration } from './config.mjs'
import { openDatabase, atomic, audit, check, fail, uid } from './database.mjs'
import { publicRoutes } from './catalog.mjs'
import { siteRoutes } from './site.mjs'
import { createIdentity } from './identity.mjs'

async function parse(req, media) {
  if (['GET', 'HEAD'].includes(req.method)) return {}
  const max = media ? 8 * 1024 * 1024 : 128 * 1024
  check(!(Number(req.headers['content-length']) > max), '请求体积超限', 413)
  const parts = []
  let n = 0
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    n += part.length
    check(n <= max, '请求体积超限', 413)
    parts.push(part)
  }
  if (media) return Buffer.concat(parts, n)
  if (!n) return {}
  check(/^application\/json\b/i.test(req.headers['content-type'] || ''), '请提交 JSON 数据', 415)
  let obj
  try {
    obj = JSON.parse(Buffer.concat(parts, n).toString('utf8'))
  } catch {
    fail(400, '无法读取 JSON')
  }
  check(obj && typeof obj === 'object' && !Array.isArray(obj), '无效请求')
  return obj
}

export function buildHttp(options = {}, routing = () => false) {
  const config = configuration(options)
  const db = openDatabase(config.root)
  const identity = createIdentity(db, config)
  const rates = new Map()
  function throttle(key, max) {
    const time = Date.now()
    let window = rates.get(key)
    if (!window || time >= window.end) {
      window = { n: 0, end: time + 60000 }
      rates.set(key, window)
    }
    check(++window.n <= max, '操作过于频繁，请稍后再试', 429)
  }
  const server = createServer({ requestTimeout: 30000, headersTimeout: 15000 }, async (req, res) => {
    const requestId = uid()
    const raw = (status, mime, body, cache = 'private, no-store') => {
      if (res.destroyed || res.writableEnded) return true
      res.writeHead(status, {
        'Content-Type': mime,
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': cache,
      })
      res.end(req.method === 'HEAD' ? undefined : body)
      return true
    }
    const send = (data, status = 200) =>
      raw(status, 'application/json; charset=utf-8', JSON.stringify(data))
    res.setHeader('X-Request-Id', requestId)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'",
    )
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    try {
      const url = new URL(req.url, config.origin),
        path = url.pathname,
        method = req.method
      check(url.origin === config.origin && req.headers.host === url.host, '访问地址不匹配', 403)
      if (!['GET', 'HEAD'].includes(method)) {
        check(
          req.headers['sec-fetch-site'] !== 'cross-site' &&
            (!req.headers.origin || req.headers.origin === config.origin),
          '来源不匹配',
          403,
        )
      }
      const ctx = {
        db,
        config,
        req,
        res,
        method,
        path,
        url,
        requestId,
        send,
        raw,
        fail,
        tx: (fn) => atomic(db, fn),
        user: null,
        body: {},
        audit: (...args) => audit(ctx, ...args),
      }
      if (path.startsWith('/api/')) {
        const upload = path === '/api/admin/media' && method === 'POST'
        if (upload) {
          identity.attach(ctx)
          check(ctx.user, '请先登录', 401)
          check(ctx.user.role === 'admin' && ctx.user.caps.includes('edit'), '没有上传权限', 403)
          throttle('upload:' + ctx.user.id, 30)
        }
        if (path === '/api/complaints') throttle('feedback:' + req.socket.remoteAddress, 8)
        ctx.body = await parse(req, upload)
        ctx.recheck = () => identity.attach(ctx)
        ctx.recheck()
        ctx.actor = ctx.user?.id
        if (await identity.handle(ctx)) return
        if (publicRoutes(ctx)) return
      }
      if (await routing(ctx)) return
      if (siteRoutes(ctx)) return
      fail(404, '找不到内容')
    } catch (e) {
      if (!req.complete) req.resume()
      if (res.headersSent || res.destroyed) return
      const code = e?.errcode === 5 ? 503 : e?.code === 'ENOENT' ? 404 : Number(e?.status) || 500
      if (code === 500) console.error('请求处理失败', requestId, e?.code || e?.name)
      send(
        {
          error:
            code === 500
              ? '服务暂时不可用'
              : code === 503
                ? '请稍后重试'
                : code === 404
                  ? '内容暂不可用'
                  : e.message,
          code: e.status ? e.code : undefined,
          latest: e.latest,
          requestId,
        },
        code,
      )
    }
  })
  server.on('listening', () => {
    if (config.local) config.origin = 'http://' + (config.host === '::1' ? '[::1]' : config.host) + ':' + server.address().port
  })
  server.once('close', () => db.close())
  return { server, db, config }
}
