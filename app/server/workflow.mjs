import { check, need, can, now, uid, text, fail, paginate, importEditor, enqueue } from './database.mjs'
import {
  checksum,
  external,
  privateUrl,
  findAsset,
  allowedAsset,
  authorizedAssets,
  render,
  readyFiles,
} from './media.mjs'
import { invalidate, fold } from './catalog.mjs'
import { discover, gallery } from './discovery.mjs'
import { remoteImage } from './remote-image.mjs'

const norm = (value) => value.normalize('NFKC').trim().replace(/\s+/g, ' ')
const num = (value, min, max, label, blank = true) => {
  if (blank && (value == null || value === '')) return null
  check(
    Number.isInteger(value) && value >= min && value <= max,
    label + '需为 ' + min + ' 至 ' + max + ' 之间的整数',
  )
  return value
}
export function normalizeDraft(input) {
  check(input && typeof input === 'object' && !Array.isArray(input), '作品数据无效')
  const data = {
    title: text(input.title, 160, true),
    originalTitle: text(input.originalTitle, 240),
    creator: text(input.creator, 240),
    category: norm(text(input.category, 32)),
    year: num(input.year, 1, 9999, '年份'),
    score: num(input.score, 0, 100, '评分'),
    review: text(input.review, 4000),
    sourceUrl: external(input.sourceUrl),
    sourceNote: text(input.sourceNote, 2000),
    website: external(input.website),
    coverId: text(input.coverId, 100),
    backdropId: text(input.backdropId, 100),
    featured: input.featured === true,
    featureOrder: num(input.featureOrder ?? 0, 0, 999999, '精选顺序', false),
    editorialConfirmed: input.editorialConfirmed === true,
  }
  check(!input.tags || Array.isArray(input.tags), '标签格式无效')
  const tags = new Map()
  for (const raw of input.tags || []) {
    const tag = text(norm(text(raw, 128)), 32)
    if (tag && !tags.has(tag.toLowerCase())) tags.set(tag.toLowerCase(), tag)
  }
  check(tags.size <= 20, '最多使用 20 个标签')
  data.tags = [...tags.values()]
  const { x = 0.5, y = 0.5, zoom = 1 } = input.coverArt || {}
  check(
    [x, y, zoom].every(Number.isFinite) && x >= 0 && y >= 0 && x <= 1 && y <= 1 && zoom >= 1 && zoom <= 3,
    '请检查裁剪位置',
  )
  data.coverArt = { x, y, zoom }
  return data
}
function setAssociations(db, vid, data) {
  db.prepare('DELETE FROM version_tags WHERE version_id=?').run(vid)
  db.prepare('DELETE FROM asset_refs WHERE version_id=?').run(vid)
  for (const tag of data.tags) db.prepare('INSERT INTO version_tags VALUES(?,?)').run(vid, tag)
  for (const slot of ['cover', 'backdrop']) {
    const id = data[slot + 'Id']
    if (id) db.prepare('INSERT INTO asset_refs VALUES(?,?,?)').run(vid, id, slot)
  }
}
function signedInEditor(ctx, v) {
  return can(ctx, 'edit') && (v.editor === ctx.user.id || (!v.editor && importEditor(ctx)))
}
function member(ctx, v) {
  return (
    v.submitted_by === ctx.user.id ||
    v.editor === ctx.user.id ||
    JSON.parse(v.contributors).includes(ctx.user.id)
  )
}
function permitted(ctx, v) {
  return (
    can(ctx, 'review') ||
    can(ctx, 'publish') ||
    signedInEditor(ctx, v) ||
    (can(ctx, 'edit') && ['published', 'superseded'].includes(v.status))
  )
}
function freezeDigest(db, data) {
  return checksum(
    JSON.stringify([
      data,
      ...[data.coverId, data.backdropId].filter(Boolean).map((id) => {
        const a = findAsset(db, id)
        return [a.hash, a.revision, a.rights]
      }),
    ]),
  )
}
function checkData(db, data) {
  check(
    data.title && data.category && data.creator && data.year && Number.isInteger(data.score) && data.review,
    '请先补齐作品资料、年份、评分与简评',
  )
  check(data.editorialConfirmed, '需由编辑确认站方评分和简评')
  return authorizedAssets(db, data)
}
function validateDraft(ctx, data) {
  for (const id of [data.coverId, data.backdropId].filter(Boolean))
    check(allowedAsset(ctx, findAsset(ctx.db, id)), '无权使用所选图片', 403)
}
function version(db, id) {
  return db.prepare('SELECT * FROM versions WHERE id=?').get(id)
}
function work(db, id) {
  const w = db.prepare('SELECT * FROM works WHERE id=?').get(id)
  check(w, '作品不存在', 404)
  return w
}
function dto(ctx, w, v) {
  const data = JSON.parse(v.data),
    current = v.id === w.head_id
  if (!data.coverId && w.legacy_id) {
    const record = ctx.db
      .prepare("SELECT report FROM migration WHERE source=? AND kind='work'")
      .get('work:' + w.id)
    const historical = record ? JSON.parse(record.report).historical : null
    data.missingMedia = historical?.map((item) => item.purpose) ?? []
  }
  for (const slot of ['cover', 'backdrop']) {
    const a = findAsset(ctx.db, data[slot + 'Id'])
    data[slot] = a ? privateUrl(a.id) : ''
    data[slot === 'cover' ? 'credit' : 'backdropCredit'] = a ? JSON.parse(a.rights).credit : ''
  }
  const name = v.editor
    ? ctx.db.prepare('SELECT name FROM users WHERE id=?').get(v.editor)?.name
    : '初始编辑 · 待核验'
  return {
    id: v.id,
    number: v.number,
    data,
    status: v.status,
    note: v.note,
    editorId: v.editor || '',
    editorName: name || '已停用',
    submittedBy: v.submitted_by,
    updatedAt: v.updated,
    canEdit: current && w.state !== 'archived' && v.status === 'draft' && signedInEditor(ctx, v),
    canReturn:
      current && ['submitted', 'approved'].includes(v.status) && can(ctx, 'review') && !member(ctx, v),
    canReview: current && v.status === 'submitted' && can(ctx, 'review') && !member(ctx, v),
    canPublish:
      current && v.status === 'approved' && can(ctx, 'publish') && v.base_generation === w.generation,
  }
}
function canRevise(ctx, w, head) {
  return (
    w.state !== 'archived' &&
    signedInEditor(ctx, head) &&
    !['draft', 'submitted', 'approved'].includes(head.status)
  )
}
function entry(ctx, w, head = version(ctx.db, w.head_id)) {
  check(permitted(ctx, head), '版本未分配给此管理员', 403)
  return {
    id: w.id,
    revision: w.revision,
    state: w.state,
    liveId: w.live_id,
    firstPublishedAt: w.first_published,
    canRevise: canRevise(ctx, w, head),
    version: dto(ctx, w, head),
  }
}
function snapshot(w, v) {
  return {
    revision: w.revision,
    state: w.state,
    liveId: w.live_id,
    version: v.number,
    versionId: v.id,
    status: v.status,
    digest: v.digest || checksum(v.data),
  }
}
export function createDraft(db, id, data, editor, legacy = null) {
  const vid = uid(),
    at = now()
  db.prepare(
    'INSERT INTO works (id,head_id,updated,legacy_id,legacy_time,position) VALUES(?,?,?,?,?,?)',
  ).run(id, vid, at, legacy ? id : null, legacy?.time || null, legacy?.position ?? null)
  db.prepare(
    "INSERT INTO versions(id,work_id,number,base_generation,status,data,editor,contributors,updated) VALUES(?,?,1,0,'draft',?,?,?,?)",
  ).run(vid, id, JSON.stringify(data), editor, JSON.stringify(editor ? [editor] : []), at)
  setAssociations(db, vid, data)
  return vid
}

