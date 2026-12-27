import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs, isDeepStrictEqual } from 'node:util'
import { atomic, audit, now } from '../server/database.mjs'
import { takeDown } from '../server/workflow.mjs'
import { checksum } from '../server/media.mjs'
import { installIdentity } from '../server/identity-store.mjs'
import {
  discardStage,
  ensure,
  inside,
  inspect,
  lineage,
  loadSecret,
  mediaPaths,
  readDocument,
  readKey,
  restrictions,
  transfer,
} from './recovery-lib.mjs'

function restrictAccounts(db, previous, latest) {
  const accounts = new Map(latest?.identities.map((row) => [row.id, row]))
  const removed = { disabled: 0, deleted: 0, revoked: 0, unsaved: 0 }
  db.exec(`DELETE FROM sessions;
    DELETE FROM identity_tokens;
    UPDATE access_requests SET state='cancelled' WHERE state IN ('pending','enrolling');
    DELETE FROM command_keys;`)
  for (const user of previous.identities) {
    const current = accounts.get(user.id)
    if (user.status === 'deleted' || current?.status === 'deleted' || (latest && !current)) {
      db.prepare(
        "UPDATE users SET status='deleted',role='user',email=?,name='',password_hash=NULL,mfa=NULL,terms_version=NULL,privacy_version=NULL,verified_at=NULL,accepted_at=NULL,revision=revision+1 WHERE id=?",
      ).run('deleted:' + user.id, user.id)
      db.prepare('DELETE FROM user_caps WHERE user_id=?').run(user.id)
      db.prepare('DELETE FROM favorites WHERE user_id=?').run(user.id)
      removed.deleted++
      continue
    }
    // Never grant privileges from the newer manifest. It can only remove them.
    const demoted = current?.role === 'user' && user.role === 'admin'
    const allowed = user.caps.filter((cap) => current?.role === 'admin' && current.caps.includes(cap))
    for (const cap of user.caps)
      if (!allowed.includes(cap)) {
        db.prepare('DELETE FROM user_caps WHERE user_id=? AND cap=?').run(user.id, cap)
        removed.revoked++
      }
    if (demoted)
      db.prepare("UPDATE users SET role='user',mfa=NULL,revision=revision+1 WHERE id=?").run(user.id)
    if (Number.isSafeInteger(current?.counter)) {
      db.prepare('UPDATE users SET last_counter=MAX(last_counter,?) WHERE id=?').run(
        current.counter,
        user.id,
      )
    }
    if (current && user.credential !== current.credential) {
      db.prepare('UPDATE users SET password_hash=NULL WHERE id=?').run(user.id)
    }
    // Do not revive old credentials after a password reset or factor replacement.
    if (
      current?.status !== 'active' ||
      user.status !== 'active' ||
      user.credential !== current.credential ||
      user.role !== current.role ||
      (user.role === 'admin' && !allowed.length)
    ) {
      db.prepare("UPDATE users SET status='disabled',revision=revision+1 WHERE id=?").run(user.id)
      removed.disabled++
    }
  }
  if (latest) {
    const retained = new Set(latest.favorites)
    for (const { user_id, work_id } of db.prepare('SELECT user_id,work_id FROM favorites').all()) {
      if (!retained.has(checksum(JSON.stringify([user_id, work_id])))) {
        db.prepare('DELETE FROM favorites WHERE user_id=? AND work_id=?').run(user_id, work_id)
        removed.unsaved++
      }
    }
  }
  return removed
}

function reconcile(db, secret, manifest, latest) {
  installIdentity(db)
  const before = restrictions(db, secret, Date.now())
  const restored = new Map(before.published)
  const allowed = new Map(latest?.published)
  const at = now()
  const totals = restrictAccounts(db, before, latest)
  totals.hidden = 0
  db.prepare("UPDATE jobs SET completed=?,last_error='restore: not replayed' WHERE completed IS NULL").run(
    at,
  )
  for (const work of db.prepare("SELECT * FROM works WHERE state='online'").all()) {
    if (allowed.has(work.id) && allowed.get(work.id) === restored.get(work.id)) continue
    takeDown(db, work, at)
    audit({ db }, 'recovery.offline', work.id, 'online', 'offline', '当前展示许可或版本无法核实')
    totals.hidden++
  }
  db.exec(`DELETE FROM published WHERE NOT EXISTS (
      SELECT 1 FROM works w WHERE w.id=published.id AND w.state='online' AND w.live_id=published.version_id
    );`)
  // A pending action from the old point must not be able to republish withdrawn content.
  db.prepare(
    "UPDATE versions SET status='returned',note='恢复后请重新核验',updated=? WHERE status IN ('submitted','approved')",
  ).run(at)
  audit(
    { db },
    'recovery.complete',
    manifest.id,
    manifest.summary.counts,
    totals,
    latest ? '已复核独立保护清单' : '无可用保护清单，禁止旧账号登录和内容展示',
  )
  return totals
}

