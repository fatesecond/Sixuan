import { listenTestServer } from '../ops/loopback.mjs'
// A11, local only. Drives 50 independent virtual clients against a temporary database.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { buildHttp } from '../server/http.mjs'
import { digest } from '../server/identity-store.mjs'
import { atomic } from '../server/database.mjs'
import { fold } from '../server/catalog.mjs'
const n = 10000
const duration = Number(process.argv[2] || 900)
if (!Number.isFinite(duration) || duration < 1 || duration > 3600) throw Error('时长无效')
function provision(db, config) {
  const users = []
  const ts = Date.now(),
    now = new Date().toISOString()
  atomic(db, () => {
    db.prepare(
      'INSERT INTO assets(id,object_key,hash,name,width,height,rights,ready,until,created) VALUES(?,?,?,?,?,?,?,?,?,?)',
    ).run('test', 'test', 'test', 'synthetic', 400, 600, '{}', 1, '9999', now)
    const work = db.prepare(
      "INSERT INTO works(id,state,live_id,head_id,first_published,updated) VALUES(?,'online',?,?,?,?)",
    )
    const version = db.prepare(
      "INSERT INTO versions(id,work_id,number,base_generation,status,data,updated) VALUES (?,?,1,0,'published',?,?)",
    )
    const pub = db.prepare(
      'INSERT INTO published(id,version_id,doc,query_text,category,year,score,sort_title,first_published,featured,feature_order,cover_id,cover_until) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    const tag = db.prepare('INSERT INTO version_tags VALUES(?,?)')
    for (let i = 0; i < n; i++) {
      const id = 'bench-' + i,
        v = 'v-' + i,
        category = ['电影', '剧集', '小说', '游戏', '音乐', '漫画', '动画'][i % 7],
        year = 1950 + (i % 76),
        score = i % 101,
        title = '压测作品 ' + i,
        genre = ['科幻', '群像', '治愈', '奇幻', '剧情'][i % 5]
      const doc = JSON.stringify({
        id,
        title,
        originalTitle: 'Synthetic ' + i,
        category,
        creator: '样本创作者',
        year,
        score,
        tags: [genre],
        review: '仅用于隔离性能测试。'.repeat(10),
        cover: '/media/' + v + '/hd',
        featured: i < 5,
        addedAt: now,
      })
      work.run(id, v, v, now, now)
      version.run(v, id, doc, now)
      pub.run(
        id,
        v,
        doc,
        fold(title + ' ' + genre + ' ' + category + ' ' + year),
        category,
        year,
        score,
        fold(title),
        now,
        i < 5 ? 1 : 0,
        i,
        'test',
        '9999',
      )
      tag.run(v, genre)
    }
    for (let i = 0; i < 50; i++) {
      const id = 'reader-' + i,
        token = randomBytes(32).toString('base64url')
      db.prepare(
        "INSERT INTO users(id,email,name,role,status,created_at) VALUES(?,?,?,'user','active',?)",
      ).run(id, id + '@example.test', id, ts)
      db.prepare('INSERT INTO sessions VALUES(?,?,?,?,?,?)').run(
        digest(config, 'session', token),
        id,
        ts,
        ts,
        ts,
        ts + 3600000,
      )
      users.push({ Cookie: 'sixuan_session=' + token, 'X-CSRF-Token': digest(config, 'csrf', token) })
    }
  })
  return users
}
if (isMainThread) {
  const root = mkdtempSync(join(tmpdir(), 'sixuan-a11-'))
  const { server, db, config } = buildHttp({ root, port: 0 })
  try {
    const users = provision(db, config)
    await listenTestServer(server)
    console.log('A11 临时库已就绪', new Date().toISOString(), duration)
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { base: config.origin, users, duration },
      argv: [String(duration)],
    })
    const [stats] = await once(worker, 'message')
    console.log(JSON.stringify(stats, null, 2))
    mkdirSync('reports', { recursive: true })
    writeFileSync('reports/a11-' + duration + '.json', JSON.stringify(stats, null, 2))
    if (!stats.withinTargets) process.exitCode = 1
  } finally {
    if (server.listening)
      await new Promise((r) => {
        server.close(r)
        server.closeAllConnections()
      })
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  }
} else {
  const { base, users } = workerData
  const measurements = { list: [], detail: [], write: [] }
  const statuses = {}
  let errors = 0,
    conflicts = 0,
    total = 0
  const begin = performance.now()
  const stop = begin + workerData.duration * 1000
  async function client(i) {
    let cursor = 0,
      last = ''
    while (performance.now() < stop) {
      const lane = (cursor + i) % 10
      const k = lane === 0 ? 'write' : lane % 2 ? 'detail' : 'list'
      const key = 'bench-' + ((i * 211 + cursor * 47) % n)
      let url = '/api/works/' + key,
        options = { signal: AbortSignal.timeout(6000) }
      if (k === 'list') {
        const filters = [
          '',
          '&sort=highest',
          '&category=' + encodeURIComponent('游戏'),
          '&search=' + encodeURIComponent('压测'),
          '&tag=' + encodeURIComponent('科幻'),
        ]
        url =
          '/api/works?page=' + ((cursor % 24) + 1) + filters[(i + Math.floor(cursor / 10)) % filters.length]
      } else if (k === 'write') {
        url = '/api/favorites/' + (last || key)
        options = { ...options, method: last ? 'DELETE' : 'PUT', headers: { ...users[i], origin: base } }
        last = last ? '' : key
      }
      const t = performance.now()
      try {
        const result = await fetch(base + url, options)
        await result.arrayBuffer()
        statuses[result.status] = (statuses[result.status] || 0) + 1
        if (!result.ok) errors++
        if (k === 'write' && [409, 503].includes(result.status)) conflicts++
      } catch {
        errors++
      }
      measurements[k].push(performance.now() - t)
      total++
      cursor++
      await pause(125)
    }
  }
  await Promise.all(users.map((_, i) => client(i)))
  const elapsed = (performance.now() - begin) / 1000
  const stats = Object.fromEntries(
    Object.entries(measurements).map(([key, list]) => {
      list.sort((a, b) => a - b)
      const p = (q) => Number((list[Math.max(0, Math.ceil(q * list.length) - 1)] || 0).toFixed(2))
      return [key, { count: list.length, p95: p(0.95), p99: p(0.99), max: p(1) }]
    }),
  )
  parentPort.postMessage({
    time: new Date().toISOString(),
    system: process.platform,
    node: process.version,
    seconds: elapsed,
    records: n,
    clients: 50,
    thinkTimeMs: 125,
    requests: total,
    rps: total / elapsed,
    statuses,
    errors,
    conflicts,
    ...stats,
    withinTargets:
      stats.list.p95 <= 500 &&
      stats.detail.p95 <= 500 &&
      stats.write.p95 <= 800 &&
      errors / total < 0.005 &&
      conflicts / stats.write.count <= 0.001,
  })
}
