import { fork, spawn } from 'node:child_process'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { join, resolve, relative } from 'node:path'
import { existsSync } from 'node:fs'
import { readFile, writeFile, appendFile, mkdir, realpath, lstat, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createInterface } from 'node:readline'
import { dependencies, here, root, getTunnel } from './prepare.mjs'

export function settings(raw) {
  const { port, mode, dataDirectory, openBrowser, startupTimeoutSeconds, checkIntervalSeconds } = raw
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [4192, 4193].includes(port))
    throw Error('服务器端口需在 1024 至 65535 之间，不能与评审版共用。')
  if (typeof dataDirectory !== 'string' || !/^ServerData(?:-[\p{L}\p{N}_-]+)?$/u.test(dataDirectory))
    throw Error('数据目录只允许 ServerData 或独立的 ServerData-名称。')
  if (mode !== 'quick') throw Error('一键入口只支持 quick 临时模式。固定域名请使用原 start-server.cmd。')
  if (
    typeof openBrowser !== 'boolean' ||
    !Number.isInteger(startupTimeoutSeconds) ||
    startupTimeoutSeconds < 15 ||
    startupTimeoutSeconds > 300 ||
    !Number.isInteger(checkIntervalSeconds) ||
    checkIntervalSeconds < 5 ||
    checkIntervalSeconds > 120
  )
    throw Error('请核对浏览器选项和超时时间。')
  return {
    port,
    data: join(root, dataDirectory),
    openBrowser,
    timeout: startupTimeoutSeconds * 1000,
    interval: checkIntervalSeconds * 1000,
  }
}
export async function safeData(dir) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  if (relative(resolve(dir), await realpath(dir))) throw Error('数据目录不能指向其他位置。')
  for (const name of ['', 'site.sqlite', 'local-secret', 'private-media', 'outbox', 'notices']) {
    const file = join(dir, name)
    if (existsSync(file) && (await lstat(file)).isSymbolicLink())
      throw Error('数据目录不允许符号链接或目录联接。')
  }
  const test = join(dir, '.write-' + randomUUID())
  await writeFile(test, '', { flag: 'wx' })
  await rm(test)
}
export function probeLocal(port, host, signal) {
  return new Promise((ok, no) => {
    const req = request(
      { host: '127.0.0.1', port, path: '/healthz', headers: { Host: host }, signal, timeout: 4000 },
      (res) => {
        let body = ''
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () =>
          res.statusCode === 200 && body.includes('"ok":true') ? ok() : no(Error('本机服务未就绪。')),
        )
      },
    )
    req.on('timeout', () => req.destroy(Error('本机检查超时。')))
    req.on('error', no)
    req.end()
  })
}
export async function checkPublic(origin, signal) {
  // Each check must hit this server, not a stale page, proxy notice or cached response.
  const token = randomUUID()
  await Promise.all(
    ['/', '/api/session'].map(async (path) => {
      const url = new URL(path, origin)
      url.searchParams.set('_sixuan_probe', token)
      const res = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
        cache: 'no-store',
      })
      if (res.status !== 200 || res.headers.get('x-sixuan-probe') !== token)
        throw Error('HTTPS 检查未命中本次服务，状态 ' + res.status)
      if (path === '/') {
        if (!(await res.text()).includes('id="root"')) throw Error('首页内容验证失败')
      } else {
        const json = await res.json()
        if (json.user !== null || json.csrf !== '') throw Error('会话接口响应异常')
      }
    }),
  )
}
function openPage(url) {
  if (process.env.SIXUAN_NO_OPEN === '1') return
  const child = spawn(join(process.env.SystemRoot, 'explorer.exe'), [url], { stdio: 'ignore' })
  child.on('error', () => console.log('未能自动打开浏览器，请复制上方网址。'))
  child.unref()
}
async function run() {
  const logDir = join(here, 'logs')
  await mkdir(logDir, { recursive: true })
  const logFile = join(logDir, 'server-' + new Date().toISOString().slice(0, 10) + '.log')
  const log = (line) => {
    console.log(line)
    void appendFile(logFile, new Date().toISOString() + ' ' + line + '\n').catch(() => {})
  }
  const cancel = new AbortController(),
    signal = cancel.signal
  let gate,
    worker,
    site,
    origin = '',
    connected = false,
    healthy = false,
    problem = '',
    input,
    stopping = false
  const stop = (reason = '') => {
    if (stopping) return
    stopping = true
    problem = reason
    if (worker?.connected) worker.send('stop', () => {})
    cancel.abort()
    gate?.close()
    gate?.closeAllConnections()
  }
  const failed = () => stop('隧道已退出，原链接不可访问。请检查网络后手动重启。')
  for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(event, () => stop())
  process.on('exit', () => {
    if (worker?.connected) worker.disconnect()
  })
  try {
    const conf = settings(JSON.parse(await readFile(join(here, 'server-settings.json'), 'utf8')))
    const { port, data, timeout, interval } = conf
    console.log('\n   私选    /    临时远端访问\n')
    console.log('数据目录  ' + data + '\n输入 Q 并回车停止。请保持当前电脑开机、联网且不休眠。')
    input = createInterface({ input: process.stdin, output: process.stdout })
    input.on('line', (line) => {
      if (line.trim().toLowerCase() === 'q') stop()
      else if (line.trim().toLowerCase() === 'm' && healthy) openPage(join(data, 'outbox'))
      else if (line.trim().toLowerCase() === 'o' && healthy) openPage(origin)
    })
    input.on('SIGINT', () => stop())
    input.on('close', () => stop())
    log('正在检查本机端口、数据目录和运行依赖…')
    // Keep the listener reserved continuously. Do not expose an already running service.
    gate = createServer((req, res) => {
      if (!site || stopping) {
        res.writeHead(503)
        res.end()
        return
      }
      const probe = /^\/(?:api\/session)?\?_sixuan_probe=([a-f0-9-]{36})$/.exec(req.url)
      if (probe) res.setHeader('X-Sixuan-Probe', probe[1])
      site.server.emit('request', req, res)
    })
    gate.listen(port, '127.0.0.1')
    try {
      await once(gate, 'listening')
    } catch (e) {
      if (e.code === 'EADDRINUSE')
        throw Error('端口 ' + port + ' 正被使用，可能已有实例。请查看原窗口，未停止任何其他进程。')
      throw e
    }
    signal.throwIfAborted()
    await safeData(data)
    await dependencies(signal, log)
    const { createSite } = await import('../app/server/index.mjs')
    log('正在校验 Cloudflare 隧道工具，首次使用会从官方仓库下载…')
    await getTunnel(signal)
    signal.throwIfAborted()
    log('正在申请临时 HTTPS 地址…')
    const until = Date.now() + timeout
    worker = fork(join(here, 'tunnel-worker.mjs'), [String(port)], {
      cwd: here,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: [],
    })
    worker.on('error', failed)
    worker.on('exit', failed)
    worker.on('message', (msg) => {
      if (msg.error) return stop(msg.error)
      if (msg.url) {
        if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(msg.url) || (origin && origin !== msg.url))
          return stop('收到非预期隧道地址，启动中止。')
        origin = msg.url
      }
      if (msg.connected) connected = true
      if (msg.disconnected) {
        connected = false
        if (healthy) {
          healthy = false
          log('隧道连接中断，链接暂不可访问。仅等待原地址恢复。')
        }
      }
    })
    while (!origin && Date.now() < until) await sleep(150, null, { signal })
    if (!origin) throw Error('未获得 HTTPS 地址，检查网络后请重试。')
    site = createSite({ root: data, mode: 'remote', origin, host: '127.0.0.1', port })
    await probeLocal(port, new URL(origin).host, signal)
    log('本机服务已就绪，正在核对公网首页和会话接口…')
    let reason = '',
      last = ''
    while (!signal.aborted) {
      if (connected) {
        try {
          await checkPublic(origin, signal)
          signal.throwIfAborted()
          if (!connected) continue
          if (!healthy) {
            healthy = true
            log(last ? '原链接已恢复。' : '公网首页和会话接口验证通过。')
            console.log(
              '\n  可分享的临时地址\n\n  ' +
                origin +
                '\n\n  重启后地址会变化，旧验证链接可能失效。\n  Q 回车停止，O 重新打开，M 打开本机邮件目录。\n',
            )
            if (!last && conf.openBrowser) openPage(origin)
            last = origin
          }
        } catch (e) {
          if (signal.aborted) break
          reason = e.cause?.code || (e.message.startsWith('HTTPS 检查') ? e.message : e.name)
          if (healthy) {
            healthy = false
            log('公网检查失败，请暂停分享。正在复核原地址。')
          }
        }
      }
      if (!last && Date.now() >= until)
        throw Error(
          '公网入口验证超时，未报告成功。请检查网络、DNS 及隧道连通性。' +
            (reason ? ' (' + reason + ')' : ''),
        )
      await sleep(last ? interval : 2200, null, { signal })
    }
  } catch (e) {
    if (!signal.aborted)
      stop(
        e.name === 'SyntaxError'
          ? '配置 JSON 格式错误。'
          : e.code
            ? '启动失败：' + e.code + '，请检查数据目录、网络及依赖。'
            : e.message,
      )
  } finally {
    stop()
    input?.close()
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      await new Promise((done) => {
        const t = setTimeout(() => {
          if (worker.connected) worker.disconnect()
          done()
        }, 4500)
        worker.once('exit', () => {
          clearTimeout(t)
          done()
        })
      })
    }
    site?.server.close()
    if (problem) {
      process.exitCode = 1
      log(problem.replace(/https?:\/\/\S+/g, '[网址]'))
    }
    log('本次服务已停止。')
  }
}
if (import.meta.main)
  run().catch((e) => {
    console.error('启动失败，请检查文件和日志目录。', e.code || '')
    process.exitCode = 1
  })
