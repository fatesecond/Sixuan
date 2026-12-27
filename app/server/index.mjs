import { buildHttp } from './http.mjs'
import { mediaRoutes } from './media.mjs'
import { adminRoutes } from './workflow.mjs'
import { maintain } from './maintenance.mjs'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { resolve } from 'node:path'

export function createSite(options = {}) {
  const site = buildHttp(options, async (ctx) => (await mediaRoutes(ctx)) || (await adminRoutes(ctx)))
  const job = () => {
    try {
      maintain(site.db, site.config)
    } catch {
      console.error('维护检查失败，请检查数据库和磁盘状态')
    }
  }
  const handle = setInterval(job, 30000)
  handle.unref()
  site.server.once('listening', job)
  site.server.once('close', () => clearInterval(handle))
  return site
}
if (import.meta.main ?? resolve(process.argv[1] || '') === import.meta.filename) {
  const { server, config } = createSite()
  if (!existsSync(join(config.dist, 'index.html'))) throw Error('请先运行 npm run build')
  server.listen(config.port, config.host, () =>
    console.log('私选 · 本地隔离环境 ' + config.origin + '\n模拟邮件仅保存在 ' + config.mailDir),
  )
  const stop = () => server.close()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
