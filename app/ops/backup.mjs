import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import {
  discardStage,
  ensure,
  inside,
  inspect,
  lineage,
  loadSecret,
  mediaPaths,
  readKey,
  regular,
  restrictions,
  sealDocument,
  transfer,
} from './recovery-lib.mjs'

export function initKey(path) {
  mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 })
  writeFileSync(path, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 })
}

/** A full point includes only SQLite and referenced media. The local inbox,
 * application key, and local backup key are deliberately not bundled. */
export async function createBackup({ root, out, keyFile, guardOnly = false }) {
  const start = Date.now()
  ensure(root && out && keyFile, '请指定 --root、--out、--key-file')
  const source = realpathSync.native(root)
  const dbFile = join(source, 'site.sqlite')
  regular(dbFile)
  const key = readKey(keyFile)
  const secret = loadSecret(join(source, 'local-secret'), key)
  ensure(!inside(source, resolve(out)), '恢复点须独立于应用目录')
  mkdirSync(out, { recursive: true, mode: 0o700 })
  const parent = realpathSync.native(out)
  ensure(
    !inside(source, parent) &&
      !inside(parent, source) &&
      !inside(source, resolve(keyFile)) &&
      !inside(parent, resolve(keyFile)),
    '源库、密钥和备份目录须分别存放',
  )
  const stage = mkdtempSync(join(parent, '.sixuan-stage-'))
  const id = randomUUID()
  const directory = join(parent, (guardOnly ? 'guard-' : 'point-') + start + '-' + id)
  let scratch,
    sourceDB,
    snapshot,
    moved = false
  try {
    sourceDB = new DatabaseSync(dbFile, { readOnly: true, timeout: 3000 })
    sourceDB.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON;')
    const recordedAt = Date.now()
    const files = []
    let summary
    if (guardOnly) {
      sourceDB.exec('BEGIN')
      const data = restrictions(sourceDB, secret, recordedAt)
      sourceDB.exec('COMMIT')
      sealDocument(join(stage, 'guard.enc'), key, data)
    } else {
      scratch = mkdtempSync(join(tmpdir(), '.sixuan-stage-'))
      const database = join(scratch, 'site.sqlite')
      // SQLite's backup API copies a consistent snapshot, including committed WAL pages.
      await backup(sourceDB, database)
      sourceDB.close()
      sourceDB = null
      snapshot = new DatabaseSync(database, { readOnly: true })
      snapshot.exec('PRAGMA trusted_schema=OFF')
      summary = inspect(snapshot)
      const media = mediaPaths(snapshot)
      const data = restrictions(snapshot, secret, recordedAt)
      snapshot.close()
      snapshot = null
      files.push(await transfer(key, id, 0, stage, 'site.sqlite', database))
      for (const [file, originalHash] of media) {
        const entry = await transfer(key, id, files.length, stage, file, join(source, file))
        ensure(!originalHash || entry.hash === originalHash, '原始媒体摘要与数据库不符，备份中止')
        files.push(entry)
      }
      sealDocument(join(stage, 'guard.enc'), key, data)
      sealDocument(join(stage, 'manifest.enc'), key, {
        format: 1,
        id,
        recordedAt,
        lineage: lineage(secret),
        watermark: data.watermark,
        summary,
        files,
      })
    }
    renameSync(stage, directory)
    moved = true
    return {
      directory,
      guardOnly,
      recordedAt: new Date(recordedAt).toISOString(),
      counts: summary?.counts,
      mediaFiles: Math.max(0, files.length - 1),
      elapsedMs: Date.now() - start,
    }
  } finally {
    sourceDB?.close()
    snapshot?.close()
    if (scratch) discardStage(scratch, tmpdir())
    if (!moved) discardStage(stage, parent)
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        'init-key': { type: 'string' },
        'key-file': { type: 'string' },
        root: { type: 'string' },
        out: { type: 'string' },
        'guard-only': { type: 'boolean' },
      },
    })
    if (values['init-key']) {
      initKey(values['init-key'])
      console.info('已创建独立的本地备份密钥。请单独保管，不要与恢复点同存。')
    } else {
      console.info(
        JSON.stringify(
          await createBackup({
            root: values.root,
            out: values.out,
            keyFile: values['key-file'],
            guardOnly: values['guard-only'],
          }),
        ),
      )
    }
  } catch (error) {
    console.error('备份失败', error.code || error.message)
    process.exitCode = 1
  }
}
