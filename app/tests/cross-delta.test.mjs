import { listenTestServer } from '../ops/loopback.mjs'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import sharp from 'sharp'
import ts from 'typescript'
import { migrate } from '../ops/migrate.mjs'
import { createSite } from '../server/index.mjs'
import { bootstrapAdmins, latestMail } from './identity-fixture.mjs'
import { act, apiClient, syntheticCover, testRights } from './site-fixture.mjs'

// Independent oracle transcribed from §8.1. The three historical paths are
// strings only. Never resolve them against a filesystem or request the URLs.
const id = 'b4e11ae9-830b-4f45-8900-e5e44866f3b3'
const timestamp = '2026-12-26T16:25:57.052Z'
const link = 'https://bgm.tv/subject/406727'
const fields = {
  title: '潜水员戴夫',
  originalTitle: 'DAVE THE DIVER',
  category: '游戏',
  creator: 'MINTROCKET',
  year: 2023,
  score: 95,
  review: '不错的模拟经营+水下探索',
  tags: ['AVG', 'Windows', 'PC', 'iOS', 'NS', 'Android'],
  featured: true,
  website: link,
}
const refs = [
  ['cover', '6bf53c2fef48f7ca7e88cfb59ba84fdbf2982f168e1b8d7ce6c407761555f842', 'jpg', 75304],
  ['thumb', '97045332abd8fe83cd15fa399051325b5348078224b9d1104ed8ee72fc810837', 'webp', 19056],
  ['hd', 'cb4fd2c238a6fd3d5d2a54ea37699a37883bfdc17ee1c9d7671b0d46ec21b963', 'webp', 36440],
].map(([purpose, sha256, ext, bytes]) => ({
  purpose,
  sha256,
  path: '/uploads/' + sha256 + '.' + ext,
  bytes,
  status: 'pending',
}))
const adminPath = '/api/admin/works/' + id
const publicPath = '/api/works/' + id
const payload = (entry, data = {}) => ({
  revision: entry.revision,
  versionId: entry.version.id,
  key: randomUUID(),
  reason: '单条试迁验证',
  data,
})

async function isolated(t) {
  const parent = realpathSync.native(tmpdir())
  const dir = mkdtempSync(join(parent, 'sixuan-cross-delta-'))
  const source = join(dir, 'empty')
  const root = join(dir, 'target')
  mkdirSync(source)
  let site, origin
  const localFetch = globalThis.fetch.bind(globalThis)
  const external = []
  t.mock.method(globalThis, 'fetch', (address, init) => {
    const href = address instanceof Request ? address.url : String(address)
    if (!origin || new URL(href).origin !== origin) {
      external.push(true)
      throw new Error('试迁时不允许向外部发送请求')
    }
    return localFetch(address, { ...init, redirect: 'error' })
  })
  t.after(async () => {
    if (site?.server.listening) await new Promise((done) => site.server.close(done))
    else site?.db.close()
    const target = realpathSync.native(dir)
    assert.equal(dirname(target), parent)
    assert.match(basename(target), /^sixuan-cross-delta-[a-z0-9]{6}$/i)
    const untouched = readdirSync(source)
    rmSync(target, { recursive: true, force: true })
    assert.deepEqual(untouched, [])
    assert.equal(external.length, 0)
  })
  const run = () => migrate({ source, root, apply: true })
  const first = await run()
  assert.equal(first.mode, 'minimal')
  assert.equal(first.inserted, 1)
  assert.equal(first.works, 1)
  assert.equal(first.publicCount, 0)
  assert.deepEqual(first.conflicts, [])
  site = createSite({ root, port: 0 })
  const { config, db, server } = site
  assert.ok(config.local && config.root === root && config.host === '127.0.0.1')
  await listenTestServer(server)
  origin = config.origin
  const [editor, reviewer] = await bootstrapAdmins(origin, config, db)
  return {
    run,
    origin,
    db,
    config,
    visitor: apiClient(origin),
    edit: apiClient(origin, editor),
    review: apiClient(origin, reviewer),
  }
}

function snapshot(db) {
  const row = db
    .prepare(
      `SELECT w.*,v.data,v.status,v.render_key FROM works w
    JOIN versions v ON w.head_id=v.id AND w.id=v.work_id WHERE w.id=?`,
    )
    .get(id)
  assert.ok(row)
  const source = db.prepare('SELECT target,report FROM migration WHERE source=?').get('work:' + id)
  assert.equal(source.target, id)
  return { row, data: JSON.parse(row.data), report: JSON.parse(source.report) }
}

