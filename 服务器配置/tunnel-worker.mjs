// Only the process that spawned cloudflared holds its process handle.
// If the terminal or parent disappears the IPC pipe closes and we stop that child.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { getTunnel, here } from './prepare.mjs'
import { createInterface } from 'node:readline'
const ctl = new AbortController()
let child,
  reported = false
const send = (m) => {
  if (process.connected) process.send(m, () => {})
}
function stop() {
  ctl.abort()
  if (child && child.exitCode === null && !child.killed) child.kill()
}
process.once('disconnect', stop)
process.on('message', (m) => {
  if (m === 'stop') stop()
})
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
const port = Number(process.argv[2])
if (!Number.isInteger(port) || port < 1024 || port > 65535 || !process.send) throw Error('只能由启动器调用')
try {
  const exe = await getTunnel(ctl.signal)
  ctl.signal.throwIfAborted()
  const env = {
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.SystemRoot,
    Path: join(process.env.SystemRoot, 'System32'),
    TEMP: process.env.TEMP,
    TMP: process.env.TEMP,
    USERPROFILE: join(here, 'tools'),
    HOME: join(here, 'tools'),
  }
  child = spawn(
    exe,
    [
      'tunnel',
      '--no-autoupdate',
      '--protocol',
      'http2',
      '--metrics',
      '127.0.0.1:0',
      '--url',
      'http://127.0.0.1:' + port,
    ],
    { cwd: join(here, 'tools'), windowsHide: true, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  child.on('error', () => send({ error: '隧道程序无法启动，请检查文件权限。' }))
  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on('line', (line) => {
      const url = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s|$)/i)?.[0]
      if (url && !reported) {
        reported = true
        send({ url })
      }
      if (line.includes('Registered tunnel connection')) send({ connected: true })
      if (
        /Unregistered tunnel connection|Retrying connection|connection with edge closed|failed to serve tunnel connection/i.test(
          line,
        )
      )
        send({ disconnected: true })
      if (
        /failed to request quick tunnel|error unmarshaling quick Tunnel|failed to create quick tunnel|error creating your quick tunnel/i.test(
          line,
        )
      )
        send({ error: 'Cloudflare 临时地址申请失败，请检查网络和服务状态。' })
    })
  }
  child.once('close', () => {
    if (process.connected) process.disconnect()
  })
} catch {
  send({ error: '隧道组件准备失败。' })
  if (process.connected) process.disconnect()
}
