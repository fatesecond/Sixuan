import { listenTestServer } from '../ops/loopback.mjs'
// Local rehearsal adapter. It accepts only reserved TEST-NET-1 addresses as
// inventory keys. These strings are never used for a connection or DNS lookup.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  lstatSync,
  copyFileSync,
  rmdirSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, relative, sep } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { backup, DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { check, now } from '../server/database.mjs'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const write = (path, v) => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = path + '.' + randomUUID()
  writeFileSync(tmp, JSON.stringify(v, null, 2), { mode: 0o600, flag: 'wx' })
  renameSync(tmp, path)
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sign = (key, value) => createHmac('sha256', key).update(JSON.stringify(value)).digest('hex')
function manifest(dir) {
  const list = []
  for (const scope of ['dist', 'server', 'package.json', 'package-lock.json']) {
    const start = join(dir, scope)
    if (lstatSync(start).isDirectory()) {
      for (const e of readdirSync(start, { recursive: true, withFileTypes: true })) {
        check(!e.isSymbolicLink(), '制品含未批准链接')
        if (e.isFile()) {
          const path = join(e.parentPath, e.name)
          list.push([relative(dir, path).split(sep).join('/'), digest(readFileSync(path))])
        }
      }
    } else list.push([scope, digest(readFileSync(start))])
  }
  return list.sort((a, b) => a[0].localeCompare(b[0], 'en'))
}
function copyManifest(list, from, to) {
  for (const [path, hash] of list) {
    const dest = join(to, path)
    mkdirSync(dirname(dest), { recursive: true })
    if (existsSync(dest)) check(digest(readFileSync(dest)) === hash, '已有不同制品，拒绝覆盖')
    else copyFileSync(join(from, path), dest, 1)
  }
}
const required = [
  'DEPLOY_PROFILE',
  'HOST_IDENTITY_REF',
  'RELEASE_ID',
  'ARTIFACT_DIGEST',
  'DATA_SNAPSHOT_ID',
  'PUBLIC_ORIGIN',
  'DNS_ZONE_REF',
  'TLS_PROFILE',
  'APP_ENV',
  'APP_PORT',
  'TRUSTED_PROXY',
  'DB_PATH',
  'MEDIA_ROOT',
  'BACKUP_TARGET_REF',
  'AUTH_SECRET_REF',
  'MAIL_PROFILE_REF',
  'ADMIN_ROSTER_REF',
  'MONITOR_PROFILE',
  'ALERT_TARGET_REF',
]
const targets = ['192.0.2.41', '192.0.2.42']
function directorySafe(dir) {
  const where = realpathSync(dir)
  check(where === resolve(dir) && !lstatSync(dir).isSymbolicLink(), '演练目录不能是外部链接')
}
export function prepareLab(base) {
  check(!existsSync(base), '请使用新的隔离演练目录')
  mkdirSync(base, { recursive: true, mode: 0o700 })
  directorySafe(base)
  const key = randomBytes(32)
  writeFileSync(join(base, 'lab-key'), key, { mode: 0o600, flag: 'wx' })
  const files = manifest(root),
    hash = digest(JSON.stringify(files))
  copyManifest(files, root, join(base, 'artifact'))
  // This anonymous lab fixture contains no users, secrets or approved works.
  const seed = { kind: 'blank-local', expectedPublic: 0, format: 1 }
  write(join(base, 'snapshot.json'), seed)
  const settings = {
    DEPLOY_PROFILE: 'sixuan-isolated-1',
    HOST_IDENTITY_REF: 'lab-inventory',
    RELEASE_ID: 'lab-' + hash.slice(0, 12),
    ARTIFACT_DIGEST: hash,
    DATA_SNAPSHOT_ID: digest(JSON.stringify(seed)),
    PUBLIC_ORIGIN: 'https://sixuan.invalid',
    DNS_ZONE_REF: 'simulation',
    TLS_PROFILE: 'simulation',
    APP_ENV: 'rehearsal',
    APP_PORT: 'dynamic-loopback',
    TRUSTED_PROXY: 'none',
    DB_PATH: 'data/site.sqlite',
    MEDIA_ROOT: 'data/private-media',
    BACKUP_TARGET_REF: 'local-rollback-only',
    AUTH_SECRET_REF: 'local-per-host',
    MAIL_PROFILE_REF: 'outbox',
    ADMIN_ROSTER_REF: 'no-production-administrators',
    MONITOR_PROFILE: 'local-health',
    ALERT_TARGET_REF: 'local-only',
  }
  const hosts = targets.map((address, i) => ({
    address,
    identity: randomUUID(),
    project: 'sixuan',
    env: 'rehearsal',
    grant: 'install-sixuan-local',
    node: process.version,
    arch: process.arch,
    os: process.platform,
    disk: 'local-only',
    name: 'lab-' + (i + 1),
  }))
  for (const host of hosts) {
    const folder = join(base, host.name)
    mkdirSync(folder)
    write(join(folder, 'identity.json'), host)
  }
  const record = { settings, hosts, scope: 'local-drill-only', realApprovals: [] }
  write(join(base, 'task.json'), { record, signature: sign(key, record) })
  write(join(base, 'route.json'), { target: null, mode: 'maintenance' })
  return { release: settings.RELEASE_ID, targets, scope: record.scope }
}

function verify(base, address) {
  directorySafe(base)
  check(targets.includes(address), '只接受已登记的本机演练地址，不支持生产发布')
  const key = readFileSync(join(base, 'lab-key'))
  const { record, signature } = read(join(base, 'task.json'))
  check(signature === sign(key, record) && record.scope === 'local-drill-only', '演练任务签名不匹配')
  const p = record.settings
  check(
    required.every((k) => p[k]) &&
      p.APP_ENV === 'rehearsal' &&
      p.PUBLIC_ORIGIN === 'https://sixuan.invalid',
    '配置不全或环境不符',
  )
  const host = record.hosts.find((h) => h.address === address)
  check(
    host && host.grant === 'install-sixuan-local' && host.project === 'sixuan' && host.env === 'rehearsal',
    '目标未登记或缺少授权',
  )
  const dest = join(base, host.name)
  directorySafe(dest)
  check(sign(key, read(join(dest, 'identity.json'))) === sign(key, host), '主机身份、权限或磁盘不符')
  check(
    host.node === process.version &&
      host.arch === process.arch &&
      host.os === process.platform &&
      host.disk === 'local-only',
    '模板不一致',
  )
  const files = manifest(join(base, 'artifact'))
  check(digest(JSON.stringify(files)) === p.ARTIFACT_DIGEST, '制品已变更')
  check(
    digest(JSON.stringify(read(join(base, 'snapshot.json')))) === p.DATA_SNAPSHOT_ID,
    '数据快照与任务不符',
  )
  for (const e of readdirSync(dest, { withFileTypes: true }))
    check(
      !e.isSymbolicLink() &&
        ['identity.json', 'managed.json', 'data', 'versions', 'points'].includes(e.name),
      '未知数据或其他站点，拒绝接管',
    )
  const owner = join(dest, 'managed.json')
  const prev = existsSync(owner) ? read(owner) : null
  if (prev) check(prev.identity === host.identity && prev.project === 'sixuan', '实例归属不符')
  else check(readdirSync(dest).length === 1, '拒绝写入未知现场')
  for (const sub of ['data', 'versions', 'points'])
    if (existsSync(join(dest, sub))) directorySafe(join(dest, sub))
  if (prev?.databaseId) {
    const file = join(dest, 'data', 'site.sqlite')
    check(existsSync(file), '受管库缺失，须转入恢复流程')
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      check(
        db.prepare("SELECT value FROM identity_settings WHERE key='lab-id'").get()?.value ===
          prev.databaseId,
        '库身份发生变化',
      )
    } finally {
      db.close()
    }
  }
  return { p, dest, host, prev, owner, files }
}

