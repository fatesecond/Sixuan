// Cross-computer intake reads only the source JSON and the static files named by this release.
// It neither enumerates private folders nor resolves historical remote or upload addresses.
import { readFile, realpath, lstat, stat } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { resolve, dirname, join, basename, extname, relative, isAbsolute, sep } from 'node:path'
import { checksum } from '../server/media.mjs'
import { check } from '../server/database.mjs'

export const lock = JSON.parse(readFileSync(new URL('./seed-lock.json', import.meta.url), 'utf8'))
export const delta = JSON.parse(readFileSync(new URL('./delta.json', import.meta.url), 'utf8'))
export const categories = { 游戏: 11, 电影: 10, 动画: 8, 音乐: 7, 剧集: 7, 小说: 6, 漫画: 6 }
export function canonical(v) {
  if (!v || typeof v !== 'object') return v
  if (Array.isArray(v)) return v.map(canonical)
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, canonical(v[k])]),
  )
}
export const encoded = (value) => JSON.stringify(canonical(value))
export const hashObject = (value) => checksum(encoded(value))
export function totals(items) {
  return Object.fromEntries(
    [...new Set(items.map((x) => x.category))]
      .sort()
      .map((c) => [c, items.filter((x) => x.category === c).length]),
  )
}
function validateDelta() {
  const v = delta.legacy
  check(
    lock.format === 'sixuan-cross-1.2' && hashObject(delta) === lock.deltaSHA256,
    '文档增量与交付清单不符',
  )
  check(
    delta.position === 55 &&
      v.id === 'b4e11ae9-830b-4f45-8900-e5e44866f3b3' &&
      v.featured === true &&
      v.backdrop === '' &&
      delta.historical.length === 3,
    '第 8.1 节元数据不完整',
  )
  for (const a of delta.historical) {
    const key = a.purpose === 'cover' ? v.cover : v.coverArt[a.purpose]
    check(
      a.path === key && basename(key, extname(key)) === a.sha256 && a.status === 'pending' && a.bytes > 0,
      '历史引用与第 8.1 节不符',
    )
  }
}
function inside(dir, file) {
  const rel = relative(dir, file)
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}
async function optional(dir, subpath, max) {
  const file = resolve(dir, subpath)
  check(inside(dir, file), '越界路径')
  try {
    let cursor = dir
    for (const part of subpath.split('/')) {
      cursor = join(cursor, part)
      check(!(await lstat(cursor)).isSymbolicLink(), '不读取源目录中的符号链接')
    }
    check(inside(dir, await realpath(file)), '文件不在指定源目录内')
    const info = await stat(file)
    check(info.isFile() && info.size <= max, '源文件无效或超出大小限制')
    return await readFile(file)
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

const mime = { '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' }
export async function readSource(source) {
  validateDelta()
  const rows = [],
    files = new Map(),
    errors = [],
    missingStatic = []
  let base = null,
    seed = null,
    layout = 'none',
    prefix = ''
  if (source) {
    const chosen = resolve(source)
    check(
      !/^(?:\\\\|\/\/)/.test(chosen) &&
        !/(?:^|[\\/])(?:\.archive|\.local|CrossData|LocalData|UserData|uploads|private-media)(?:[\\/]|$)|\.(?:sqlite|db)(?:-wal|-shm)?$|admin-password/i.test(
          chosen,
        ),
      '只能指定本机种子根目录或 works.json',
    )
    const path = basename(chosen).toLowerCase() === 'works.json' ? dirname(dirname(chosen)) : chosen
    base = await realpath(path)
    check(relative(path, base) === '', '种子路径不能经过目录联接')
    check((await stat(base)).isDirectory(), '请指定作品种子所在文件夹')
    for (const [json, images, name] of [
      ['data/works.json', 'public', 'project'],
      ['app/data/works.json', 'app/dist-local', 'portable'],
    ]) {
      seed = await optional(base, json, 4 * 1024 * 1024)
      if (seed) {
        layout = name
        prefix = images
        break
      }
    }
    if (
      seed &&
      prefix === 'public' &&
      basename(base).toLowerCase() === 'app' &&
      (await lstat(join(base, 'dist-local'))
        .then((s) => s.isDirectory())
        .catch(() => false))
    ) {
      prefix = 'dist-local'
      layout = 'portable-app'
    }
  }
  if (seed) {
    let parsed
    try {
      parsed = JSON.parse(seed.toString('utf8').replace(/^\uFEFF/, ''))
    } catch {
      errors.push({ field: 'works.json', reason: 'JSON 无法解析' })
    }
    const works = Array.isArray(parsed) ? parsed : []
    const ids = new Set(works.map((x) => x?.id))
    const issue = (field, current, expected) => {
      if (encoded(current) !== encoded(expected)) errors.push({ field, current, expected })
    }
    issue('count', works.length, 54)
    issue('uniqueIds', ids.size, 54)
    issue('featured', works.filter((w) => w?.featured === true).length, 4)
    issue('backdrops', works.filter((w) => w?.backdrop).length, 4)
    for (const [i, ref] of lock.records.entries()) {
      const raw = works[i]
      if (!raw || raw.id !== ref.id) {
        errors.push({
          field: 'id',
          index: i + 1,
          expected: ref.id,
          current: String(raw?.id ?? '缺失').slice(0, 128),
        })
        continue
      }
      const v = { featured: false, backdrop: '', ...raw }
      if (hashObject(v) !== ref.sha256)
        errors.push({ id: ref.id, field: 'content', expected: ref.sha256, current: hashObject(v) })
      rows.push({ v, position: 55 - (i + 1), source: 'seed' })
    }
    if (!errors.length) issue('categories', totals(rows.map((r) => r.v)), { ...categories, 游戏: 10 })
    if (!errors.length) {
      for (const ref of lock.images) {
        check(/^\/(?:covers|backdrops)\/[\w.-]+\.(?:jpg|webp|png)$/.test(ref.path), '静态媒体路径无效')
        const data = await optional(base, prefix + ref.path, 8388608)
        if (!data) {
          missingStatic.push(ref.path)
          continue
        }
        if (data.length !== ref.bytes || checksum(data) !== ref.sha256) {
          errors.push({ field: 'media', path: ref.path, expected: ref.sha256, current: checksum(data) })
          continue
        }
        files.set(ref.path, { ...ref, data, type: mime[extname(ref.path)] })
      }
    }
  }
  rows.push({ v: delta.legacy, position: delta.position, source: delta.source })
  return {
    base,
    layout,
    mode: errors.length ? 'mismatch' : seed ? 'full' : 'minimal',
    rows,
    files,
    errors,
    missingStatic,
    rawSeedHash: seed ? checksum(seed) : null,
    snapshot: hashObject({ rows, media: [...files.keys()], delta: lock.deltaSHA256 }),
  }
}

// Check before configuration() creates the first directory or environment secret.
export async function guardTarget(base, root) {
  const requested = resolve(root)
  let dir = requested
  for (;;) {
    try {
      const actual = await realpath(dir)
      const dest = resolve(actual, relative(dir, requested))
      if (base)
        check(dest !== base && !inside(base, dest) && !inside(dest, base), '源目录与目标库必须相互独立')
      if (actual !== dir) check(relative(actual, dir) === '', '拒绝链接目标目录')
      break
    } catch (e) {
      if (e.code !== 'ENOENT' || dirname(dir) === dir) throw e
      dir = dirname(dir)
    }
  }
  for (const path of [
    'site.sqlite',
    'private-media',
    'private-media/objects',
    'manifests',
    'outbox',
    'local-secret',
  ]) {
    try {
      check(!(await lstat(join(requested, path))).isSymbolicLink(), '目标文件或目录不能是符号链接')
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
}
