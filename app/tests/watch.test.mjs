import { listenTestServer } from '../ops/loopback.mjs'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { initKey } from '../ops/backup.mjs'
import { diskUsage, watchOnce } from '../ops/watch.mjs'
import { configuration } from '../server/config.mjs'
import { openDatabase } from '../server/database.mjs'

test('本机检查限定回环接口，三次失败告警，记录积压与临期授权，15 分钟生成新恢复点', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sixuan-watch-'))
  const config = configuration({ root: join(root, 'local') })
  const db = openDatabase(config.root)
  const keyFile = join(root, 'keys', 'backup.key')
  const out = join(root, 'backups')
  initKey(keyFile)
  let ok = false
  let calls = 0
  const server = createServer((request, response) => {
    assert.equal(request.url, '/healthz')
    assert.equal(request.headers.cookie, undefined)
    calls++
    if (!ok) {
      response.writeHead(302, { Location: '/forbidden' })
      return response.end()
    }
    response.end(JSON.stringify({ ok }))
  })
  t.after(async () => {
    if (server.listening) await new Promise((done) => server.close(done))
    db.close()
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))
    rmSync(root, { recursive: true, force: true })
  })
  await listenTestServer(server)
  const options = { root: config.root, out, keyFile, origin: 'http://127.0.0.1:' + server.address().port }
  await assert.rejects(watchOnce({ ...options, origin: 'https://example.invalid' }), /只可检查/)
  await assert.rejects(watchOnce({ ...options, origin: options.origin + '/admin' }), /只可检查/)
  let stamp = Date.now()
  t.mock.method(Date, 'now', () => stamp)
  const iso = (delta) => new Date(stamp + delta).toISOString()
  const before = await watchOnce(options)
  assert.equal(before.failures, 1)
  assert.ok(before.backupMs !== null)
  assert.ok(!before.alerts.some((row) => row.code === 'health.unavailable'))
  assert.ok(diskUsage(root) >= 0 && diskUsage(root) <= 100)
  db.prepare(
    "INSERT INTO jobs(id,kind,payload,at,attempts) VALUES('private-id','notice','private-content',?,6)",
  ).run(iso(-301000))
  const add =
    db.prepare(`INSERT INTO assets(id,object_key,hash,name,width,height,rights,ready,until,created)
    VALUES(?,?,'','private-content',1,1,'{}',1,?,?)`)
  add.run('a', 'a', iso(24 * 3600000), iso(0))
  add.run('b', 'b', iso(15 * 24 * 3600000), iso(0))
  stamp += 60000
  const second = await watchOnce(options)
  assert.equal(second.failures, 2)
  assert.equal(second.backupMs, null)
  stamp += 60000
  const third = await watchOnce(options)
  for (const code of ['health.unavailable', 'jobs.overdue', 'jobs.exhausted', 'rights.7d', 'rights.30d']) {
    assert.ok(
      third.alerts.some((entry) => entry.code === code),
      code,
    )
  }
  assert.equal(calls, 3)
  const notices = join(config.root, 'notices')
  for (const name of readdirSync(notices)) {
    const contents = readFileSync(join(notices, name), 'utf8')
    assert.ok(!contents.includes('private-content') && !contents.includes('private-id'))
    assert.ok(!contents.includes(config.secret) && !contents.includes(root))
  }
  assert.equal(readdirSync(out).length, 1)
  stamp = before.lastBackup + 15 * 60000
  ok = true
  const failed = await watchOnce(options)
  assert.equal(failed.failures, 0)
  assert.ok(failed.alerts.some((entry) => entry.code === 'backup.failed'))
  assert.equal(readdirSync(out).length, 1)
  db.exec('DELETE FROM assets; DELETE FROM jobs')
  stamp += 60000
  const recovered = await watchOnce(options)
  assert.equal(recovered.healthy, true)
  assert.ok(!recovered.alerts.some((row) => row.level === 'critical'))
  assert.equal(readdirSync(out).length, 2)
})
