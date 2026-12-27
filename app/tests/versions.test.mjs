import { listenTestServer } from '../ops/loopback.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createSite } from '../server/index.mjs'
import { grant } from '../server/identity-store.mjs'
import { maintain } from '../server/maintenance.mjs'
import { act, apiClient, grantCover, seedPublic, syntheticCover, testRights } from './site-fixture.mjs'

const admin = '/api/admin/works/'
const publicAPI = '/api/works/'
const payload = (entry, overrides = {}) => ({
  key: randomUUID(),
  revision: entry.revision,
  versionId: entry.version.id,
  reason: '测试作品复核',
  ...overrides,
})

// A new private, empty site for each scenario. Never resolve any configured application data directory.
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sixuan-versions-'))
  const { server, db, config } = createSite({ root, port: 0 })
  t.after(async () => {
    if (server.listening) {
      const closing = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await closing
    }
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  assert.ok(config.local && config.root === root)
  await listenTestServer(server)
  const base = 'http://127.0.0.1:' + server.address().port
  const sample = await seedPublic(base, config, db)
  const visitor = apiClient(base)
  const [one] = sample.works
  const read = () => visitor(publicAPI + one.id).then((r) => r.work)
  const detail = () => sample.reviewer(admin + one.id)
  const posted = await read()
  const resource = async (path, expected) => {
    const reply = await fetch(base + path)
    assert.equal(reply.status, expected, path)
    await reply.body?.cancel()
  }
  return { ...sample, one, db, config, base, visitor, read, detail, posted, resource }
}

async function submitted(site) {
  const draft = await act(site.editor, site.one, 'revise')
  assert.equal(draft.version.number, 2)
  assert.equal(draft.version.data.editorialConfirmed, false)
  const changed = await act(site.editor, draft, 'save', {
    data: {
      title: '潮汐修订稿',
      score: 71,
      tags: ['未公开标签'],
      editorialConfirmed: true,
    },
  })
  return act(site.editor, changed, 'submit')
}

test('A04 · 角色权限和作品参与人双重校验，授予审核能力后仍不可自审或跳过审批', async (t) => {
  const site = await fixture(t)
  const { editor, reviewer, visitor, one, admins, db, read, posted } = site
  const pending = await submitted(site)
  const command = admin + one.id + '/'
  await visitor(command + 'approve', payload(pending), 'POST', 401)
  await editor(command + 'approve', payload(pending), 'POST', 403)
  await editor(command + 'publish', payload(pending), 'POST', 403)
  await reviewer(command + 'withdraw', payload(pending), 'POST', 403)
  // Provision a multi-capability actor only in this synthetic fixture. Verify
  // that a role check alone cannot authorize a member to approve their revision.
  const [author] = admins
  try {
    grant(db, author.id, [...author.user.caps, 'review', 'publish'])
    const { user } = await editor('/api/session')
    assert.ok(user.caps.includes('review') && user.caps.includes('publish'))
    const { entry } = await editor(admin + one.id)
    assert.equal(entry.version.canReview, false)
    assert.equal(entry.version.canReturn, false)
    await editor(command + 'approve', payload(pending), 'POST', 403)
    await editor(command + 'return', payload(pending), 'POST', 403)
    await editor(command + 'publish', payload(pending), 'POST', 409)
  } finally {
    grant(db, author.id, author.user.caps)
  }
  assert.deepEqual(await read(), posted)
  const approved = await act(reviewer, pending, 'approve')
  await editor(command + 'publish', payload(approved), 'POST', 403)
  assert.deepEqual(await read(), posted)
})

test('A05 · 草稿、送审、退回和通过均不改线上版本，待审快照与授权不可原地覆盖', async (t) => {
  const site = await fixture(t)
  const { one, editor, reviewer, visitor, read, posted, detail } = site
  const v2 = await submitted(site)
  assert.equal(v2.state, 'online')
  assert.equal(v2.liveId, one.liveId)
  assert.deepEqual(await read(), posted)
  const { works, index, featured } = await visitor('/api/works?search=' + encodeURIComponent('潮汐修订稿'))
  assert.deepEqual(works, [])
  assert.ok(!index.tags.includes('未公开标签'))
  assert.ok(featured.some((w) => w.id === one.id && w.title === posted.title))
  await editor(admin + one.id + '/save', payload(v2, { data: { score: 0 } }), 'POST', 403)
  const { media } = await editor('/api/admin/media')
  const cover = media.find((a) => a.id === v2.version.data.coverId)
  const updated = await editor('/api/admin/media/' + cover.id + '/rights', {
    revision: cover.revision,
    rights: { ...testRights, credit: '更新后的署名' },
  })
  assert.notEqual(updated.media.id, cover.id)
  assert.equal((await detail()).entry.version.data.credit, testRights.credit)
  assert.deepEqual(await read(), posted)
  await reviewer(admin + one.id + '/return', payload(v2, { reason: ' ' }), 'POST', 400)
  const returned = await act(reviewer, v2, 'return', { reason: '请复查署名' })
  assert.equal(returned.version.status, 'returned')
  assert.equal(returned.version.note, '请复查署名')
  assert.deepEqual(await read(), posted)
  const draft = await act(editor, returned, 'revise')
  assert.equal(draft.version.number, 3)
  assert.equal(draft.version.data.editorialConfirmed, false)
  await editor(admin + one.id + '/submit', payload(draft), 'POST', 400)
  const amended = await act(editor, draft, 'save', {
    data: { coverId: updated.media.id, editorialConfirmed: true },
  })
  const sent = await act(editor, amended, 'submit')
  const approved = await act(reviewer, sent, 'approve')
  assert.equal(approved.version.status, 'approved')
  assert.deepEqual(await read(), posted)
  const { versions } = await detail()
  assert.deepEqual(
    versions.map((v) => v.status),
    ['approved', 'returned', 'published'],
  )
  assert.equal(versions[0].data.credit, '更新后的署名')
  assert.equal(versions[1].data.credit, testRights.credit)
})

test('A05/A06 · 发布请求重试只切换一次，保留首次发布时间，历史复制需重新送审', async (t) => {
  const site = await fixture(t)
  const { one, editor, reviewer, posted, read, resource, detail } = site
  const pending = await submitted(site)
  const approved = await act(reviewer, pending, 'approve')
  assert.deepEqual(await read(), posted)
  const body = payload(approved)
  const route = admin + one.id + '/publish'
  const replies = await Promise.all([reviewer(route, body), reviewer(route, body)])
  assert.equal(replies.filter((r) => r.replayed).length, 1)
  assert.deepEqual(replies[0].entry, replies[1].entry)
  assert.equal((await reviewer(route, body)).replayed, true)
  await reviewer(route, { ...body, reason: '同一操作编号不可换参数' }, 'POST', 409)
  const current = await read()
  assert.equal(current.id, posted.id)
  assert.equal(current.title, '潮汐修订稿')
  assert.equal(current.score, 71)
  assert.equal(current.addedAt, posted.addedAt)
  assert.notEqual(current.cover, posted.cover)
  await resource(current.cover, 200)
  await resource(posted.cover, 404)
  await resource(posted.coverArt.thumb, 404)
  const { entry, versions, events } = await detail()
  assert.equal(entry.firstPublishedAt, one.firstPublishedAt)
  assert.equal(entry.revision, approved.revision + 1)
  assert.deepEqual(
    versions.map((v) => v.status),
    ['published', 'superseded'],
  )
  const writes = events.filter(
    (row) => row.action === 'work.publish' && row.after?.versionId === pending.version.id,
  )
  assert.equal(writes.length, 1)
  const publisher = site.admins[1]
  assert.equal(writes[0].actor, publisher.name + ' · ' + publisher.id.slice(0, 8))
  const record = site.db.prepare('SELECT actor FROM audit WHERE id=?').get(writes[0].id)
  assert.equal(record.actor, publisher.id)
  assert.equal(writes[0].before.status, 'approved')
  assert.equal(writes[0].after.status, 'published')
  assert.ok(writes[0].reason && writes[0].requestId && Date.parse(writes[0].at))
  const restored = await act(editor, entry, 'revise', { versionId: one.liveId })
  assert.equal(restored.version.number, 3)
  assert.equal(restored.version.status, 'draft')
  assert.equal(restored.version.data.title, posted.title)
  assert.equal(restored.version.data.editorialConfirmed, false)
  await reviewer(route, payload(restored), 'POST', 409)
  assert.deepEqual(await read(), current)
})

test('A06 · 同一 revision 两次并发写入只接受一次，冲突响应可定位当前版本', async (t) => {
  const { one, editor, base, admins, detail, posted, read } = await fixture(t)
  const draft = await act(editor, one, 'revise')
  const save = async (score) => {
    const res = await fetch(base + admin + one.id + '/save', {
      method: 'POST',
      headers: admins[0].headers,
      body: JSON.stringify(payload(draft, { data: { score } })),
    })
    return { status: res.status, body: await res.json(), score }
  }
  const [winner, loser] = (await Promise.all([save(82), save(83)])).sort((a, b) => a.status - b.status)
  assert.equal(winner.status, 200)
  assert.equal(loser.status, 409)
  assert.equal(loser.body.code, 'CONFLICT')
  assert.equal(loser.body.latest.revision, draft.revision + 1)
  const after = await detail()
  assert.equal(after.entry.version.data.score, winner.score)
  assert.equal(after.entry.revision, draft.revision + 1)
  assert.equal(after.events.filter((e) => e.action === 'work.save').length, 1)
  assert.deepEqual(await read(), posted)
})

test('A07 · 下线中断待发布并阻止旧刷新任务复活内容，重复归档不重复生效', async (t) => {
  const site = await fixture(t)
  const { one, editor, reviewer, visitor, posted, base, db, config, resource, detail } = site
  const draft = await act(editor, one, 'revise')
  const backdrop = await grantCover(editor, await syntheticCover('#46384d'))
  const banner = await act(editor, draft, 'save', {
    data: { backdropId: backdrop.id, editorialConfirmed: true },
  })
  const active = await act(
    reviewer,
    await act(reviewer, await act(editor, banner, 'submit'), 'approve'),
    'publish',
  )
  const current = await site.read()
  await resource(current.backdrop, 200)
  await resource(posted.cover, 404)
  const next = await act(editor, active, 'revise')
  const pending = await act(
    editor,
    await act(editor, next, 'save', { data: { editorialConfirmed: true } }),
    'submit',
  )
  const waiting = await act(reviewer, pending, 'approve')
  const route = admin + one.id + '/'
  await reviewer(route + 'archive', payload(waiting), 'POST', 409)
  const cached = await visitor('/api/works')
  assert.ok(cached.featured.some((w) => w.id === one.id))
  assert.ok(cached.topics.some((t) => t.slug === 'future'))
  await reviewer('/api/favorites/' + one.id, {}, 'PUT')
  const start = performance.now()
  const hidden = await act(reviewer, waiting, 'offline', { versionId: active.liveId })
  assert.equal(hidden.state, 'offline')
  assert.equal(hidden.version.status, 'returned')
  await reviewer(route + 'publish', payload(waiting), 'POST', 409)
  await reviewer(route + 'publish', payload(hidden), 'POST', 409)
  async function verifyHidden() {
    await visitor(publicAPI + one.id, undefined, 'GET', 404)
    for (const path of [
      '/api/works',
      '/api/works?sort=highest',
      '/api/works?topic=future',
      '/api/works?search=' + encodeURIComponent(current.title),
    ]) {
      const data = await visitor(path)
      assert.ok([...data.works, ...data.featured].every((w) => w.id !== one.id))
      assert.ok(!data.topics.some((t) => t.slug === 'future'))
    }
    assert.deepEqual((await visitor('/api/works/resolve', { ids: [one.id] })).works, [])
    const saved = await reviewer('/api/favorites')
    assert.deepEqual(saved.ids, [one.id])
    assert.deepEqual(saved.works, [])
    assert.equal(JSON.stringify(saved).includes(current.title), false)
    assert.equal(JSON.stringify(saved).includes(current.cover), false)
    for (const path of [current.cover, current.coverArt.thumb, current.backdrop]) await resource(path, 404)
    const response = await fetch(base + '/sitemap.xml')
    assert.equal(response.status, 200)
    const map = await response.text()
    assert.ok(!map.includes('/works/' + one.id))
  }
  await verifyHidden()
  maintain(db, config)
  await verifyHidden()
  assert.ok(performance.now() - start < 60000, '受控入口下线传播超过 60 秒')
  const archive = payload(hidden)
  const archived = await reviewer(route + 'archive', archive)
  assert.equal(archived.entry.state, 'archived')
  assert.equal((await reviewer(route + 'archive', archive)).replayed, true)
  await reviewer(route + 'archive', payload(archived.entry), 'POST', 409)
  const history = await detail()
  assert.equal(history.events.filter((e) => e.action === 'work.archive').length, 1)
  assert.equal(history.versions.length, 3)
  assert.equal(
    (await reviewer('/api/admin/works')).rows.some((row) => row.id === one.id),
    false,
  )
  assert.equal((await reviewer('/api/admin/works?state=archived')).rows[0].id, one.id)
})