function publish(ctx, w, v, data, at) {
  const { db, config } = ctx
  check(
    v.status === 'approved' && v.approved_by && v.approved_by !== v.submitted_by,
    '必须先经独立审核',
    409,
  )
  const approved = db
    .prepare(
      "SELECT 1 FROM users JOIN user_caps ON user_caps.user_id=users.id WHERE users.id=? AND status='active' AND role='admin' AND cap='review'",
    )
    .get(v.approved_by)
  check(approved, '审核人权限已失效，需退回再审', 409)
  const { cover, backdrop } = checkData(db, data)
  check(
    v.digest === freezeDigest(db, data) && readyFiles(config, v.render_key, !!backdrop),
    '快照或图片已变更，需重新送审',
    409,
  )
  const base = '/media/' + v.id + '/'
  const publishedAt = w.first_published || at
  const {
    title,
    originalTitle,
    creator,
    year,
    category,
    score,
    review,
    tags,
    featured,
    sourceUrl,
    website,
  } = data
  const doc = {
    id: w.id,
    title,
    originalTitle,
    creator,
    year,
    category,
    score,
    review,
    tags,
    featured,
    website,
    sourceUrl,
    addedAt: publishedAt,
    cover: base + 'hd',
    coverArt: { thumb: base + 'thumb', hd: base + 'hd', x: 0.5, y: 0.5, zoom: 1 },
    credit: JSON.parse(cover.rights).credit,
    ...(backdrop
      ? { backdrop: base + 'backdrop', backdropCredit: JSON.parse(backdrop.rights).credit }
      : {}),
  }
  const search = [title, originalTitle, creator, year, category, ...tags].map(fold).join(' ')
  db.prepare('DELETE FROM published WHERE id=?').run(w.id)
  db.prepare(
    'INSERT INTO published(id,version_id,doc,query_text,category,year,score,sort_title,first_published,featured,feature_order,cover_id,backdrop_id,cover_until,backdrop_until,render_key) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    w.id,
    v.id,
    JSON.stringify(doc),
    search,
    category,
    year,
    score,
    fold(title),
    publishedAt,
    featured ? 1 : 0,
    data.featureOrder,
    cover.id,
    backdrop?.id ?? null,
    cover.until,
    backdrop?.until ?? null,
    v.render_key,
  )
  if (w.live_id)
    db.prepare("UPDATE versions SET status='superseded' WHERE id=? AND status='published'").run(w.live_id)
  db.prepare("UPDATE versions SET status='published',updated=? WHERE id=?").run(at, v.id)
  db.prepare(
    "UPDATE works SET state='online',live_id=?,first_published=?,generation=generation+1 WHERE id=?",
  ).run(v.id, publishedAt, w.id)
  enqueue(db, 'refresh:' + w.id + ':' + (w.generation + 1), 'refresh', {
    id: w.id,
    generation: w.generation + 1,
  })
  invalidate(db)
}
export function takeDown(db, w, at) {
  db.prepare(
    "UPDATE works SET state='offline',generation=generation+1,revision=revision+1,updated=? WHERE id=?",
  ).run(at, w.id)
  db.prepare("UPDATE versions SET status='superseded',updated=? WHERE id=? AND status='published'").run(
    at,
    w.live_id,
  )
  db.prepare(
    "UPDATE versions SET status='returned',note='线上版本已下线，须重新核验',updated=? WHERE id=? AND status IN ('approved','submitted')",
  ).run(at, w.head_id)
  db.prepare('DELETE FROM published WHERE id=?').run(w.id)
  enqueue(db, 'refresh:' + w.id + ':' + (w.generation + 1), 'refresh', {
    id: w.id,
    generation: w.generation + 1,
  })
  invalidate(db)
}
function transition(ctx, action, w, v, rendered, reason) {
  const { db, body, user } = ctx
  const at = now(),
    data = JSON.parse(v.data)
  check(w.state !== 'archived', '作品已归档', 409)
  if (action !== 'revise' && action !== 'offline') check(v.id === w.head_id, '当前版本已变化', 409)
  switch (action) {
    case 'save': {
      need(ctx, 'edit')
      check(v.status === 'draft' && signedInEditor(ctx, v), '无权修改此版本', 403)
      const d = normalizeDraft({ ...data, ...body.data })
      validateDraft(ctx, d)
      db.prepare('UPDATE versions SET data=?,editor=?,contributors=?,updated=? WHERE id=?').run(
        JSON.stringify(d),
        user.id,
        JSON.stringify([user.id]),
        at,
        v.id,
      )
      setAssociations(db, v.id, d)
      break
    }
    case 'submit': {
      need(ctx, 'edit')
      check(v.status === 'draft' && signedInEditor(ctx, v), '只能提交本人草稿', 403)
      checkData(db, data)
      check(rendered?.digest === freezeDigest(db, data), '素材授权已变更，请重试', 409)
      db.prepare(
        "UPDATE versions SET status='submitted',editor=?,submitted_by=?,contributors=?,base_generation=?,digest=?,render_key=?,note=?,updated=? WHERE id=?",
      ).run(
        user.id,
        user.id,
        JSON.stringify([user.id]),
        w.generation,
        rendered.digest,
        rendered.key,
        reason,
        at,
        v.id,
      )
      break
    }
    case 'withdraw':
      need(ctx, 'edit')
      check(v.status === 'submitted' && user.id === v.submitted_by, '只能撤回本人待审版本', 403)
      db.prepare("UPDATE versions SET status='withdrawn',note=?,updated=? WHERE id=?").run(reason, at, v.id)
      break
    case 'approve':
      need(ctx, 'review')
      check(v.status === 'submitted' && v.base_generation === w.generation, '版本未处于待审状态', 409)
      check(!member(ctx, v), '不可审核本人参与的版本', 403)
      checkData(db, data)
      check(
        v.digest === freezeDigest(db, data) && readyFiles(ctx.config, v.render_key, !!data.backdropId),
        '需要重新核验素材',
        409,
      )
      db.prepare("UPDATE versions SET status='approved',approved_by=?,note=?,updated=? WHERE id=?").run(
        user.id,
        reason || v.note,
        at,
        v.id,
      )
      break
    case 'return':
      need(ctx, 'review')
      check(['submitted', 'approved'].includes(v.status), '该版本不可退回', 409)
      check(!member(ctx, v), '不可处理本人参与的审核', 403)
      db.prepare("UPDATE versions SET status='returned',note=?,updated=? WHERE id=?").run(reason, at, v.id)
      break
    case 'publish':
      need(ctx, 'publish')
      check(v.base_generation === w.generation, '线上版本已变化', 409)
      publish(ctx, w, v, data, at)
      break
    case 'offline':
      need(ctx, 'publish')
      check(w.state === 'online' && w.live_id === v.id, '公开版本已变化', 409)
      takeDown(db, w, at)
      break
    case 'archive':
      need(ctx, 'publish')
      check(
        w.state !== 'online' && !['submitted', 'approved'].includes(v.status),
        '请先下线或结束审核',
        409,
      )
      db.prepare("UPDATE works SET state='archived',generation=generation+1 WHERE id=?").run(w.id)
      break
    case 'revise': {
      need(ctx, 'edit')
      const head = version(db, w.head_id)
      check(canRevise(ctx, w, head) && permitted(ctx, v), '不能从此版本修订，或已有待处理版本', 409)
      const next = uid()
      db.prepare(
        "INSERT INTO versions(id,work_id,number,base_generation,status,data,editor,contributors,updated) VALUES(?,?,?,?,'draft',?,?,?,?)",
      ).run(
        next,
        w.id,
        head.number + 1,
        w.generation,
        JSON.stringify({ ...data, editorialConfirmed: false }),
        user.id,
        JSON.stringify([user.id]),
        at,
      )
      setAssociations(db, next, data)
      db.prepare('UPDATE works SET head_id=? WHERE id=?').run(next, w.id)
      break
    }
    default:
      fail(404, '未找到操作')
  }
  if (action !== 'offline')
    db.prepare('UPDATE works SET revision=revision+1,updated=? WHERE id=?').run(at, w.id)
  if (['submit', 'approve', 'withdraw', 'return', 'publish', 'offline'].includes(action)) {
    enqueue(db, 'notice:' + w.id + ':' + (w.revision + 1), 'notice', {
      workId: w.id,
      action,
      version: v.id,
    })
  }
}
async function command(ctx, id, action) {
  const { db, body, user } = ctx
  const creator = action === 'create'
  const key = text(body.key, 120, true)
  check(/^[a-zA-Z0-9_-]{8,120}$/.test(key), '请提供有效操作编号')
  const token = user.id + ':' + key
  const fingerprint = checksum(JSON.stringify([action, id, body]))
  const replay = () => {
    const record = db.prepare('SELECT * FROM command_keys WHERE id=?').get(token)
    if (!record) return null
    check(record.fingerprint === fingerprint, '同一操作编号不能重复用于其他内容', 409)
    return entry(ctx, work(db, record.result))
  }
  const repeat = replay()
  if (repeat) return ctx.send({ entry: repeat, replayed: true })
  const reason = text(body.reason, 500, ['return', 'submit', 'archive', 'offline'].includes(action))
  let rendered
  if (action === 'submit') {
    need(ctx, 'edit')
    const w = work(db, id),
      v = version(db, w.head_id)
    check(w.revision === body.revision && v.id === body.versionId, '版本已变化，请刷新', 409)
    check(signedInEditor(ctx, v) && v.status === 'draft', '只能提交本人草稿', 403)
    const data = JSON.parse(v.data)
    const assets = checkData(db, data)
    rendered = { digest: freezeDigest(db, data), key: await render(ctx.config, data, assets) }
    ctx.recheck()
    need(ctx, 'edit')
    check(user.id === ctx.user.id, '登录状态已变化', 403)
  }
  if (['approve', 'publish', 'offline', 'archive', 'return'].includes(action)) ctx.recent()
  const result = ctx.tx(() => {
    const again = replay()
    if (again) return again
    let before = null
    if (creator) {
      need(ctx, 'edit')
      const data = normalizeDraft(body.data)
      validateDraft(ctx, data)
      id = uid()
      createDraft(db, id, data, user.id)
    } else {
      const w = work(db, id)
      const v = version(db, body.versionId || '')
      check(v?.work_id === id, '请指定所属作品的版本', 409)
      check(permitted(ctx, v), '不可访问此版本', 403)
      if (w.revision !== body.revision) {
        const err = Object.assign(new Error('作品已被更新，请重新载入并核对差异'), {
          status: 409,
          code: 'CONFLICT',
          latest: { revision: w.revision, state: w.state },
        })
        throw err
      }
      before = snapshot(w, v)
      transition(ctx, action, w, v, rendered, reason)
    }
    const current = work(db, id)
    ctx.audit('work.' + action, id, before, snapshot(current, version(db, current.head_id)), reason)
    db.prepare('INSERT INTO command_keys VALUES(?,?,?)').run(token, fingerprint, id)
    return entry(ctx, current)
  })
  return ctx.send({ entry: result }, creator ? 201 : 200)
}

