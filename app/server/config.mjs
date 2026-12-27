import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
const app = fileURLToPath(new URL('..', import.meta.url))

// This entrypoint deliberately has no network-facing runtime profile.
export function configuration(options = {}) {
  if (
    (process.env.APP_ENV || 'local') !== 'local' ||
    (process.env.NODE_ENV === 'production' && process.env.PUBLIC_ORIGIN)
  )
    throw Error('此构建仅用于本机隔离环境')
  const port = Number(options.port ?? process.env.SIXUAN_PORT ?? 4192)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('invalid port')
  const root = resolve(options.root ?? process.env.SIXUAN_ROOT ?? join(app, '.local'))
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
    origin: 'http://127.0.0.1:' + port,
    port,
    host: '127.0.0.1',
    local: true,
  }
}

