import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createReadStream, existsSync } from 'node:fs'
import { mkdir, rename, rm, readFile, writeFile, stat, copyFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

export const here = dirname(fileURLToPath(import.meta.url)),
  root = dirname(here),
  app = join(root, 'app')
const tools = join(here, 'tools')
export const tunnelExe = join(tools, 'cloudflared.exe')
const cfHash = '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'
const npmHash = 'asazCodkFdz1ReQzukyzS/DD77uGCIqUFeRG3gtaT8b9UR0ne1m9QOBuMgT72ij1rt7TRrOox4A1WzntMWIuEg=='
async function fileHash(path, kind, format) {
  const hash = createHash(kind)
  for await (const part of createReadStream(path)) hash.update(part)
  return hash.digest(format)
}
async function verified(path, url, hash, signal) {
  const [kind, format] = hash === cfHash ? ['sha256', 'hex'] : ['sha512', 'base64']
  if (existsSync(path)) {
    if ((await fileHash(path, kind, format)) !== hash)
      throw Error('工具校验失败，未执行。请检查并移走 ' + path + '，然后重新启动。')
    return
  }
  await mkdir(tools, { recursive: true })
  const temp = path + '.' + randomUUID() + '.part'
  try {
    const res = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]) })
    if (!res.ok || !res.url.startsWith('https://') || Number(res.headers.get('content-length')) > 100000000)
      throw Error()
    const bytes = Buffer.from(await res.arrayBuffer())
    if (createHash(kind).update(bytes).digest(format) !== hash) throw Error()
    await writeFile(temp, bytes, { flag: 'wx' })
    await rename(temp, path)
  } catch {
    throw Error('下载或完整性验证失败。请检查网络及官方源 ' + new URL(url).hostname)
  } finally {
    await rm(temp, { force: true })
  }
}
export async function getTunnel(signal) {
  await verified(
    tunnelExe,
    'https://github.com/cloudflare/cloudflared/releases/download/2026.12.2/cloudflared-windows-amd64.exe',
    cfHash,
    signal,
  )
  return tunnelExe
}
async function exec(cmd, args, signal, cwd) {
  const child = spawn(cmd, args, {
    windowsHide: true,
    cwd,
    signal,
    stdio: 'ignore',
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      NPM_CONFIG_IGNORE_SCRIPTS: 'true',
      NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    },
  })
  const [exit] = await once(child, 'exit')
  if (exit !== 0) throw Error('依赖准备失败，请检查 npm 官方源和磁盘空间。')
}
export async function dependencies(signal, log = console.log) {
  const required = ['package.json', 'package-lock.json', 'server/index.mjs', 'dist/index.html']
  for (const path of required) if (!existsSync(join(app, path))) throw Error('项目缺少 app/' + path)
  const html = await readFile(join(app, 'dist/index.html'), 'utf8')
  const assets = [...html.matchAll(/(?:href|src)="\/(assets\/[\w.-]+)"/g)].map((m) => m[1])
  if (
    !assets.some((f) => f.endsWith('.js')) ||
    !assets.some((f) => f.endsWith('.css')) ||
    assets.some((f) => !existsSync(join(app, 'dist', f)))
  )
    throw Error('前端文件不完整，请先在 app 目录构建。')
  const req = createRequire(join(app, 'package.json'))
  const check = () => {
    try {
      for (const name of ['otpauth', 'sharp']) req.resolve(name)
      return true
    } catch {
      return false
    }
  }
  if (!check()) {
    if (existsSync(join(app, 'node_modules')) && (await stat(join(app, 'node_modules'))).isDirectory())
      throw Error('已有依赖不完整，请退出其他实例后在 app 目录执行 npm ci。')
    log('首次启动，正在准备锁定版本的运行依赖…')
    const file = join(tools, 'npm-11.11.1.tgz')
    await verified(file, 'https://registry.npmjs.org/npm/-/npm-11.11.1.tgz', npmHash, signal)
    const temp = join(tools, 'npm-' + randomUUID())
    await mkdir(temp)
    try {
      await exec(
        join(process.env.SystemRoot, 'System32', 'tar.exe'),
        ['-xzf', file, '-C', temp],
        signal,
        tools,
      )
      const staging = join(temp, 'install')
      await mkdir(staging)
      for (const f of ['package.json', 'package-lock.json']) await copyFile(join(app, f), join(staging, f))
      await exec(
        process.execPath,
        [
          join(temp, 'package/bin/npm-cli.js'),
          'ci',
          '--omit=dev',
          '--include=optional',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--registry=https://registry.npmjs.org/',
          '--fetch-retries=1',
          '--fetch-timeout=35000',
        ],
        signal,
        staging,
      )
      signal.throwIfAborted()
      if (!existsSync(join(app, 'node_modules')))
        await rename(join(staging, 'node_modules'), join(app, 'node_modules'))
    } finally {
      await rm(temp, { recursive: true, force: true, maxRetries: 3 })
    }
    if (!check()) throw Error('依赖安装不完整，请检查网络后重试。')
  }
}
if (import.meta.main)
  dependencies(new AbortController().signal).catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
