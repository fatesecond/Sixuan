// Usage: node scripts/check-pair.mjs <new directory under the OS temp folder>
// Uses only the two freshly extracted v1.2 packages. Nothing is downloaded.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const restricted =
  /(?:^|[\\/])(?:UserData|LocalData|CrossData|uploads|private-media|outbox|\.archive|\.local|\.git|admin-password(?:\.txt)?|local-secret|\.env(?:\.[^\\/]*)?)(?:[\\/]|$)|\.(?:db|sqlite|sqlite3)(?:-shm|-wal)?$/i

function inside(parent, path) {
  const diff = relative(parent, path)
  return !!diff && diff !== '..' && !diff.startsWith('..' + sep) && !isAbsolute(diff)
}

function freshPair() {
  assert.ok(
    process.platform === 'win32' && process.argv.length === 3 && process.argv[2],
    '请提供新解压的 Windows 双包临时目录',
  )
  const path = resolve(process.argv[2])
  const temp = resolve(tmpdir())
  assert.ok(
    inside(temp, path) && !restricted.test(path) && !inside(path, import.meta.filename),
    '只允许在系统临时目录内单独验收',
  )
  // Reject junctions before enumerating anything below the requested path.
  let current = temp
  for (const segment of relative(temp, path).split(sep)) {
    current = join(current, segment)
    const info = lstatSync(current)
    assert.ok(info.isDirectory() && !info.isSymbolicLink(), '临时目录不能包含链接')
  }
  const actual = realpathSync.native(path)
  assert.ok(
    inside(realpathSync.native(temp), actual) && !restricted.test(actual) && !relative(path, actual),
  )
  const root = join(actual, 'Sixuan')
  const seed = join(actual, 'Sixuan-Seed54')
  for (const folder of [root, seed]) {
    const info = lstatSync(folder)
    assert.ok(
      info.isDirectory() && !info.isSymbolicLink() && !relative(folder, realpathSync.native(folder)),
    )
  }
  assert.deepEqual(
    readdirSync(root).sort(),
    ['app', '启动本地评审.cmd', '导入跨电脑草稿.cmd', '使用说明.txt'].sort(),
    '程序目录必须全新，不能有 CrossData 或其他目录',
  )
  function inspect(folder) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const name = join(folder, entry.name)
      assert.ok(!restricted.test(name) && !entry.isSymbolicLink(), '拒绝含私人目录或链接的测试副本')
      if (entry.isDirectory()) inspect(name)
      else assert.ok(entry.isFile() && lstatSync(name).nlink === 1, '拒绝外部文件链接')
    }
  }
  inspect(root)
  inspect(seed)
  for (const name of [
    'runtime/node.exe',
    'ops/console.mjs',
    'ops/delta.json',
    'ops/reconcile.mjs',
    'ops/migrate.mjs',
    'dist/index.html',
  ]) {
    assert.ok(lstatSync(join(root, 'app', name)).isFile(), '缺少新版程序文件 ' + name)
  }
  assert.ok(lstatSync(join(seed, 'data', 'works.json')).isFile())
  for (const dir of ['covers', 'backdrops']) assert.ok(lstatSync(join(seed, 'public', dir)).isDirectory())
  return { root, seed }
}

function runFrom(root) {
  const sys = join(process.env.SystemRoot, 'System32')
  const shell = join(sys, 'cmd.exe')
  const env = {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.SystemRoot,
    ComSpec: shell,
    Path: sys,
    TEMP: tmpdir(),
    TMP: tmpdir(),
    APP_ENV: 'local',
    SIXUAN_NO_OPEN: '1',
    SIXUAN_NO_PAUSE: '1',
    SIXUAN_ROOT: join(root, 'CrossData'),
    SIXUAN_PORT: '4193',
    NODE_DISABLE_COMPILE_CACHE: '1',
  }
  async function run(exe, args, respond) {
    const child = spawn(exe, args, { cwd: root, env, windowsHide: true, stdio: 'pipe', timeout: 180000 })
    const closed = once(child, 'close')
    child.stderr.resume()
    child.stdout.setEncoding('utf8')
    child.stdin.on('error', () => {})
    let log = ''
    try {
      for await (const part of child.stdout) {
        log += part
        if (respond) await respond(log, (text) => child.stdin.write(text + '\r\n'))
      }
      const [code] = await closed
      assert.equal(code, 0, '临时副本执行失败，请核对新版程序、种子和 4193 端口')
      return log
    } finally {
      if (child.stdin.writable) child.stdin.end('Q\r\n')
      await closed
    }
  }
  return {
    cmd: (name, respond) => run(shell, ['/d', '/c', name], respond),
    reconcile: () =>
      run(join(root, 'app/runtime/node.exe'), ['app/ops/reconcile.mjs', '--root', 'CrossData']),
  }
}

