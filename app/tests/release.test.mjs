import { test } from 'node:test'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { strict as assert } from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { prepareLab, release } from '../ops/release.mjs'
const a = '192.0.2.41',
  b = '192.0.2.42'
function fixture(t) {
  const parent = resolve(import.meta.dirname, '..')
  const area = mkdtempSync(join(parent, '.local-test-'))
  const base = join(area, 'lab')
  t.after(() => {
    assert.equal(dirname(area), parent)
    rmSync(area, { recursive: true, force: true, maxRetries: 3 })
  })
  prepareLab(base)
  return base
}
test('本机发行演练：两份隔离目录、同制品、重发、标记不丢失、拒绝双写', async (t) => {
  const base = fixture(t)
  const one = await release(base, a, 'execute')
  assert.equal(one.status, 'verified-local')
  const file = join(base, 'lab-1', 'data', 'site.sqlite')
  const db = new DatabaseSync(file)
  db.prepare("INSERT INTO identity_settings VALUES('after-install','retained')").run()
  db.close()
  assert.ok((await release(base, a, 'execute')).localBackup)
  const check = new DatabaseSync(file, { readOnly: true })
  assert.equal(
    check.prepare("SELECT value FROM identity_settings WHERE key='after-install'").get().value,
    'retained',
  )
  check.close()
  await assert.rejects(release(base, b, 'execute'), /双写/)
  await release(base, a, 'rollback')
  const route = join(base, 'route.json')
  assert.equal(JSON.parse(readFileSync(route)).target, null)
  const two = await release(base, b, 'execute')
  assert.equal(two.digest, one.digest)
  assert.equal(two.production, false)
})
test('本机发行演练：身份、空配置、错误制品、未知数据阻断', async (t) => {
  const base = fixture(t)
  for (const address of ['1.1.1.1', '192.0.2.41:443', 'http://192.0.2.41', '127.0.0.1', '192.0.2.77'])
    await assert.rejects(release(base, address))
  for (const f of ['lab-1/identity.json', 'task.json', 'artifact/package.json', 'snapshot.json']) {
    const file = join(base, f),
      old = readFileSync(file)
    writeFileSync(file, '{}')
    await assert.rejects(release(base, a, 'execute'))
    writeFileSync(file, old)
  }
  writeFileSync(join(base, 'lab-1', 'other-site'), 'untouched')
  await assert.rejects(release(base, a, 'execute'), /未知/)
  assert.equal(existsSync(join(base, 'lab-1', 'data')), false)
  assert.equal(JSON.parse(readFileSync(join(base, 'route.json'))).target, null)
})
test('本机发行演练：变更前后失败均停止并可复核续跑', async (t) => {
  const base = fixture(t)
  for (const point of ['migration', 'probe', 'after-route']) {
    await assert.rejects(release(base, a, 'execute', point), /模拟/)
    assert.equal(JSON.parse(readFileSync(join(base, 'route.json'))).target, null)
    assert.equal((await release(base, a, 'resume')).status, 'verified-local')
    assert.equal((await release(base, a, 'rollback')).status, 'rolled-back')
  }
})
