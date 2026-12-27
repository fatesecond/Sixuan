import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { catalog, publicWork, grades } from './catalog.mjs'
import { now } from './database.mjs'

const escape = (s) =>
  String(s ?? '').replace(
    /[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c],
  )
const headings = {
  '/': '作品库',
  '/ranking': '排行榜',
  '/topics': '专题',
  '/scores': '评分标准',
  '/privacy': '隐私政策',
  '/terms': '用户协议',
  '/about': '关于与版权',
  '/complaints': '版权反馈',
  '/saved': '我的收藏',
}
const staticFormats = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
}
const link = (to, label) => '<a href="' + escape(to) + '">' + escape(label) + '</a>'
function markup(ctx) {
  const { path, config, db } = ctx
  const priv = /^\/(?:admin|account|saved)(?:\/|$)/.test(path)
  let status = 200,
    title = headings[path],
    body = '',
    summary = '跨媒介精选作品、站方评分与编辑短评。',
    image = ''
  const workId = /^\/works\/([a-zA-Z0-9_-]{1,128})$/.exec(path)?.[1]
  const topic = /^\/topics\/([a-z-]+)$/.exec(path)?.[1]
  if (workId) {
    const work = publicWork(db, workId)
    if (work) {
      title = work.title
      summary = work.review.slice(0, 150)
      image = work.backdrop || work.cover
      body =
        '<p>' +
        escape([work.originalTitle, work.creator, work.category, work.year].filter(Boolean).join(' · ')) +
        '</p><p>站方评分 ' +
        work.score +
        '</p><p>' +
        escape(work.review) +
        '</p>'
    } else status = 404
  } else if (path === '/' || path === '/ranking' || topic || path === '/topics') {
    const query = new URL('/', config.origin)
    if (topic) query.searchParams.set('topic', topic)
    if (path === '/ranking') query.searchParams.set('sort', 'highest')
    const result = catalog(db, query)
    if (topic) {
      title = result.topics.find((t) => t.slug === topic)?.title
      if (!title) status = 404
    }
    body =
      '<ul>' +
      (path === '/topics'
        ? result.topics.map((t) => '<li>' + link('/topics/' + t.slug, t.title) + '</li>')
        : result.works.map(
            (w) =>
              '<li>' +
              link('/works/' + w.id, w.title) +
              ' · ' +
              escape(w.creator) +
              ' · ' +
              w.score +
              '</li>',
          )
      ).join('') +
      '</ul>'
  } else if (path === '/scores') body = grades.map((g) => '<p>' + g[0] + ' · ' + g[3] + '</p>').join('')
  else if (priv) title = title || '账号与管理'
  else if (!title) status = 404
  if (status === 404) {
    title = '内容暂不可用'
    summary = '返回作品库浏览其他作品。'
    body = link('/', '返回作品库')
  }
  const full = title + ' · 私选'
  const canonical = escape(config.origin + path)
  const noIndex = priv || status === 404 || path === '/complaints'
  if (noIndex) ctx.res.setHeader('X-Robots-Tag', 'noindex, nofollow')
  const meta =
    '<title>' +
    escape(full) +
    '</title><meta name="description" content="' +
    escape(summary) +
    '">' +
    (noIndex
      ? '<meta name="robots" content="noindex,nofollow">'
      : '<link rel="canonical" href="' +
        canonical +
        '"><meta property="og:title" content="' +
        escape(full) +
        '"><meta property="og:description" content="' +
        escape(summary) +
        '"><meta property="og:url" content="' +
        canonical +
        '">' +
        (image ? '<meta property="og:image" content="' + escape(config.origin + image) + '">' : ''))
  const html = readFileSync(join(config.dist, 'index.html'), 'utf8')
    .replace(/<title>.*?<\/title>/, () => meta)
    .replace(
      '<div id="root"></div>',
      () =>
        '<div id="root"><noscript><main><h1>' + escape(title) + '</h1>' + body + '</main></noscript></div>',
    )
  return ctx.raw(status, 'text/html; charset=utf-8', html)
}
export function siteRoutes(ctx) {
  const { path, method, db, config } = ctx
  if (method !== 'GET' && method !== 'HEAD') return false
  if (path === '/healthz') return ctx.send({ ok: db.prepare('SELECT 1 ok').get().ok === 1 })
  if (path === '/sitemap.xml') {
    const paths = ['/', '/ranking', '/topics', '/scores', '/about', '/privacy', '/terms']
    for (const topic of catalog(db, new URL('/', config.origin)).topics) paths.push('/topics/' + topic.slug)
    for (const row of db.prepare('SELECT id FROM published WHERE cover_until>? ORDER BY id').iterate(now()))
      paths.push('/works/' + row.id)
    return ctx.raw(
      200,
      'application/xml; charset=utf-8',
      '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        paths.map((s) => '<url><loc>' + escape(config.origin + s) + '</loc></url>').join('') +
        '</urlset>',
    )
  }
  if (path === '/robots.txt')
    return ctx.raw(
      200,
      'text/plain',
      'User-agent: *\nDisallow: /admin\nDisallow: /account\nDisallow: /api/\nDisallow: /saved\nSitemap: ' +
        config.origin +
        '/sitemap.xml\n',
    )
  if (/^\/(?:assets\/[\w.-]+\.(?:js|css)|fonts\/[\w.-]+\.(?:woff2|txt)|favicon\.svg)$/.test(path)) {
    const ext = path.slice(path.lastIndexOf('.'))
    return ctx.raw(
      200,
      staticFormats[ext],
      readFileSync(join(config.dist, path.slice(1))),
      path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    )
  }
  if (
    path.startsWith('/api/') ||
    path.startsWith('/media/') ||
    path.startsWith('/uploads/') ||
    path.includes('.')
  )
    return false
  return markup(ctx)
}