export async function release(base, address, action = 'preflight', fault = '') {
  check(['preflight', 'execute', 'resume', 'rollback'].includes(action), '未知操作')
  const first = verify(base, address)
  const job = {
    id: randomUUID(),
    at: now(),
    address,
    action,
    scope: 'local-drill-only',
    release: first.p.RELEASE_ID,
    digest: first.p.ARTIFACT_DIGEST,
    snapshot: first.p.DATA_SNAPSHOT_ID,
    production: false,
    steps: [],
  }
  const done = (step) => job.steps.push({ step, at: now() })
  done('preflight')
  if (action === 'preflight') return { ...job, status: 'ready-for-local-drill' }
  const lock = join(base, 'publish.lock')
  mkdirSync(lock)
  const routing = join(base, 'route.json'),
    ledger = join(base, 'jobs', job.id + '.json')
  let oldRoute,
    switched = false,
    site
  try {
    const { p, dest, host, prev, owner, files } = verify(base, address)
    oldRoute = read(routing)
    const journal = join(dest, 'managed.json')
    if (action === 'rollback') {
      check(prev?.previousRoute, '没有可回退的演练记录')
      write(routing, prev.previousRoute)
      write(owner, { ...prev, current: prev.previousVersion || null, state: 'maintenance' })
      done('restore-routing-no-db-overwrite')
      job.status = 'rolled-back'
      return job
    }
    check(
      !oldRoute.target || oldRoute.target === address || oldRoute.mode === 'maintenance',
      '禁止并行双写。更换目标须先完成源端停写和数据交接',
    )
    if (action === 'resume')
      check(prev?.state === 'interrupted' && prev.planned === p.RELEASE_ID, '没有相同制品的可续跑任务')
    const folder = join(dest, 'versions', p.RELEASE_ID),
      data = join(dest, 'data')
    const record = {
      ...prev,
      identity: host.identity,
      project: 'sixuan',
      state: 'interrupted',
      planned: p.RELEASE_ID,
      previousRoute:
        prev?.current === p.RELEASE_ID && oldRoute.target === address ? prev.previousRoute : oldRoute,
      previousVersion:
        prev?.current === p.RELEASE_ID ? prev.previousVersion || null : prev?.current || null,
    }
    write(journal, record)
    done('lock-and-record')
    if (existsSync(join(data, 'site.sqlite'))) {
      const snap = join(dest, 'points', job.id + '.sqlite')
      mkdirSync(dirname(snap), { recursive: true })
      const db = new DatabaseSync(join(data, 'site.sqlite'), { readOnly: true })
      try {
        await backup(db, snap)
      } finally {
        db.close()
      }
      job.localBackup = job.id
    }
    copyManifest(files, join(base, 'artifact'), folder)
    check(digest(JSON.stringify(manifest(folder))) === p.ARTIFACT_DIGEST, '制品不完整')
    done('stage-build')
    if (fault === 'migration') throw Error('模拟迁移中断')
    const { createSite } = await import(pathToFileURL(join(folder, 'server', 'index.mjs')))
    site = createSite({ port: 0, root: data })
    const { server, db, config } = site
    if (!record.databaseId) {
      record.databaseId = randomUUID()
      db.prepare("INSERT INTO identity_settings VALUES('lab-id',?)").run(record.databaseId)
      write(journal, record)
    }
    check(db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', '数据库校验失败')
    done('migrate-single-writer')
    await listenTestServer(server)
    // Never dial the input address, even for probes.
    for (const route of ['/healthz', '/', '/api/works', '/api/session', '/sitemap.xml']) {
      const res = await fetch(config.origin + route, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      })
      check(res.ok, '隔离探测失败')
      if (route === '/api/works') check((await res.json()).total === 0, '演练不得含公开数据')
      else await res.arrayBuffer()
    }
    if (fault === 'probe') throw Error('模拟探测失败')
    done('probe-loopback')
    write(routing, { mode: 'simulated-only', target: address, release: p.RELEASE_ID })
    switched = true
    if (fault === 'after-route') throw Error('模拟切流异常')
    check((await fetch(config.origin + '/healthz')).ok, '本地复核失败')
    done('simulate-routing')
    write(journal, { ...record, state: 'verified-local', current: p.RELEASE_ID })
    job.status = 'verified-local'
    return job
  } catch (e) {
    if (switched) write(routing, oldRoute)
    job.status = 'failed'
    job.restoredRoute = switched
    job.writePolicy = 'retain-new-data'
    throw e
  } finally {
    if (site?.server.listening)
      await new Promise((resolve) => {
        site.server.close(resolve)
        site.server.closeAllConnections()
      })
    else if (site) site.db.close()
    write(ledger, job)
    rmdirSync(lock)
  }
}

if (import.meta.main ?? resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Keep artifacts below the dependency root to ensure identical native packages for both fixtures.
  const base = join(root, '.local-rehearsal')
  const [action, address, ...other] = process.argv.slice(2)
  try {
    check(!other.length, '只允许指定一个演练地址')
    const report =
      action === 'prepare' && !address ? prepareLab(base) : await release(base, address, action)
    console.log(JSON.stringify(report, null, 2))
  } catch (e) {
    console.error('本机演练已停止。' + e.message)
    process.exitCode = 1
  }
}
