import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { configuration } from '../server/config.mjs'
import { openDatabase, check, now, atomic, uid, audit } from '../server/database.mjs'
import { normalizeDraft, createDraft } from '../server/workflow.mjs'
import { checksum, ingest, registerAsset } from '../server/media.mjs'
import {
  readSource,
  guardTarget,
  encoded,
  hashObject,
  delta,
  totals,
  categories,
  lock,
} from './cross-source.mjs'
const defaultTarget = fileURLToPath(new URL('../.local/', import.meta.url))
const nameKey = (s) =>
  String(s ?? '')
    .trim()
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '')
const isDave = (id) => id === delta.legacy.id
const difference = (field, current, incoming) => ({ field, current, incoming })

function expectedDraft(row, byPath) {
  const { v, position } = row
  const fromDoc = isDave(v.id)
  return normalizeDraft({
    ...v,
    coverId: fromDoc ? '' : byPath.get(v.cover) || '',
    backdropId: byPath.get(v.backdrop) || '',
    editorialConfirmed: false,
    featureOrder: 55 - position,
    sourceUrl: v.infoSource?.sourceUrl || '',
    sourceNote: fromDoc
      ? [
          v.infoSource.source,
          v.infoSource.license,
          '封面来源为 Steam，历史存储标记不能证明展示授权。',
        ].join(' · ')
      : '种子样例，评分、简评和图片授权待核验。',
  })
}

function summarize(src, at) {
  const works = src.rows.map((row) => row.v)
  return {
    format: lock.format,
    at,
    mode: src.mode,
    layout: src.layout,
    sourceSeedHash: src.rawSeedHash,
    deltaHash: lock.deltaSHA256,
    snapshot: src.snapshot,
    works: works.length,
    uniqueIds: new Set(works.map((v) => v.id)).size,
    categories: totals(works),
    featured: works.filter((w) => w.featured).length,
    backdrops: works.filter((w) => w.backdrop).length,
    media: src.files.size,
    missingStatic: src.missingStatic.length,
    missingStaticPaths: src.missingStatic,
    historicalReferences: delta.historical.length,
    historicalFiles: 0,
    missing: delta.historical.length + src.missingStatic.length,
    replacements: 0,
    inserted: 0,
    skipped: 0,
    registered: 0,
    invalid: src.errors.length,
    errors: src.errors,
    conflicts: [],
    duplicates: [],
    publicCount: null,
    target: null,
    reconciled: false,
    applied: false,
  }
}

function compare(w, data, row, incoming) {
  const fields = []
  for (const k of Object.keys(incoming))
    if (encoded(data[k]) !== encoded(incoming[k])) fields.push(difference(k, data[k] ?? null, incoming[k]))
  if (w.legacy_time !== null && w.legacy_time !== row.v.addedAt)
    fields.push(difference('addedAt', w.legacy_time, row.v.addedAt))
  if (w.position !== null && w.position !== row.position)
    fields.push(difference('position', w.position, row.position))
  return fields
}
function writeRecords(db, src, stats, byPath, staged) {
  const importRow = db.prepare(
    'INSERT INTO migration (source,hash,target,kind,report,at) VALUES(?,?,?,?,?,?)',
  )
  const prior = db.prepare('SELECT * FROM migration WHERE source=?')
  const getRows = () =>
    db
      .prepare(
        'SELECT w.id,w.position,w.legacy_time,w.revision,w.state,v.data,v.status FROM works w JOIN versions v ON v.id=w.head_id',
      )
      .all()
      .map((w) => ({ ...w, data: JSON.parse(w.data) }))
  const current = getRows()
  const byId = new Map(current.map((w) => [w.id, w]))
  const recordIssue = db.prepare('INSERT OR REPLACE INTO migration_issues(source,reason,at) VALUES(?,?,?)')
  const ctx = { db, requestId: uid() }
  if (src.mode === 'full') db.exec("DELETE FROM migration_issues WHERE source LIKE 'v12:%'")
  else
    db.prepare('DELETE FROM migration_issues WHERE source IN (?,?)').run(
      'v12:duplicate:' + delta.legacy.id,
      'v12:conflict:' + delta.legacy.id,
    )
  for (const [path, asset] of staged) {
    registerAsset(db, asset)
    importRow.run('media:' + path, asset.hash, asset.id, 'asset', null, stats.at)
    stats.registered++
  }
  for (const row of src.rows) {
    const { v, position, source } = row
    const key = 'work:' + v.id
    const matches = current.filter(
      (w) => w.id !== v.id && w.data.year === v.year && nameKey(w.data.title) === nameKey(v.title),
    )
    if (matches.length) {
      const duplicate = { id: v.id, title: v.title, year: v.year, otherIds: matches.map((w) => w.id) }
      stats.duplicates.push(duplicate)
      recordIssue.run('v12:duplicate:' + v.id, JSON.stringify(duplicate), stats.at)
    }
    const draft = expectedDraft(row, byPath)
    const w = byId.get(v.id)
    const previous = prior.get(key)
    if (w) {
      const fields = compare(w, w.data, row, draft)
      if (previous && previous.hash !== hashObject(v))
        fields.push(difference('sourceHash', previous.hash, hashObject(v)))
      if (fields.length) {
        const issue = { id: v.id, revision: w.revision, fields }
        stats.conflicts.push(issue)
        recordIssue.run('v12:conflict:' + v.id, JSON.stringify(issue), stats.at)
      } else stats.skipped++
    } else {
      check(!previous, '发现迁移映射指向缺失的目标记录，停止导入')
      createDraft(db, v.id, draft, null, { position, time: v.addedAt })
      stats.inserted++
      audit(
        ctx,
        'work.import',
        v.id,
        null,
        { source, position, state: 'unpublished' },
        '跨电脑迁入，待核验',
      )
    }
    if (!previous) {
      const historical = isDave(v.id) ? delta.historical : []
      const assets = [v.cover, v.backdrop]
        .filter((path) => byPath.has(path))
        .map((path) => [path, byPath.get(path)])
      // Store the unmodified legacy representation only in the private migration ledger.
      importRow.run(
        key,
        hashObject(v),
        v.id,
        'work',
        JSON.stringify({ legacy: v, position, source, historical, assets }),
        stats.at,
      )
    }
  }
  for (const p of src.missingStatic)
    recordIssue.run('v12:missing:' + p, '静态文件缺失，需独立补图', stats.at)
  const after = getRows()
  const origins = db.prepare("SELECT target,report FROM migration WHERE kind='work'").all()
  const ids = new Map(after.map((w) => [w.id, w]))
  for (const origin of origins) {
    const stored = JSON.parse(origin.report),
      w = ids.get(origin.target)
    if (!w) continue
    for (const slot of ['cover', 'backdrop']) {
      const attached = w.data[slot + 'Id']
      if (attached && !stored.assets.some(([path, id]) => path === stored.legacy[slot] && id === attached))
        stats.replacements++
    }
  }
  stats.target = {
    works: after.length,
    uniqueIds: ids.size,
    categories: totals(after.map((w) => w.data)),
    featured: after.filter((w) => w.data.featured).length,
    backdrops: after.filter((w) => w.data.backdropId).length,
    drafts: after.filter((w) => w.status === 'draft').length,
    unpublished: after.filter((w) => w.state === 'unpublished').length,
    imported: origins.length,
    positions: new Set(after.map((w) => w.position).filter((n) => n != null)).size,
    staticRegistered: db.prepare("SELECT count(*) n FROM migration WHERE kind='asset'").get().n,
    historicalReferences: origins.reduce((n, item) => n + JSON.parse(item.report).historical.length, 0),
  }
  stats.publicCount = db.prepare('SELECT count(*) n FROM published').get().n
  const t = stats.target
  stats.reconciled =
    src.mode === 'full' &&
    stats.media === 58 &&
    stats.missingStatic === 0 &&
    stats.invalid === 0 &&
    !stats.conflicts.length &&
    !stats.duplicates.length &&
    t.works === 55 &&
    t.uniqueIds === 55 &&
    t.positions === 55 &&
    t.imported === 55 &&
    t.featured === 5 &&
    t.backdrops === 4 &&
    t.staticRegistered === 58 &&
    t.historicalReferences === 3 &&
    encoded(t.categories) === encoded(categories) &&
    t.drafts === 55 &&
    t.unpublished === 55 &&
    stats.publicCount === 0
  const snapshot = 'v12:' + stats.snapshot
  if (!prior.get(snapshot))
    importRow.run(
      snapshot,
      stats.snapshot,
      'quarantine',
      'snapshot',
      JSON.stringify({ mode: src.mode, sourceSeedHash: src.rawSeedHash, deltaHash: lock.deltaSHA256 }),
      stats.at,
    )
  stats.applied = true
}