async function importSeed(tools, root, seed, expected) {
  let step = 0
  const log = await tools.cmd('导入跨电脑草稿.cmd', (text, reply) => {
    assert.ok(!text.includes('回车仅预检单条增量') && !text.includes('输入 ONE'), '未识别独立种子包')
    if (step === 0 && text.includes('回车预检此种子')) {
      assert.ok(text.includes('已找到种子 ' + seed) && text.includes('本机目标 ' + join(root, 'CrossData')))
      step = 1
      reply('')
    } else if (step === 1 && text.includes('输入 YES 继续')) {
      assert.match(text, /作品 55 找到静态图 58 静态图缺失 0 待补引用合计 3\b/)
      assert.match(text, /预检异常 0\b/)
      if (expected)
        assert.ok(!lstatSync(join(root, 'CrossData'), { throwIfNoEntry: false }), '预检不得创建工作目录')
      step = 2
      reply('YES')
    }
  })
  assert.equal(step, 2, '未完成自动识别、预检与手动确认')
  const result = log.slice(log.indexOf('新增草稿'))
  assert.ok(result.includes('新增草稿 ' + expected + ' 跳过重复 '), '新增作品数异常')
  assert.match(result, /当前公开作品 0\b/)
  assert.ok(lstatSync(join(root, 'CrossData')).isDirectory())
  console.log('✓ 双包自动识别并预检，确认后新增草稿 ' + expected + ' 部')
}

// Connect only to the loopback socket after our child reports that it is ready.
// No redirect following, proxies, DNS queries or external image requests.
async function checkEmpty() {
  const response = await new Promise((resolve, reject) => {
    const req = get({ hostname: '127.0.0.1', port: 4193, path: '/api/works', agent: false }, resolve)
    req.setTimeout(5000, () => req.destroy(new Error('本机目录检查超时')))
    req.once('error', reject)
  })
  assert.equal(response.statusCode, 200)
  let body = ''
  response.setEncoding('utf8')
  for await (const chunk of response) body += chunk
  const page = JSON.parse(body)
  assert.equal(page.total, 0)
  for (const key of ['works', 'featured', 'topics'])
    assert.deepEqual(page[key], [], '未发布内容不得进入公开栏目')
}

async function startAndStop(tools, root) {
  let checked = false
  await tools.cmd('启动本地评审.cmd', async (text, reply) => {
    if (checked || !text.includes('http://127.0.0.1:4193/') || !text.includes('输入字母并回车')) return
    assert.ok(text.includes('本机工作目录 ' + join(root, 'CrossData')))
    await checkEmpty()
    checked = true
    reply('Q')
  })
  assert.ok(checked, '未能确认本机目录为空')
}

const { root, seed } = freshPair()
const tools = runFrom(root)
await importSeed(tools, root, seed, 55)
await importSeed(tools, root, seed, 0)
await startAndStop(tools, root)
await startAndStop(tools, root)
const result = JSON.parse(await tools.reconcile())
const expected = {
  complete: true,
  works: 55,
  distinctIds: 55,
  publicCount: 0,
  positions: 55,
  foundStatic: 58,
  staticMissing: 0,
  historicalPending: 3,
  replacements: 0,
  featured: 5,
  backdrops: 4,
  problems: [],
  integrity: 'ok',
}
for (const [key, value] of Object.entries(expected))
  assert.deepEqual(result[key], value, '独立对账失败 ' + key)
console.log('✓ 两次本机启动，55 部均未公开，58 张静态图、3 个历史待补引用，独立对账 complete=true')
