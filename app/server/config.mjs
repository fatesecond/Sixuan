import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
const app = fileURLToPath(new URL('..', import.meta.url))

// Public traffic terminates TLS at a reverse proxy or tunnel. Keep the backend private.
export function configuration(options = {}) {
  const mode = options.mode ?? process.env.APP_ENV ?? 'local'
  if (!['local', 'remote'].includes(mode)) throw Error('APP_ENV 须为 local 或 remote')
  const local = mode === 'local'
  const publicOrigin = options.origin ?? process.env.PUBLIC_ORIGIN
  if (local && publicOrigin) throw Error('设置 PUBLIC_ORIGIN 时请使用 APP_ENV=remote')
  let origin
  if (!local) {
    let url
    try { url = new URL(publicOrigin) } catch { throw Error('远端模式需要 PUBLIC_ORIGIN，例如 https://sixuan.example.com') }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
      throw Error('PUBLIC_ORIGIN 必须是无路径、无账号的 HTTPS 站点地址')
    origin = url.origin
  }
  const host = options.host ?? process.env.SIXUAN_HOST ?? '127.0.0.1'
  if (!['127.0.0.1', '::1'].includes(host)) throw Error('后端仅监听本机，请通过 HTTPS 反向代理或隧道提供远端访问')
  const port = Number(options.port ?? process.env.SIXUAN_PORT ?? 4192)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('invalid port')
  const root = resolve(options.root ?? process.env.SIXUAN_ROOT ?? join(app, local ? '.local' : '.remote'))
  const dist = resolve(app, 'dist')
  if ([dist, resolve(app, 'public')].some((p) => root.toLowerCase().startsWith(p.toLowerCase())))
    throw Error('数据目录必须在静态目录外')
  if (existsSync(join(root, 'archive.sqlite')) || existsSync(join(root, 'admin-password.txt')))
    throw Error('不可使用旧版数据目录作为新站数据目录')
  const mediaDir = join(root, 'private-media'),
    mailDir = join(root, 'outbox')
  for (const dir of [root, mediaDir, mailDir]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const secretPath = join(root, 'local-secret')
  if (!existsSync(secretPath))
    writeFileSync(secretPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  const secret = readFileSync(secretPath, 'utf8').trim()
  if (secret.length < 40) throw Error('缺少有效的环境密钥')
  return {
    root,
    mediaDir,
    mailDir,
    dist,
    secret,
    origin: origin ?? 'http://' + (host === '::1' ? '[::1]' : host) + ':' + port,
    port,
    host,
    local,
    mailMode: 'file',
  }
}