function checkHistory({ legacy, historical }) {
  for (const [field, value] of Object.entries(fields)) assert.deepEqual(legacy[field], value, field)
  assert.equal(legacy.id, id)
  assert.equal(legacy.addedAt, timestamp)
  assert.equal(legacy.backdrop, '')
  assert.equal(legacy.cover, refs[0].path)
  assert.equal(legacy.infoSource.source, 'Bangumi')
  assert.equal(legacy.infoSource.sourceUrl, link)
  assert.equal(legacy.infoSource.license, 'CC BY-SA 3.0（已有版权的作品除外）')
  const art = legacy.coverArt
  assert.equal(art.thumb, refs[1].path)
  assert.equal(art.hd, refs[2].path)
  assert.equal(art.source, 'Steam')
  assert.equal(art.sourceUrl, 'https://store.steampowered.com/app/1868140/')
  assert.equal(
    art.imageUrl,
    'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1868140/library_600x900_2x.jpg',
  )
  assert.equal(art.license, '图片版权归原权利人所有，使用前请确认授权。')
  assert.equal(art.storage, 'confirmed')
  assert.deepEqual([art.x, art.y, art.zoom], [0.5, 0.5, 1])
  assert.equal(historical.length, 3)
  for (const ref of refs)
    assert.deepEqual(
      historical.find((item) => item.purpose === ref.purpose),
      ref,
    )
}

async function readerClient({ origin, visitor, config }) {
  const credentials = { email: 'delta-reader@example.test', password: randomBytes(20).toString('hex') }
  await visitor('/api/account/register', { ...credentials, terms: '1.0', privacy: '1.0' })
  const { token } = latestMail(config, credentials.email, 'verify')
  await visitor('/api/account/verify', { token })
  const response = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  })
  assert.equal(response.status, 200)
  const { user, csrf } = await response.json()
  assert.equal(user.role, 'user')
  const cookie = response.headers.get('set-cookie').split(';')[0]
  return apiClient(origin, { headers: { Cookie: cookie, 'X-CSRF-Token': csrf } })
}

test('A02 缺种子只导入文档增量，零公开，重复导入不覆盖编辑，确认简评仍不能无图送审', async (t) => {
  const context = await isolated(t)
  const { db, run, visitor, edit, review } = context
  const initial = snapshot(db)
  const { row, data } = initial
  assert.equal(row.id, id)
  assert.equal(row.legacy_id, id)
  assert.equal(row.legacy_time, timestamp)
  assert.equal(row.position, 55)
  assert.equal(row.state, 'unpublished')
  assert.equal(row.status, 'draft')
  assert.equal(row.live_id, null)
  assert.equal(row.render_key, null)
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(data[key], value, key)
  assert.equal(data.sourceUrl, link)
  assert.equal(data.coverId, '')
  assert.equal(data.backdropId, '')
  assert.equal(data.editorialConfirmed, false)
  assert.deepEqual(data.coverArt, { x: 0.5, y: 0.5, zoom: 1 })
  assert.doesNotMatch(row.data, /\/uploads\/|steamstatic\.com/)
  checkHistory(initial.report)
  assert.equal(db.prepare('SELECT count(*) AS n FROM assets').get().n, 0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM asset_refs').get().n, 0)
  const again = await run()
  assert.deepEqual([again.inserted, again.skipped, again.works, again.publicCount], [0, 1, 1, 0])
  assert.deepEqual(again.conflicts, [])
  assert.deepEqual(snapshot(db), initial)
  assert.equal(db.prepare('SELECT count(*) AS n FROM versions').get().n, 1)
  assert.deepEqual((await visitor('/api/works')).featured, [])
  await visitor(publicPath, undefined, 'GET', 404)
  await visitor(adminPath, undefined, 'GET', 401)
  const reader = await readerClient(context)
  await reader(adminPath, undefined, 'GET', 403)
  const { entry } = await edit(adminPath)
  assert.equal(entry.version.canEdit, true)
  assert.equal(entry.version.data.cover, '')
  assert.equal(entry.version.data.backdrop, '')
  await reader(adminPath + '/save', payload(entry), 'POST', 403)
  await review(adminPath + '/save', payload(entry), 'POST', 403)
  const amended = await act(edit, entry, 'save', { data: { editorialConfirmed: true, score: 91 } })
  assert.equal(amended.version.data.editorialConfirmed, true)
  const rejected = await edit(adminPath + '/submit', payload(amended), 'POST', 400)
  assert.match(rejected.error, /封面/)
  const after = snapshot(db)
  assert.equal(after.row.status, 'draft')
  assert.equal(after.row.render_key, null)
  assert.equal(after.data.score, 91)
  const conflict = await run()
  assert.equal(conflict.inserted, 0)
  assert.equal(conflict.conflicts.length, 1)
  assert.equal(conflict.conflicts[0].id, id)
  const diff = conflict.conflicts[0].fields.find((item) => item.field === 'score')
  assert.deepEqual([diff?.incoming, diff?.current], [95, 91])
  assert.deepEqual(snapshot(db), after)
  assert.equal(db.prepare('SELECT count(*) AS n FROM works').get().n, 1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM published').get().n, 0)
  const { entry: namesake } = await edit('/api/admin/works', {
    key: randomUUID(),
    data: { title: fields.title, year: fields.year, category: fields.category },
  })
  assert.notEqual(namesake.id, id)
  const flagged = await run()
  assert.equal(flagged.inserted, 0)
  assert.deepEqual(
    flagged.duplicates.map((item) => [item.id, item.otherIds]),
    [[id, [namesake.id]]],
  )
  assert.deepEqual(snapshot(db), after)
  assert.equal(db.prepare('SELECT count(*) AS n FROM works').get().n, 2)
  assert.equal((await visitor('/api/works')).total, 0)
  t.diagnostic('单条已验证，54 条基础数据待核对')
})

// Render the actual component from this checkout in memory. No dist build,
// browser installation, network media or persistent browser profile is needed.
async function spotlightMarkup(items) {
  const prefix = new URL('../ui/', import.meta.url).href
  const hooks = registerHooks({
    resolve(specifier, ctx, next) {
      if (ctx.parentURL?.startsWith(prefix) && /^\.\/(catalog|api|navigation)$/.test(specifier)) {
        return next(specifier + '.ts', ctx)
      }
      return next(specifier, ctx)
    },
    load(url, ctx, next) {
      if (!url.startsWith(prefix) || !/\.tsx?$/.test(url)) return next(url, ctx)
      const output = ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
        fileName: url,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
        },
      })
      return { format: 'module', source: output.outputText, shortCircuit: true }
    },
  })
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  try {
    globalThis.window = { matchMedia: () => ({ matches: true }) }
    const { Spotlight } = await import('../ui/Parts.tsx')
    return renderToStaticMarkup(
      createElement(Spotlight, { items, actions: { saved: [], open() {}, save() {} } }),
    )
  } finally {
    hooks.deregister()
    if (before) Object.defineProperty(globalThis, 'window', before)
    else delete globalThis.window
  }
}

