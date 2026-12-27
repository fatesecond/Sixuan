import { check, text, need, now, uid, paginate } from './database.mjs'
export const themes = [
  {
    slug: 'future',
    title: '未来的记忆',
    hero: 'blade-runner-2049',
    tags: ['科幻', '赛博朋克', '太空', '人工智能', '末日'],
  },
  {
    slug: 'distance',
    title: '亲密的距离',
    hero: 'in-the-mood-for-love',
    tags: ['爱情', '亲情', '家族', '家庭', '青春', '成长'],
  },
  {
    slug: 'journey',
    title: '远行与归途',
    hero: 'breath-of-the-wild',
    tags: ['冒险', '探索', '公路', '旅行', '奇幻', '开放世界'],
  },
]
export const grades = [
  ['90–100', 90, 100, '杰作'],
  ['80–89', 80, 89, '力荐'],
  ['70–79', 70, 79, '推荐'],
  ['60–69', 60, 69, '尚可'],
  ['0–59', 0, 59, '保留'],
]
export const fold = (v) =>
  String(v || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '')
const orders = new Map([
  ['recent', 'first_published DESC'],
  ['highest', 'score DESC, first_published DESC'],
  ['lowest', 'score ASC, first_published DESC'],
  ['newest', 'year DESC, first_published DESC'],
  ['oldest', 'year ASC, first_published DESC'],
  ['title', 'sort_title COLLATE NOCASE'],
])
const metaCache = new WeakMap()
export const invalidate = (db) => metaCache.delete(db)
const fields = 'id,version_id,doc,backdrop_until'
const valid = 'cover_until > ?'
const projected = (row, at) => {
  const d = JSON.parse(row.doc)
  if (!row.backdrop_until || row.backdrop_until <= at) {
    delete d.backdrop
    delete d.backdropCredit
  }
  return d
}
const resolveIds = (db, ids, at) => {
  if (!ids.length) return []
  const rows = db
    .prepare(
      'SELECT ' + fields + ' FROM published WHERE ' + valid + ' AND id IN (SELECT value FROM json_each(?))',
    )
    .all(at, JSON.stringify(ids))
  const found = new Map(rows.map((r) => [r.id, projected(r, at)]))
  return ids.map((id) => found.get(id)).filter(Boolean)
}
export function publicWork(db, id, at = now()) {
  const row = db.prepare('SELECT ' + fields + ' FROM published WHERE id=? AND ' + valid).get(id, at)
  return row ? projected(row, at) : null
}
function topicClause(topic, params) {
  params.push(topic.hero, JSON.stringify(topic.tags))
  return '(id=? OR version_id IN (SELECT version_id FROM version_tags WHERE label IN (SELECT value FROM json_each(?))))'
}
function metadata(db, at) {
  const cached = metaCache.get(db)
  if (cached && cached.until > at) return cached.value
  const groups = (col, projection, order) =>
    db
      .prepare(
        'SELECT DISTINCT ' + col + ' AS v FROM ' + projection + ' WHERE ' + valid + ' ORDER BY v ' + order,
      )
      .all(at)
      .map((row) => String(row.v))
  const categories = groups('category', 'published', 'ASC')
  const index = {
    categories: [...new Set(['电影', '剧集', '游戏', '动画', '漫画', '小说', '音乐', ...categories])],
    years: groups('year', 'published', 'DESC'),
    tags: groups('label', 'published JOIN version_tags USING(version_id)', 'ASC').sort((a, b) =>
      a.localeCompare(b, 'zh-CN'),
    ),
  }
  const featured = db
    .prepare(
      'SELECT ' +
        fields +
        ' FROM published WHERE featured=1 AND ' +
        valid +
        ' ORDER BY feature_order,first_published DESC,id LIMIT 60',
    )
    .all(at)
    .map((row) => projected(row, at))
  const topics = []
  for (const spec of themes) {
    const params = [at],
      where = valid + ' AND ' + topicClause(spec, params)
    const row = db
      .prepare(
        'SELECT ' +
          fields +
          ',count(*) over() AS total FROM published WHERE ' +
          where +
          ' ORDER BY (id=?) DESC,first_published DESC,id LIMIT 1',
      )
      .get(...params, spec.hero)
    if (row) {
      const lead = projected(row, at)
      topics.push({
        slug: spec.slug,
        title: spec.title,
        count: row.total,
        cover: lead.backdrop || lead.cover,
      })
    }
  }
  const times = db
    .prepare(
      'SELECT min(cover_until) c, min(CASE WHEN backdrop_until>? THEN backdrop_until END) b FROM published WHERE ' +
        valid,
    )
    .get(at, at)
  const until = [new Date(Date.now() + 30000).toISOString(), times.c, times.b].filter(Boolean).sort()[0]
  const value = { index, featured, topics }
  metaCache.set(db, { until, value, pages: new Map() })
  return value
}
export function catalog(db, url) {
  const at = now(),
    p = url.searchParams
  const { page, limit, offset } = paginate(url)
  const shared = metadata(db, at),
    memo = metaCache.get(db)
  const cacheKey = JSON.stringify(
    ['search', 'category', 'year', 'grade', 'tag', 'topic', 'sort']
      .map((k) => p.get(k))
      .concat(page, limit),
  )
  const cached = memo.pages.get(cacheKey)
  if (cached) return cached
  const args = [at],
    conditions = [valid]
  const q = text(p.get('search'), 240).split(/\s+/).map(fold).filter(Boolean)
  check(q.length <= 16, '关键词过多')
  for (const word of q) {
    conditions.push('instr(query_text,?)>0')
    args.push(word)
  }
  for (const key of ['category', 'year'])
    if (p.get(key)) {
      conditions.push(key + '=?')
      args.push(text(p.get(key), 32))
    }
  if (p.get('grade')) {
    const range = grades.find((g) => g[0] === p.get('grade').replace('-', '–'))
    check(range, '评分区间无效')
    conditions.push('score BETWEEN ? AND ?')
    args.push(range[1], range[2])
  }
  if (p.get('tag')) {
    conditions.push('version_id IN (SELECT version_id FROM version_tags WHERE label=?)')
    args.push(text(p.get('tag'), 32))
  }
  if (p.get('topic')) {
    const spec = themes.find((t) => t.slug === p.get('topic'))
    check(spec, '专题不可用', 404)
    conditions.push(topicClause(spec, args))
  }
  const sort = orders.get(p.get('sort') || 'recent')
  check(sort, '未知排序')
  const where = ' FROM published WHERE ' + conditions.join(' AND ')
  const total = db.prepare('SELECT COUNT(*) n' + where).get(...args).n
  const rows = db
    .prepare('SELECT ' + fields + where + ' ORDER BY ' + sort + ',id ASC LIMIT ? OFFSET ?')
    .all(...args, limit, offset)
  const result = { ...shared, works: rows.map((row) => projected(row, at)), page, limit, total }
  if (memo.pages.size >= 160) memo.pages.delete(memo.pages.keys().next().value)
  if (cacheKey.length < 600 && rows.length <= 30) memo.pages.set(cacheKey, result)
  return result
}
function idArray(body) {
  check(Array.isArray(body?.ids) && body.ids.length <= 2000, '每次最多处理 2000 个作品 ID')
  check(
    body.ids.every((id) => typeof id === 'string' && id.length <= 128),
    'ID 无效',
  )
  return body.ids
}
export function publicRoutes(ctx) {
  const { db, path, method, body, send, url } = ctx
  const at = now()
  if (method === 'GET' && path === '/api/works') return send(catalog(db, url))
  if (method === 'POST' && path === '/api/works/resolve')
    return send({ works: resolveIds(db, [...new Set(idArray(body))], at) })
  const item = /^\/api\/works\/([\w-]{1,128})$/.exec(path)
  if (method === 'GET' && item) {
    const work = publicWork(db, item[1], at)
    check(work, '作品暂不可用', 404)
    return send({ work })
  }
  if (path === '/api/complaints' && method === 'POST') {
    const contact = text(body.contact, 180, true),
      message = text(body.message, 3000, true),
      workId = text(body.workId, 128)
    check(contact.length >= 3 && message.length >= 5, '请填写有效的联系方式和反馈内容')
    const id = uid()
    ctx.tx(() => {
      db.prepare('INSERT INTO complaints (id,work_id,message,contact,status,at) VALUES (?,?,?,?,?,?)').run(
        id,
        workId,
        message,
        contact,
        'open',
        at,
      )
      ctx.audit('complaint.open', id, null, { status: 'open' })
    })
    return send({ id }, 201)
  }
  if (path === '/api/favorites' || path.startsWith('/api/favorites/')) {
    need(ctx)
    const owner = ctx.user.id
    check(
      !body.userId && !body.user_id && !body.owner && !url.searchParams.has('userId'),
      '个人收藏仅限本人',
      403,
    )
    const all = () =>
      db
        .prepare('SELECT work_id FROM favorites WHERE user_id=? ORDER BY created_at DESC,work_id')
        .all(owner)
        .map((r) => r.work_id)
    const add = db.prepare('INSERT OR IGNORE INTO favorites(user_id,work_id,created_at) VALUES (?,?,?)')
    if (method === 'GET' && path === '/api/favorites') {
      let ids = all()
      const total = ids.length
      if (url.searchParams.has('page')) {
        const { limit, offset } = paginate(url)
        ids = ids.slice(offset, offset + limit)
      }
      return send({ owner, ids, total, works: resolveIds(db, ids, at) })
    }
    if (method === 'POST' && ['/api/favorites/preview', '/api/favorites/import'].includes(path)) {
      const ids = idArray(body)
      return send(
        ctx.tx(() => {
          const existing = new Set(all()),
            visible = new Set(resolveIds(db, [...new Set(ids)], at).map((w) => w.id))
          let added = 0,
            duplicate = 0,
            invalid = 0
          for (const id of ids) {
            if (!visible.has(id)) {
              invalid++
              continue
            }
            if (existing.has(id)) {
              duplicate++
              continue
            }
            existing.add(id)
            added++
            if (path.endsWith('import')) add.run(owner, id, at)
          }
          return { added, duplicate, invalid }
        }),
      )
    }
    const single = /^\/api\/favorites\/([\w-]{1,128})$/.exec(path)
    if (single && ['PUT', 'DELETE'].includes(method)) {
      const id = single[1]
      if (method === 'PUT') {
        check(publicWork(db, id), '作品暂不可用', 404)
        add.run(owner, id, at)
      } else db.prepare('DELETE FROM favorites WHERE user_id=? AND work_id=?').run(owner, id)
      return send({ ok: true })
    }
  }
  return false
}