function events(db, where, params) {
  return db
    .prepare('SELECT * FROM audit ' + where + ' ORDER BY id DESC LIMIT ? OFFSET ?')
    .all(...params)
    .map((row) => ({
      id: row.id,
      actor:
        row.actor === 'system'
          ? '系统'
          : (db.prepare("SELECT name FROM users WHERE id=? AND role='admin'").get(row.actor)?.name ||
              '账号') +
            ' · ' +
            row.actor.slice(0, 8),
      action: row.action,
      target: row.target,
      requestId: row.request_id,
      before: JSON.parse(row.before_json),
      after: JSON.parse(row.after_json),
      at: row.at,
      reason: row.reason,
    }))
}
function adminList(ctx) {
  const { db, url, send } = ctx,
    p = url.searchParams
  const { page, limit, offset } = paginate(url)
  const state = p.get('state') || '',
    word = fold(text(p.get('q'), 240)),
    category = p.get('category') || ''
  const counts = {
    draft: 0,
    approved: 0,
    returned: 0,
    submitted: 0,
    withdrawn: 0,
    online: 0,
    archived: 0,
    unpublished: 0,
    offline: 0,
  }
  const out = [],
    categories = new Set()
  for (const row of db
    .prepare(
      'SELECT w.*,v.status,v.editor,v.data FROM works w JOIN versions v ON w.head_id=v.id ORDER BY CASE WHEN w.legacy_id IS NOT NULL AND w.revision=1 THEN 1 ELSE 0 END,CASE WHEN w.legacy_id IS NOT NULL AND w.revision=1 THEN w.position END DESC,w.updated DESC,w.id ASC',
    )
    .iterate()) {
    if (!permitted(ctx, row)) continue
    const d = JSON.parse(row.data)
    if (d.category) categories.add(d.category)
    if (row.state !== 'archived' && row.status in counts) counts[row.status]++
    counts[row.state]++
    if (row.state === 'archived' && state !== 'archived') continue
    if (state ? state !== row.status && state !== row.state : row.state === 'archived') continue
    if (category && category !== d.category) continue
    if (
      word &&
      ![d.title, d.originalTitle, d.creator, d.year, d.category, ...d.tags].some((v) =>
        fold(v).includes(word),
      )
    )
      continue
    out.push(row)
  }
  return send({
    rows: out.slice(offset, offset + limit).map((w) => entry(ctx, w)),
    counts,
    total: out.length,
    page,
    limit,
    categories: [...categories].sort((a, b) => a.localeCompare(b, 'zh-CN')),
    discovery: true,
  })
}
export async function adminRoutes(ctx) {
  const { db, path, method, body, user, send } = ctx
  if (method === 'POST' && ['/api/discover', '/api/gallery', '/api/cover-preview'].includes(path)) {
    need(ctx, 'edit')
    const controller = new AbortController()
    ctx.res.once('close', () => controller.abort())
    if (path === '/api/cover-preview') {
      const { bytes, type } = await remoteImage(body?.url, controller.signal)
      return ctx.raw(200, type, bytes)
    }
    const result =
      path === '/api/discover'
        ? await discover(body, controller.signal)
        : await gallery(body, controller.signal)
    return send(result)
  }
  if (!path.startsWith('/api/admin/')) return false
  if (path === '/api/admin/audit' && method === 'GET') {
    need(ctx, 'audit')
    const { page, limit, offset } = paginate(ctx.url)
    return send({
      events: events(db, '', [limit, offset]),
      total: db.prepare('SELECT count(*) n FROM audit').get().n,
      page,
      limit,
    })
  }
  if (path === '/api/admin/complaints' && method === 'GET') {
    need(ctx, 'publish')
    return send({
      complaints: db
        .prepare(
          'SELECT id,work_id workId,message,contact,status,at,decision FROM complaints ORDER BY at DESC',
        )
        .all(),
    })
  }
  const complaint = /^\/api\/admin\/complaints\/([\w-]+)\/resolve$/.exec(path)
  if (complaint && method === 'POST') {
    need(ctx, 'publish')
    ctx.recent()
    const reason = text(body.reason, 500, true)
    ctx.tx(() => {
      check(
        db
          .prepare("UPDATE complaints SET status='resolved',decision=? WHERE id=? AND status='open'")
          .run(reason, complaint[1]).changes,
        '记录已处理或找不到',
        409,
      )
      ctx.audit('complaint.resolve', complaint[1], { status: 'open' }, { status: 'resolved' }, reason)
    })
    return send({ ok: true })
  }
  need(ctx, 'edit', 'review', 'publish')
  if (path === '/api/admin/works') {
    if (method === 'GET') return adminList(ctx)
    if (method === 'POST') return command(ctx, null, 'create')
  }
  const m = /^\/api\/admin\/works\/([\w-]{1,128})(?:\/(\w+))?$/.exec(path)
  if (!m) return false
  const id = m[1]
  if (method === 'GET' && !m[2]) {
    const w = work(db, id)
    return send({
      entry: entry(ctx, w),
      versions: db
        .prepare('SELECT * FROM versions WHERE work_id=? ORDER BY number DESC')
        .all(id)
        .filter((v) => permitted(ctx, v))
        .map((v) => dto(ctx, w, v)),
      events: events(db, "WHERE target=? AND action LIKE 'work.%'", [id, 200, 0]),
    })
  }
  if (method === 'POST' && m[2] && m[2] !== 'create') return command(ctx, id, m[2])
  return false
}
