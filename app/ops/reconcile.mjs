import { DatabaseSync } from 'node:sqlite'
import { resolve, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { checksum } from '../server/media.mjs'
import { delta, lock, encoded, hashObject, categories, totals } from './cross-source.mjs'

// Independently verify the migration ledger and the effective contents of every draft.
// Only the target is opened. No evidence is read from any legacy private store.
export function inspectTrial(root) {
  const db = new DatabaseSync(join(root, 'site.sqlite'), { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; BEGIN')
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all().length
    const publicCount = db.prepare('SELECT COUNT(*) n FROM published').get().n
    const indexed = db.prepare("SELECT * FROM migration WHERE kind='work'").all()
    const assets = db
      .prepare(
        "SELECT m.source,m.target,m.hash,a.object_key,a.ready,a.hash actual FROM migration m JOIN assets a ON a.id=m.target WHERE m.kind='asset'",
      )
      .all()
    const current = db
      .prepare(
        'SELECT w.id,w.legacy_id,w.legacy_time,w.position,w.state,w.live_id,v.status,v.data,v.render_key FROM works w JOIN versions v ON v.id=w.head_id ORDER BY w.position',
      )
      .all()
      .map((w) => ({ ...w, data: JSON.parse(w.data) }))
    const idMap = new Map(current.map((w) => [w.id, w]))
    const ledger = new Map(indexed.map((m) => [m.target, JSON.parse(m.report)]))
    const images = new Map(assets.map((a) => [a.source.slice(6), a]))
    const problems = [],
      records = []
    const expect = (test, id, field) => {
      if (!test) problems.push({ id, field })
    }
    let found = 0
    for (const ref of lock.images) {
      const asset = images.get(ref.path)
      if (!asset) {
        problems.push({ id: ref.path, field: 'unregistered' })
        continue
      }
      let ok = false
      try {
        const raw = readFileSync(join(root, 'private-media', 'objects', asset.object_key, 'original.bin'))
        ok =
          raw.length === ref.bytes &&
          ref.sha256 === checksum(raw) &&
          asset.hash === ref.sha256 &&
          asset.actual === ref.sha256
      } catch {}
      if (ok) found++
      else problems.push({ id: ref.path, field: 'content' })
    }
    for (const ref of [
      ...lock.records,
      { id: delta.legacy.id, position: 55, sha256: hashObject(delta.legacy) },
    ]) {
      const work = idMap.get(ref.id),
        record = ledger.get(ref.id)
      if (!work || !record) {
        problems.push({ id: ref.id, field: 'missing' })
        continue
      }
      const { legacy: v } = record,
        d = work.data,
        extra = work.id === delta.legacy.id
      expect(hashObject(v) === ref.sha256, work.id, 'source')
      expect(
        work.legacy_id === v.id && work.position === ref.position && record.position === ref.position,
        work.id,
        'position',
      )
      expect(work.legacy_time === v.addedAt, work.id, 'addedAt')
      expect(
        work.status === 'draft' &&
          work.state === 'unpublished' &&
          work.live_id === null &&
          work.render_key === null,
        work.id,
        'visibility',
      )
      for (const field of [
        'title',
        'originalTitle',
        'category',
        'creator',
        'year',
        'score',
        'review',
        'tags',
        'featured',
      ]) {
        expect(encoded(d[field]) === encoded(v[field]), work.id, field)
      }
      expect(d.editorialConfirmed === false, work.id, 'content-unverified')
      expect(
        d.website === (v.website || '') && d.sourceUrl === (v.infoSource?.sourceUrl || ''),
        work.id,
        'sources',
      )
      if (extra) {
        expect(
          !d.coverId &&
            !d.backdropId &&
            v.backdrop === '' &&
            !/\/uploads\/|steamstatic/.test(JSON.stringify(d)),
          work.id,
          'no-image-fallback',
        )
        expect(encoded(record.historical) === encoded(delta.historical), work.id, 'history')
        expect(d.coverArt?.x === 0.5 && d.coverArt?.y === 0.5 && d.coverArt?.zoom === 1, work.id, 'crop')
      } else {
        expect(d.coverId === images.get(v.cover)?.target, work.id, 'cover')
        expect(d.backdropId === (v.backdrop ? images.get(v.backdrop)?.target : ''), work.id, 'backdrop')
      }
      const tags = db
        .prepare(
          'SELECT label FROM version_tags WHERE version_id=(SELECT head_id FROM works WHERE id=?) ORDER BY rowid',
        )
        .all(work.id)
        .map((r) => r.label)
      expect(encoded(tags) === encoded(v.tags), work.id, 'tag-order')
      records.push({
        id: work.id,
        position: work.position,
        addedAt: work.legacy_time,
        featured: d.featured,
        backdrop: !!d.backdropId,
      })
    }
    const distribution = totals(current.map((w) => w.data))
    const positions = new Set(current.map((w) => w.position)).size
    const featureCount = current.filter((w) => w.data.featured).length
    const heroes = current.filter((w) => w.data.backdropId).length
    const pending = ledger.get(delta.legacy.id)?.historical?.length || 0
    const issues = db.prepare('SELECT count(*) n FROM migration_issues').get().n
    const granted = assets.filter((a) => a.ready).length
    const replacements = current.filter(
      (w) => w.data.coverId && w.data.coverId !== images.get(ledger.get(w.id)?.legacy?.cover)?.target,
    ).length
    const complete =
      integrity === 'ok' &&
      !foreignKeys &&
      !issues &&
      !granted &&
      !problems.length &&
      !publicCount &&
      current.length === 55 &&
      ledger.size === 55 &&
      idMap.size === 55 &&
      positions === 55 &&
      featureCount === 5 &&
      heroes === 4 &&
      found === 58 &&
      assets.length === 58 &&
      pending === 3 &&
      !replacements &&
      encoded(distribution) === encoded(categories)
    return {
      check: 'A02 initial trial',
      complete,
      integrity,
      foreignKeys,
      issues,
      works: current.length,
      distinctIds: idMap.size,
      positions,
      categories: distribution,
      featured: featureCount,
      backdrops: heroes,
      publicCount,
      granted,
      foundStatic: found,
      staticMissing: 58 - found,
      historicalPending: pending,
      replacements,
      problems,
      records: records.sort((a, b) => a.position - b.position),
    }
  } finally {
    db.close()
  }
}
if (import.meta.main ?? resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { root: { type: 'string' } } })
  const r = inspectTrial(resolve(values.root || process.env.SIXUAN_ROOT || '.local'))
  console.log(JSON.stringify(r, null, 2))
  if (!r.complete) process.exitCode = 2
}