/** Decrypt into a new, isolated directory. Never write through an existing
 * application directory and never switch the live server automatically. */
export async function restoreBackup({ from, to, keyFile, secretFile, latest }) {
  const start = Date.now()
  ensure(from && to && keyFile && secretFile, '请指定 --from、--to、--key-file、--secret-file')
  const source = realpathSync.native(from)
  const target = resolve(to)
  ensure(!existsSync(target) && !inside(source, target), '目标必须为独立且不存在的新目录')
  const key = readKey(keyFile)
  const secret = loadSecret(secretFile, key)
  const manifest = readDocument(join(source, 'manifest.enc'), key)
  ensure(manifest.format === 1 && manifest.lineage === lineage(secret), '应用密钥或恢复点不匹配')
  ensure(manifest.files[0]?.file === 'site.sqlite', '恢复点不含主库')
  let guard = null
  if (latest) {
    const current = readDocument(join(latest, 'guard.enc'), key)
    ensure(
      current.lineage === manifest.lineage &&
        current.recordedAt > manifest.recordedAt &&
        current.watermark >= manifest.watermark &&
        current.recordedAt <= start &&
        start - current.recordedAt <= 15 * 60_000,
      '保护清单不属于该环境、早于恢复点或已超过 15 分钟',
    )
    guard = current
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  const parent = realpathSync.native(dirname(target))
  ensure(!inside(source, parent) && !inside(resolve(latest || source), parent), '不能在恢复点内还原')
  for (let path = parent; path !== dirname(path); path = dirname(path)) {
    ensure(!existsSync(join(path, 'site.sqlite')), '不能在工作中的应用目录内还原')
  }
  const stage = mkdtempSync(join(parent, '.sixuan-stage-'))
  let db,
    moved = false
  try {
    const file = join(stage, 'site.sqlite')
    await transfer(key, manifest.id, 0, source, 'site.sqlite', file, manifest.files[0])
    db = new DatabaseSync(file)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;')
    ensure(isDeepStrictEqual(inspect(db), manifest.summary), '恢复点记录数或审计摘要不符')
    const required = mediaPaths(db)
    ensure(required.size + 1 === manifest.files.length, '媒体清单数量与数据库不符')
    for (let i = 1; i < manifest.files.length; i++) {
      const entry = manifest.files[i]
      const original = required.get(entry.file)
      ensure(required.delete(entry.file) && (!original || original === entry.hash), '媒体路径或摘要不符')
      await transfer(key, manifest.id, i, source, entry.file, join(stage, entry.file), entry)
    }
    ensure(!required.size, '恢复点缺少媒体文件')
    if (guard) ensure(Date.now() - guard.recordedAt <= 15 * 60_000, '请在止写后重新生成最新保护清单')
    const changes = atomic(db, () => reconcile(db, secret, manifest, guard))
    const after = inspect(db)
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    db.close()
    db = null
    writeFileSync(join(stage, 'local-secret'), secret, { mode: 0o600, flag: 'wx' })
    mkdirSync(join(stage, 'private-media'), { recursive: true, mode: 0o700 })
    ensure(!existsSync(target), '还原目标已被占用')
    renameSync(stage, target)
    moved = true
    return {
      directory: target,
      guarded: !!guard,
      changes,
      before: manifest.summary.counts,
      after: after.counts,
      mediaFiles: manifest.files.length - 1,
      elapsedMs: Date.now() - start,
    }
  } finally {
    db?.close()
    if (!moved) discardStage(stage, parent)
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        from: { type: 'string' },
        to: { type: 'string' },
        latest: { type: 'string' },
        'key-file': { type: 'string' },
        'secret-file': { type: 'string' },
      },
    })
    console.info(
      JSON.stringify(
        await restoreBackup({
          from: values.from,
          to: values.to,
          latest: values.latest,
          keyFile: values['key-file'],
          secretFile: values['secret-file'],
        }),
      ),
    )
  } catch (error) {
    console.error('隔离恢复失败', error.code || error.message)
    process.exitCode = 1
  }
}
