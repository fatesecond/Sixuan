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
    console.log('私选 · ' + (config.local ? '本机模式 ' : '远端模式 ') + config.origin +
      '\n后端监听 ' + config.host + ':' + config.port +
      '\n邮件链接仅写入本机文件，须由管理员核对收件人后私下转交。目录 ' + config.mailDir +
      (config.local ? '' : '\n请让 HTTPS 代理保留公网 Host，且不要缓存 API。转发头不会用于识别客户端 IP，限流按代理连接地址累计。')),
  )
  const stop = () => server.close()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
