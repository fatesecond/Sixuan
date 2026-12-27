import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { get } from 'node:http'
import { join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { createBackup } from './backup.mjs'
import { ensure, regular } from './recovery-lib.mjs'

const interval = 15 * 60_000

function probe(origin) {
  const url = new URL(origin)
  ensure(
    url.origin === origin &&
      url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' &&
      Number(url.port || 80) > 0,
    '只可检查 http://127.0.0.1 指定端口的本地实例',
  )
  return new Promise((resolveProbe) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4000)
    function done(value) {
      clearTimeout(timer)
      resolveProbe(value)
    }
    const request = get(
      {
        host: '127.0.0.1',
        port: Number(url.port || 80),
        path: '/healthz',
        agent: false,
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy()
          done(false)
          return
        }
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (part) => {
          body += part
          if (body.length > 4096) {
            response.destroy()
            done(false)
          }
        })
        response.on('error', () => done(false))
        response.on('end', () => {
          try {
            done(JSON.parse(body).ok === true)
          } catch {
            done(false)
          }
        })
      },
    )
    request.on('error', () => done(false))
  })
}

function monitorDB(file, at, alert) {
  regular(file)
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    const stamp = (delta) => new Date(at + delta).toISOString()
    const count = (sql, ...values) => db.prepare('SELECT COUNT(*) AS n FROM ' + sql).get(...values).n
    alert('jobs.overdue', count('jobs WHERE completed IS NULL AND at<=?', stamp(-300000)))
    alert('jobs.exhausted', count('jobs WHERE completed IS NULL AND attempts>=6'))
    alert(
      'rights.expired',
      count('published WHERE cover_until<=? OR backdrop_until<=?', stamp(0), stamp(0)),
    )
    const day = 86400000
    alert(
      'rights.7d',
      count('assets WHERE ready=1 AND until>? AND until<=?', stamp(0), stamp(7 * day)),
      'warning',
    )
    alert(
      'rights.30d',
      count('assets WHERE ready=1 AND until>? AND until<=?', stamp(7 * day), stamp(30 * day)),
      'warning',
    )
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

export function diskUsage(path) {
  const stats = statfsSync(path, { bigint: true })
  ensure(stats.blocks > 0n, '无法确认磁盘容量')
  return Number((10000n * (stats.blocks - stats.bavail)) / stats.blocks) / 100
}

/** One opt-in local cycle. The only write targets are local notices and the
 * encrypted point produced by createBackup. There is no mail or webhook client. */
export async function watchOnce({ root, origin, out, keyFile }) {
  ensure(root && origin && out && keyFile, '请指定 --root、--origin、--out、--key-file')
  const directory = realpathSync.native(root)
  const healthy = await probe(origin)
  const at = Date.now()
  const notices = join(directory, 'notices')
  mkdirSync(notices, { recursive: true, mode: 0o700 })
  ensure(relative(notices, realpathSync.native(notices)) === '', '本地告警目录不能是链接')
  const statePath = join(notices, '.watch-state.json')
  const profile = createHash('sha256')
    .update(JSON.stringify([origin, resolve(out), resolve(keyFile)]))
    .digest('hex')
  const alerts = []
  const alert = (code, count = 1, level = 'critical') => {
    if (count) alerts.push({ code, count, level })
  }
  let previous = {}
  if (existsSync(statePath)) {
    try {
      ensure(regular(statePath).size < 4096, '监控状态大小异常')
      const saved = JSON.parse(readFileSync(statePath, 'utf8'))
      if (saved.profile === profile) previous = saved
    } catch {
      alert('watch.state')
    }
  }
  const failures = healthy ? 0 : (Number(previous.failures) || 0) + 1
  if (failures >= 3) alert('health.unavailable')
  try {
    monitorDB(join(directory, 'site.sqlite'), at, alert)
  } catch {
    alert('database.unavailable')
  }
  let lastBackup = Number(previous.lastBackup) || 0
  let elapsedMs = null
  if (lastBackup > at || !lastBackup || at - lastBackup >= interval) {
    try {
      const result = await createBackup({ root: directory, out, keyFile })
      lastBackup = Date.parse(result.recordedAt)
      elapsedMs = result.elapsedMs
      if (elapsedMs >= interval) alert('backup.slow')
    } catch {
      alert('backup.failed')
    }
  }
  for (const [label, path] of [
    ['source', directory],
    ['backup', out],
  ]) {
    try {
      if (diskUsage(path) >= 80) alert('disk.' + label, 1, 'warning')
    } catch {
      alert('disk.' + label + '.unknown')
    }
  }
  const signature = JSON.stringify(alerts)
  const changed = previous.signature !== signature
  let lastAlert = Number(previous.lastAlert) || 0
  if (
    (alerts.length && (changed || at - lastAlert >= interval)) ||
    (!alerts.length && previous.signature && changed)
  ) {
    const record = { kind: 'watch', at: new Date(at).toISOString(), alerts, cleared: !alerts.length }
    writeFileSync(
      join(notices, 'watch-' + at + '-' + randomUUID() + '.json'),
      JSON.stringify(record, null, 2),
      { mode: 0o600, flag: 'wx' },
    )
    lastAlert = at
  }
  const state = { profile, failures, lastBackup, lastAlert, signature }
  const temp = join(notices, '.watch-' + randomUUID())
  writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
  renameSync(temp, statePath)
  return { healthy, failures, alerts, backupMs: elapsedMs, lastBackup, at }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      root: { type: 'string' },
      origin: { type: 'string' },
      out: { type: 'string' },
      'key-file': { type: 'string' },
      once: { type: 'boolean' },
    },
  })
  let timer,
    stopping = false
  const stop = () => {
    stopping = true
    clearTimeout(timer)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  async function run() {
    const start = Date.now()
    let next = start + 60000
    try {
      const result = await watchOnce({ ...values, keyFile: values['key-file'] })
      const critical = result.alerts.some((row) => row.level === 'critical')
      if (result.lastBackup && result.lastBackup + interval > Date.now()) {
        next = Math.min(next, result.lastBackup + interval)
      }
      console.info(JSON.stringify(result))
      if (values.once && critical) process.exitCode = 1
    } catch {
      console.error('本地检查失败，请检查启动参数、目录权限和本机磁盘状态。')
      if (values.once) process.exitCode = 1
    }
    if (!values.once && !stopping) timer = setTimeout(run, Math.max(1000, next - Date.now()))
  }
  await run()
}
