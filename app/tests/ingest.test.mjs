import { listenTestServer } from '../ops/loopback.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSite } from '../server/index.mjs'
import { bootstrapAdmins } from './identity-fixture.mjs'
import { act, apiClient, sample, grantCover, syntheticCover, testRights } from './site-fixture.mjs'
import { maintain } from '../server/maintenance.mjs'

test('A10 未核权、过期、非法格式和超大图片均被阻止，过期封面失效并记账', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sixuan-rights-'))
  const { server, db, config } = createSite({ root, port: 0 })
  t.after(async () => {
    await new Promise((r) => {
      server.close(r)
      server.closeAllConnections()
    })
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  })
  await listenTestServer(server)
  const base = config.origin
  const [a, b] = await bootstrapAdmins(base, config, db)
  const editor = apiClient(base, a),
    review = apiClient(base, b)
  const post = '/api/admin/media',
    edit = '/api/admin/works'
  const fake = Buffer.alloc(49)
  fake.write('not a png')
  await editor(post, fake, 'POST', 415)
  const raw = await syntheticCover()
  await editor(post, raw, 'POST', 415, { 'Content-Type': 'image/gif' })
  await editor(post, Buffer.alloc(8 * 1024 * 1024 + 1), 'POST', 413)
  const pending = (await editor(post, raw)).media
  const created = (await editor(edit, { key: 'test-undecided', data: sample(pending.id) })).entry
  const attempt = () =>
    editor(
      edit + '/' + created.id + '/submit',
      { key: 'test-submit', reason: '内部测试', revision: created.revision, versionId: created.version.id },
      'POST',
      409,
    )
  await attempt()
  const expired = (
    await editor(post + '/' + pending.id + '/rights', {
      revision: 1,
      rights: { ...testRights, expiresAt: '1999-01-01' },
    })
  ).media
  assert.equal(expired.ready, false)
  await attempt()
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const valid = await grantCover(editor, raw, { ...testRights, expiresAt: tomorrow })
  const draft = (await editor(edit, { key: 'test-effective', data: sample(valid.id) })).entry
  const published = await act(
    review,
    await act(review, await act(editor, draft, 'submit'), 'approve'),
    'publish',
  )
  const work = await (await fetch(base + '/api/works/' + published.id)).json()
  assert.ok(work.work.cover)
  maintain(db, config, new Date(Date.now() + 3 * 86400000).toISOString())
  assert.equal((await fetch(base + work.work.cover)).status, 404)
  assert.equal((await fetch(base + '/api/works/' + published.id)).status, 404)
  assert.equal((await (await fetch(base + '/api/works')).json()).total, 0)
  assert.ok(db.prepare("SELECT 1 FROM audit WHERE action='work.expire'").get())
  assert.equal((await fetch(base + '/site.sqlite')).status, 404)
  assert.equal((await fetch(base + '/uploads/old.png')).status, 404)
  assert.equal((await fetch(base + '/api/admin/media')).status, 401)
  assert.ok(readdirSync(config.mediaDir).includes('objects'))
})