export async function migrate({ source, root, apply = false, expectedSnapshot } = {}) {
  const src = await readSource(source)
  const stats = summarize(src, now())
  if (expectedSnapshot && expectedSnapshot !== stats.snapshot) {
    stats.mode = 'mismatch'
    stats.invalid++
    stats.errors.push({ field: 'snapshot', reason: '输入与预检时不同，已停止写入。' })
  }
  if (!apply || stats.mode === 'mismatch') return stats
  const target = resolve(root || process.env.SIXUAN_ROOT || defaultTarget)
  await guardTarget(src.base, target)
  const config = configuration({ root: target })
  const db = openDatabase(config.root)
  const byPath = new Map(),
    staged = []
  try {
    const prior = db.prepare("SELECT target FROM migration WHERE source=? AND kind='asset'")
    for (const [path, image] of src.files) {
      const record = prior.get('media:' + path)
      if (record) {
        const asset = db.prepare('SELECT * FROM assets WHERE id=?').get(record.target)
        check(
          asset?.hash === image.sha256 &&
            checksum(await readFile(join(config.mediaDir, 'objects', asset.object_key, 'original.bin'))) ===
              image.sha256,
          '目标现有图片校验失败，请保留原状并复核 ' + path,
        )
        byPath.set(path, asset.id)
      } else {
        const asset = await ingest(config, image.data, image.type, basename(path))
        staged.push([path, asset])
        byPath.set(path, asset.id)
      }
    }
    atomic(db, () => writeRecords(db, src, stats, byPath, staged))
    const dir = join(target, 'manifests')
    await mkdir(dir, { recursive: true })
    await writeFile(
      join(dir, 'trial-' + uid() + '.json'),
      JSON.stringify(
        {
          ...stats,
          mediaHashes: [...src.files.values()].map(({ path, bytes, sha256 }) => ({
            path,
            bytes,
            sha256,
            assetId: byPath.get(path),
          })),
          historical: delta.historical,
        },
        null,
        2,
      ),
      { flag: 'wx', mode: 0o600 },
    )
    return stats
  } finally {
    db.close()
  }
}
if (import.meta.main ?? resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { source: { type: 'string' }, root: { type: 'string' }, apply: { type: 'boolean' } },
  })
  try {
    const result = await migrate(values)
    console.log(JSON.stringify(result, null, 2))
    if (result.mode === 'minimal') console.error('仅载入文档增量，54 条基础数据待核对。')
    if (result.invalid || result.conflicts.length || result.duplicates.length || result.missingStatic)
      process.exitCode = 2
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