test('A02 独立演练用新创作的授权测试封面，生成衍生图、独立审核并在无横幅时展示中性封面', async (t) => {
  const { db, origin, visitor, edit, review } = await isolated(t)
  const { entry } = await edit(adminPath)
  const raw = await syntheticCover('#536679')
  const hash = createHash('sha256').update(raw).digest('hex')
  assert.ok(!refs.some((ref) => ref.sha256 === hash))
  const { media } = await edit('/api/admin/media', raw)
  const asset = db.prepare('SELECT hash,ready FROM assets WHERE id=?').get(media.id)
  assert.equal(asset.hash, hash)
  assert.equal(asset.ready, 0)
  const updated = await act(edit, entry, 'save', { data: { coverId: media.id, editorialConfirmed: true } })
  const blocked = await edit(adminPath + '/submit', payload(updated), 'POST', 409)
  assert.match(blocked.error, /授权/)
  const { media: authorized } = await edit('/api/admin/media/' + media.id + '/rights', {
    revision: media.revision,
    rights: testRights,
  })
  assert.equal(authorized.ready, true)
  const submitted = await act(edit, updated, 'submit')
  assert.equal(submitted.version.status, 'submitted')
  assert.ok(snapshot(db).row.render_key)
  const base = origin + '/media/' + submitted.version.id + '/'
  assert.equal((await fetch(base + 'hd')).status, 404)
  await visitor(publicPath, undefined, 'GET', 404)
  await edit(adminPath + '/approve', payload(submitted), 'POST', 403)
  const approved = await act(review, submitted, 'approve')
  await visitor(publicPath, undefined, 'GET', 404)
  const published = await act(review, approved, 'publish')
  assert.equal(published.state, 'online')
  const { work } = await visitor(publicPath)
  assert.equal(work.id, id)
  assert.equal(work.featured, true)
  assert.equal(work.cover, '/media/' + submitted.version.id + '/hd')
  assert.equal(work.backdrop, undefined)
  assert.doesNotMatch(JSON.stringify(work), /\/uploads\/|steamstatic\.com|confirmed/)
  for (const name of ['hd', 'thumb']) {
    const response = await fetch(base + name)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/webp')
    const bitmap = await sharp(Buffer.from(await response.arrayBuffer()))
      .raw()
      .toBuffer({ resolveWithObject: true })
    assert.ok(bitmap.info.height > bitmap.info.width && bitmap.info.width > 0)
  }
  assert.equal((await fetch(base + 'backdrop')).status, 404)
  const { featured } = await visitor('/api/works')
  assert.deepEqual(
    featured.map((item) => item.id),
    [id],
  )
  const html = await spotlightMarkup(featured)
  assert.match(html, /class="spotlight no-banner"/)
  assert.match(html, /<img[^>]+class="cover"/)
  assert.ok(html.includes('src="' + work.cover + '"'))
  assert.doesNotMatch(html, /hero-photo|\/backdrop|\/uploads\//)
  checkHistory(snapshot(db).report)
})
