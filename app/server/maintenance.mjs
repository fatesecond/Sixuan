import { atomic, now, uid, audit, enqueue } from './database.mjs'
import { takeDown } from './workflow.mjs'
import { invalidate } from './catalog.mjs'
import { writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

// Delivery targets remain on the isolated machine. Jobs never modify publication pointers.
export function maintain(db, config, at = now()) {
  const ctx = { db, requestId: uid() }
  const folder = join(config.root, 'notices')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  atomic(db, () => {
    const expired = db
      .prepare('SELECT w.* FROM works w JOIN published p ON w.id=p.id WHERE p.cover_until<=?')
      .all(at)
    for (const w of expired) {
      takeDown(db, w, at)
      audit(ctx, 'work.expire', w.id, { state: w.state }, { state: 'offline' }, '封面授权到期')
    }
    for (const row of db
      .prepare('SELECT id,backdrop_id FROM published WHERE backdrop_until<=? AND backdrop_id IS NOT NULL')
      .all(at)) {
      db.prepare('UPDATE published SET backdrop_id=NULL,backdrop_until=NULL WHERE id=?').run(row.id)
      invalidate(db)
      audit(
        ctx,
        'media.expire',
        row.id,
        { backdrop: row.backdrop_id },
        { backdrop: null },
        '横幅到期，回退已审封面',
      )
    }
    for (const days of [30, 7]) {
      const threshold = new Date(Date.parse(at) + days * 86400000).toISOString()
      for (const row of db
        .prepare('SELECT id,until,revision FROM assets WHERE ready=1 AND until>? AND until<=?')
        .all(at, threshold)) {
        enqueue(db, 'expiry:' + row.id + ':' + row.revision + ':' + days, 'expiry', {
          assetId: row.id,
          days,
          until: row.until,
        })
      }
    }
    db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.parse(at))
  })
  // Filesystem delivery is idempotent and outside the database transaction.
  for (const job of db
    .prepare('SELECT * FROM jobs WHERE completed IS NULL AND attempts<6 ORDER BY at LIMIT 100')
    .all()) {
    try {
      const payload = JSON.parse(job.payload)
      if (job.kind === 'refresh') {
        const current = db.prepare('SELECT generation FROM works WHERE id=?').get(payload.id)
        if (current?.generation === payload.generation) invalidate(db)
      } else {
        const target = join(folder, createHash('sha256').update(job.id).digest('hex') + '.json')
        if (!existsSync(target))
          writeFileSync(target, JSON.stringify({ kind: job.kind, at: job.at, ...payload }), {
            flag: 'wx',
            mode: 0o600,
          })
      }
      db.prepare('UPDATE jobs SET completed=?,last_error=NULL WHERE id=?').run(at, job.id)
    } catch {
      db.prepare("UPDATE jobs SET attempts=attempts+1,last_error='本地通知投递失败' WHERE id=?").run(job.id)
      console.error('本地任务异常，请检查 notices 目录与磁盘空间')
    }
  }
}
