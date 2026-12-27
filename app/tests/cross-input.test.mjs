import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate } from '../ops/migrate.mjs'
import { inspectLocal } from '../ops/readiness.mjs'
import { openDatabase } from '../server/database.mjs'

function setup(t) {
  const tmp = mkdtempSync(join(tmpdir(), 'sixuan-12-input-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }))
  const source = join(tmp, 'reference'),
    root = join(tmp, 'trial')
  mkdirSync(source)
  return { source, root }
}
test('A02 无种子预检、已变更输入与路径重叠均不写入', async (t) => {
  const { source, root } = setup(t)
  const preview = await migrate({ source, root })
  assert.equal(preview.mode, 'minimal')
  assert.equal(preview.applied, false)
  assert.equal(existsSync(root), false)
  await assert.rejects(migrate({ source, root: join(source, 'wrong'), apply: true }), /独立/)
  assert.deepEqual(readdirSync(source), [])
  const mismatched = await migrate({ source, root, apply: true, expectedSnapshot: 'not-the-same' })
  assert.equal(mismatched.mode, 'mismatch')
  assert.equal(existsSync(root), false)
})
test('A02 便携布局种子不一致时出差异清单，禁止写入目标库和补造记录', async (t) => {
  const { source, root } = setup(t)
  const dir = join(source, 'app', 'data')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'works.json'), '[]')
  const result = await migrate({ source, root, apply: true })
  assert.equal(result.layout, 'portable')
  assert.equal(result.mode, 'mismatch')
  assert.ok(result.errors.some((e) => e.field === 'count' && e.expected === 54 && e.current === 0))
  assert.ok(result.errors.some((e) => e.field === 'id'))
  assert.equal(result.inserted, 0)
  assert.equal(existsSync(root), false)
})
test('A02 仅增量可归档到私有账本，三份缺失引用不成为真实资产，不放行全量', async (t) => {
  const { source, root } = setup(t)
  const result = await migrate({ source, root, apply: true })
  assert.equal(result.historicalReferences, 3)
  assert.equal(result.missing, 3)
  assert.equal(result.media, 0)
  const ready = inspectLocal(root)
  assert.equal(ready.crossBaselineVerified, false)
  assert.equal(ready.productionAllowed, false)
  assert.equal(ready.open, 0)
  assert.equal(ready.replacements, 0)
  const db = openDatabase(root)
  try {
    const row = db.prepare('SELECT * FROM works').get()
    assert.equal(row.position, 55)
    assert.equal(row.live_id, null)
    assert.equal(db.prepare('SELECT count(*) n FROM assets').get().n, 0)
  } finally {
    db.close()
  }
})
