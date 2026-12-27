import { listenTestServer } from '../ops/loopback.mjs'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createBackup, initKey } from '../ops/backup.mjs'
import { restoreBackup } from '../ops/restore.mjs'
import { createSite } from '../server/index.mjs'
import { act, seedPublic } from './site-fixture.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sixuan-recovery-test-'))
  const root = join(dir, 'live')
  const out = join(dir, 'points')
  const keyFile = join(dir, 'keys', 'recovery.key')
  const secretFile = join(root, 'local-secret')
  initKey(keyFile)
  const site = createSite({ root, port: 0 })
  t.after(async () => {
    if (site.server.listening) await new Promise((done) => site.server.close(done))
    else site.db.close()
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()))
    rmSync(dir, { recursive: true, force: true })
  })
  const snapshot = (guardOnly) => createBackup({ root, out, keyFile, guardOnly })
  const restore = (from, name, options = {}) =>
    restoreBackup({
      from,
      to: join(dir, name),
      keyFile,
      secretFile,
      ...options,
    })
  return { dir, site, keyFile, snapshot, restore }
}

test('保留 WAL 提交、媒体与审计，按较新清单重放下线、授权撤回、降权、停用、注销和取消收藏', async (t) => {
  const {
    dir,
    site: { server, db, config },
    snapshot,
    restore,
  } = fixture(t)
  await listenTestServer(server)
  const { admins, works, reviewer } = await seedPublic(config.origin, config, db)
  const add = db.prepare(
    "INSERT INTO users(id,email,name,role,status,created_at) VALUES(?,?,?,'user','active',?)",
  )
  for (const id of ['removed', 'suspended', 'kept']) {
    add.run(id, id + '@example.test', '测试读者', Date.now())
    db.prepare("INSERT INTO favorites VALUES(?,?,'test')").run(id, works[2].id)
  }
  db.prepare(
    "INSERT INTO identity_tokens(digest,user_id,purpose,expires_at) VALUES('fake','kept','reset',?)",
  ).run(Date.now() + 3600000)
  assert.ok(existsSync(join(config.root, 'site.sqlite-wal')))
  const point = await snapshot()
  assert.equal(point.counts.users, 5)
  assert.equal(point.counts.published, 3)
  assert.equal(point.mediaFiles, 15)
  assert.ok(readdirSync(point.directory).every((file) => file.endsWith('.enc')))
  assert.ok(!readFileSync(join(point.directory, '0.enc')).includes('SQLite format'))
  await act(reviewer, works[0], 'offline')
  db.prepare('UPDATE assets SET ready=0 WHERE id=(SELECT cover_id FROM published WHERE id=?)').run(
    works[1].id,
  )
  db.prepare("UPDATE users SET status='disabled' WHERE id='suspended'").run()
  db.prepare("UPDATE users SET status='deleted' WHERE id='removed'").run()
  db.prepare("UPDATE users SET role='user',mfa=NULL WHERE id=?").run(admins[0].id)
  db.prepare("DELETE FROM user_caps WHERE user_id=? OR cap='audit'").run(admins[0].id)
  db.prepare("DELETE FROM favorites WHERE user_id='kept'").run()
  add.run('new', 'after@example.test', '新增测试读者', Date.now())
  const fresh = await snapshot(true)
  assert.deepEqual(readdirSync(fresh.directory), ['guard.enc'])
  const restored = await restore(point.directory, 'sandbox', { latest: fresh.directory })
  t.diagnostic(
    '合成库恢复演练 ' +
      JSON.stringify({
        backupMs: point.elapsedMs,
        restoreMs: restored.elapsedMs,
        mediaFiles: restored.mediaFiles,
        before: restored.before,
        after: restored.after,
        changes: restored.changes,
      }),
  )
  assert.equal(restored.after.published, 1)
  assert.equal(restored.after.favorites, 1)
  assert.equal(restored.after.versions, 3)
  assert.ok(restored.after.audit > point.counts.audit)
  assert.equal(restored.changes.hidden, 2)
  assert.equal(restored.changes.deleted, 1)
  assert.equal(existsSync(join(restored.directory, 'outbox')), false)
  const copy = new DatabaseSync(join(restored.directory, 'site.sqlite'), { readOnly: true })
  try {
    assert.equal(copy.prepare('SELECT id FROM published').get().id, works[2].id)
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0)
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM identity_tokens').get().n, 0)
    assert.equal(copy.prepare("SELECT status FROM users WHERE id='suspended'").get().status, 'disabled')
    assert.equal(copy.prepare("SELECT name FROM users WHERE id='removed'").get().name, '')
    assert.equal(copy.prepare('SELECT role FROM users WHERE id=?').get(admins[0].id).role, 'user')
    assert.equal(copy.prepare("SELECT 1 FROM user_caps WHERE cap='audit'").get(), undefined)
    assert.equal(copy.prepare("SELECT 1 FROM users WHERE id='new'").get(), undefined)
  } finally {
    copy.close()
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id='new'").get().n, 1)
  await assert.rejects(restore(point.directory, 'live'), /不存在/)
  const closed = await restore(point.directory, 'closed')
  assert.equal(closed.after.published, 0)
  assert.equal(closed.changes.disabled, 5)
  await assert.rejects(restore(point.directory, 'stale', { latest: point.directory }), /保护清单/)
  assert.ok(!existsSync(join(dir, 'stale')))
  const corrupted = join(point.directory, '1.enc')
  const content = readFileSync(corrupted)
  content[0] ^= 1
  writeFileSync(corrupted, content)
  await assert.rejects(restore(point.directory, 'tampered'))
  assert.ok(!existsSync(join(dir, 'tampered')))
  assert.ok(!readdirSync(dir).some((name) => name.startsWith('.sixuan-stage-')))
})

test('独立密钥不可覆盖；错密钥、被改动的清单和未完成的恢复点均不能还原', async (t) => {
  const { dir, keyFile, snapshot, restore } = fixture(t)
  assert.throws(() => initKey(keyFile), { code: 'EEXIST' })
  const alternate = join(dir, 'other.key')
  initKey(alternate)
  const { directory } = await snapshot()
  await assert.rejects(restore(directory, 'wrong-key', { keyFile: alternate }))
  await assert.rejects(restore(directory, 'wrong-environment', { secretFile: alternate }), /不匹配/)
  const file = join(directory, 'manifest.enc')
  const encrypted = readFileSync(file)
  encrypted[14] ^= 1
  writeFileSync(file, encrypted)
  await assert.rejects(restore(directory, 'broken'))
  for (const name of ['wrong-key', 'wrong-environment', 'broken']) assert.ok(!existsSync(join(dir, name)))
})
