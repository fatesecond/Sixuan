// Verifies the two launchers from a fresh, disposable extraction only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

const inside = (parent, path) => {
  const diff = relative(parent, path)
  return !!diff && diff !== '..' && !diff.startsWith('..' + sep) && !isAbsolute(diff)
}
const restricted =
  /(?:^|[\\/])(?:UserData|LocalData|CrossData|uploads|private-media|outbox|\.archive|\.local|Sixuan-Seed54)(?:[\\/]|$)/i
assert.ok(process.platform === 'win32' && process.argv.length === 3, '需要新解压的 Windows 测试副本')
const supplied = resolve(process.argv[2])
assert.ok(
  inside(resolve(tmpdir()), supplied) && !restricted.test(supplied),
  '只能检查临时目录内的独立测试副本',
)
const root = realpathSync.native(supplied)
assert.ok(
  inside(realpathSync.native(tmpdir()), root) && !restricted.test(root) && relative(root, supplied) === '',
)
const labels = ['app', '启动本地评审.cmd', '导入跨电脑草稿.cmd', '使用说明.txt']
assert.deepEqual(readdirSync(root).sort(), labels.slice().sort(), '测试副本已使用或含额外目录')
assert.ok(
  !lstatSync(join(dirname(root), 'Sixuan-Seed54'), { throwIfNoEntry: false }),
  '验收副本不能邻接任何种子目录',
)

function inspect(path) {
  // Check each directory entry before descending. Never walk working data.
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const name = join(path, entry.name)
    const rel = relative(root, name).replaceAll('\\', '/')
    assert.ok(!entry.isSymbolicLink() && !restricted.test(rel), '程序包不应包含联接或数据目录')
    assert.doesNotMatch(
      rel,
      /(?:^|\/)(?:\.env(?:\.|$)|admin-password|local-secret|works\.json|covers\/?$|backdrops\/?$)|\.(?:db|sqlite|sqlite-shm|sqlite-wal|pem|jpg|webp|png|avif|jpeg)$/i,
    )
    if (entry.isDirectory()) inspect(name)
    else assert.ok(entry.isFile())
  }
}
inspect(root)
for (const part of ['runtime/node.exe', 'ops/delta.json', 'ops/migrate.mjs', 'dist/index.html']) {
  assert.ok(lstatSync(join(root, 'app', part)).isFile(), '程序不完整 ' + part)
}

const env = { ...process.env, SIXUAN_NO_OPEN: '1', SIXUAN_NO_PAUSE: '1' }
for (const name of Object.keys(env)) {
  if (
    /^(?:ARCHIVE_|ADMIN_PASSWORD$|NODE_OPTIONS$|NODE_PATH$|SIXUAN_(?:ROOT|SOURCE|PORT|SEED)$)/i.test(name)
  )
    delete env[name]
}
const shell = join(process.env.SystemRoot, 'System32', 'cmd.exe')
const endpoint = 'http://127.0.0.1:4193'
const http = (path, init = {}) =>
  fetch(endpoint + path, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) })

async function launch(entry, interact) {
  const child = spawn(shell, ['/d', '/c', entry], { cwd: root, env, windowsHide: true, stdio: 'pipe' })
  const closed = once(child, 'close')
  child.stderr.resume()
  child.stdout.setEncoding('utf8')
  child.stdin.on('error', () => {})
  let log = '',
    timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.stdin.end('Q\r\n')
  }, 30000)
  try {
    for await (const chunk of child.stdout) {
      log += chunk
      if (!timedOut) await interact(log, (answer) => child.stdin.write(answer + '\r\n'))
    }
    const [code] = await closed
    assert.ok(!timedOut, 'Windows 启动器验收超时')
    assert.equal(code, 0, entry + ' 运行失败')
    return log
  } finally {
    clearTimeout(timer)
    if (child.stdin.writable) child.stdin.end('Q\r\n')
    await closed
  }
}

async function start(first) {
  let verified = false
  await launch(labels[1], async (log, reply) => {
    // No HTTP traffic until this child confirms it bound its own listener.
    if (verified || !log.includes(endpoint + '/') || !log.includes('CrossData')) return
    verified = true
    assert.equal((await http('/')).status, 200)
    assert.equal((await (await http('/api/works')).json()).total, 0)
    assert.equal((await http('/api/admin/works')).status, 401)
    assert.equal((await http('/admin')).headers.get('x-robots-tag'), 'noindex, nofollow')
    if (first) {
      const result = await http('/api/account/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: endpoint },
        body: JSON.stringify({
          email: 'isolated@example.test',
          password: randomUUID(),
          name: '本机验收',
          terms: '1.0',
          privacy: '1.0',
        }),
      })
      assert.equal(result.status, 202)
    }
    assert.equal(readdirSync(join(root, 'CrossData', 'outbox')).length, 1)
    reply('Q')
  })
  assert.ok(verified, '本机地址和独立工作目录未确认')
}

async function importOne(expected) {
  let stage = 0
  const log = await launch(labels[2], async (output, reply) => {
    if (!stage && output.includes('回车仅预检单条增量')) {
      stage = 1
      reply('')
    } else if (stage === 1 && output.includes('输入 ONE 继续')) {
      stage = 2
      reply('ONE')
    }
  })
  assert.equal(stage, 2, '必须先明确确认单条导入')
  const result = log.slice(log.indexOf('新增草稿'))
  assert.ok(result.includes('新增草稿 ' + expected + ' 跳过重复 '), '单条试迁或重复导入数量异常')
  assert.ok(result.includes('单条已验证，54 条基础数据待核对'))
  assert.ok(result.includes('当前公开作品 0'))
}

await start(true)
await importOne(1)
await importOne(0)
await start(false)
assert.deepEqual(readdirSync(root).sort(), [...labels, 'CrossData'].sort())
console.info('Windows 跨电脑评审包通过全新目录、权限、单条导入与重跑、零公开、模拟信箱与重启验证。')
