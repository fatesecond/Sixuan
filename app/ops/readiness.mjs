import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { now } from '../server/database.mjs'
import { delta, lock, hashObject, encoded } from './cross-source.mjs'

export function inspectLocal(root) {
  const file = join(root, 'site.sqlite')
  if (!existsSync(file)) throw Error('请先初始化本机隔离实例。')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    const count = (sql, ...args) => db.prepare(sql).get(...args).n
    const at = now()
    const registered = count('SELECT COUNT(*) n FROM works')
    const migrated = count("SELECT COUNT(*) n FROM migration WHERE kind='work'")
    const originals = count("SELECT COUNT(*) n FROM migration WHERE kind='asset'")
    const open = count('SELECT COUNT(*) n FROM published WHERE cover_until>?', at)
    const featured = count('SELECT COUNT(*) n FROM published WHERE cover_until>? AND featured=1', at)
    const pending = count("SELECT COUNT(*) n FROM versions WHERE status='draft'")
    const invalid = count('SELECT COUNT(*) n FROM migration_issues')
    const hasUsers = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='users'").get()
    const admins = hasUsers
      ? count("SELECT COUNT(*) n FROM users WHERE status='active' AND role='admin' AND mfa IS NOT NULL")
      : 0
    const rights = count('SELECT COUNT(*) n FROM assets WHERE ready=1 AND until>?', at)
    const ledger = new Map(
      db
        .prepare("SELECT target,hash,report FROM migration WHERE kind='work'")
        .all()
        .map((row) => [row.target, row]),
    )
    const dave = ledger.get(delta.legacy.id)
    const history = dave ? JSON.parse(dave.report).historical : []
    const staticHashes = new Map(
      db
        .prepare("SELECT source,hash FROM migration WHERE kind='asset'")
        .all()
        .map((rec) => [rec.source, rec.hash]),
    )
    const sourceIntact =
      lock.records.every((row) => ledger.get(row.id)?.hash === row.sha256) &&
      dave?.hash === hashObject(delta.legacy) &&
      encoded(history) === encoded(delta.historical) &&
      lock.images.every((row) => staticHashes.get('media:' + row.path) === row.sha256)
    const historicalPending = history.length
    const replacements = count(
      "SELECT count(*) n FROM works w JOIN versions v ON v.id=w.head_id WHERE w.id=? AND length(json_extract(v.data,'$.coverId'))>0",
      delta.legacy.id,
    )
    const blockers = []
    if (migrated !== 55 || originals !== 58 || !sourceIntact)
      blockers.push('跨电脑基线未齐，需核对 54 条种子、1 条文档增量和 58 张静态图')
    if (invalid) blockers.push('存在待处理的迁移差异，请查看私有对账清单')
    if (admins < 2) blockers.push('两位具名管理员尚未激活')
    if (open < 12 || featured < 3) blockers.push('未达到 12 部核准作品与 3 个可用精选的建议基线')
    blockers.push('缺少真实域名、实例登记、发信与授权配置、部署演练和三方签署')
    return {
      environment: 'local-only',
      at,
      registered,
      migrated,
      originals,
      historicalPending,
      replacements,
      crossBaselineVerified: Boolean(sourceIntact && migrated === 55 && originals === 58),
      pending,
      invalid,
      admins,
      rights,
      open,
      featured,
      blockers,
      productionAllowed: false,
    }
  } finally {
    db.close()
  }
}
if (import.meta.main ?? resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = inspectLocal(resolve(process.argv[2] || process.env.SIXUAN_ROOT || '.local'))
  console.log(JSON.stringify(report, null, 2))
}
