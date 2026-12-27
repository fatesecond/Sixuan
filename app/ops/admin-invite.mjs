import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { configuration } from '../server/config.mjs'
import { openDatabase } from '../server/database.mjs'
import { inviteAdmins } from '../server/identity-store.mjs'

const { values } = parseArgs({
  options: {
    first: { type: 'string' },
    second: { type: 'string' },
    root: { type: 'string' },
    reissue: { type: 'boolean' },
  },
})
if (!values.first || !values.second) {
  console.error(
    '用法 npm run invite -- --first <编辑管理员邮箱> --second <审核管理员邮箱> [--root <本地目录>] [--reissue]',
  )
  process.exitCode = 1
} else {
  const config = configuration(values.root ? { root: resolve(values.root) } : {})
  const db = openDatabase(config.root)
  try {
    const count = inviteAdmins(db, config, [values.first, values.second], values.reissue)
    console.info(`已生成 ${count} 份管理员邀请，24 小时内有效。请在本机模拟信箱查看。`)
    console.info(config.mailDir)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    db.close()
  }
}
