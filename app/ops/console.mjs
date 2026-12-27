import { createInterface } from 'node:readline/promises'
import { spawn } from 'node:child_process'
import { resolve, join, dirname, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readdirSync, readFileSync, existsSync, lstatSync, realpathSync } from 'node:fs'
import { once } from 'node:events'
import { createSite } from '../server/index.mjs'
import { inviteAdmins } from '../server/identity-store.mjs'
import { openDatabase } from '../server/database.mjs'
import { configuration } from '../server/config.mjs'
import { migrate } from './migrate.mjs'
const terminal = createInterface({ input: process.stdin, output: process.stdout })
const app = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const packaged = existsSync(join(app, 'runtime', 'node.exe'))
const bundle = packaged ? dirname(app) : app
const options = packaged ? { root: join(bundle, 'CrossData'), port: 4193 } : {}
const workingRoot = options.root || resolve(process.env.SIXUAN_ROOT || join(app, '.local'))
let config
const mode = process.argv[2] || 'start'
const say = console.log

function privatePath(path) {
  return /(?:^|[\\/])(?:UserData|LocalData|CrossData|uploads|private-media|\.archive|\.local)(?:[\\/]|$)|\.(?:db|sqlite)(?:-wal|-shm)?(?:[\\/]|$)|admin-password/i.test(
    path,
  )
}

function contains(parent, child) {
  const diff = relative(parent, child)
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep)
}

// Never walk an installation tree. Probe only the two supported seed layouts.
function locateSeed(directory) {
  const path = resolve(directory)
  if (/^[\\/]{2}/.test(path) || privatePath(path))
    throw Error('请选择本机解压的初始种子根目录，不能选择私人数据目录。')
  const folder = lstatSync(path, { throwIfNoEntry: false })
  if (!folder) return
  if (
    !folder.isDirectory() ||
    folder.isSymbolicLink() ||
    relative(path, realpathSync.native(path)) !== ''
  ) {
    throw Error('种子必须是本机普通文件夹，请勿使用文件链接或目录联接。')
  }
  if (contains(path, workingRoot)) throw Error('试迁目标目录必须位于种子目录之外。')
  for (const parts of [
    ['data', 'works.json'],
    ['app', 'data', 'works.json'],
  ]) {
    let file = path
    for (const part of parts) {
      file = join(file, part)
      const entry = lstatSync(file, { throwIfNoEntry: false })
      if (!entry) break
      if (entry.isSymbolicLink()) throw Error('种子路径不能包含文件链接或目录联接。')
      if (part === 'works.json' && entry.isFile()) return path
    }
  }
}

function report(result) {
  say(
    '作品',
    result.works,
    '找到静态图',
    result.media,
    '静态图缺失',
    result.missingStatic,
    '待补引用合计',
    result.missing,
  )
  if (result.applied) {
    say(
      '新增草稿',
      result.inserted,
      '跳过重复',
      result.skipped,
      '本次登记',
      result.registered,
      '异常',
      result.invalid,
    )
    say('当前公开作品', result.publicCount)
  } else say('预检异常', result.invalid)
  for (const [label, entries] of [
    ['冲突', result.conflicts],
    ['差异', result.errors],
    ['同名同年但编号不同，请人工复核', result.duplicates || []],
  ]) {
    for (const entry of entries) say(label, typeof entry === 'string' ? entry : JSON.stringify(entry))
  }
}

async function importDrafts() {
  say('私选 v1.2 · 跨电脑试迁。请先退出本机评审站。')
  say('仅使用初始种子和随包的《潜水员戴夫》增量，不访问旧电脑私人目录，不联网补图。')
  say('本机目标', workingRoot)
  const candidates = [join(dirname(bundle), 'Sixuan-Seed54'), join(bundle, 'Sixuan-Seed54')]
  let automatic
  for (const path of candidates) {
    automatic = locateSeed(path) || locateSeed(join(path, 'Sixuan-Seed54'))
    if (automatic) break
  }
  if (automatic) say('已找到种子', automatic)
  else say('未找到同级种子。可输入含 data/works.json 或 app/data/works.json 的初始目录。')
  const input = (
    await terminal.question(
      automatic
        ? '回车预检此种子，或输入其他种子根目录，Q 取消 > '
        : '输入种子根目录，回车仅预检单条增量，Q 取消 > ',
    )
  )
    .trim()
    .replace(/^"|"$/g, '')
  if (input.toUpperCase() === 'Q') return
  const source = input ? locateSeed(input) : automatic
  if (input && !source) throw Error('指定目录内找不到初始种子，请核实路径后重试。')
  const root = workingRoot
  const preview = await migrate({ source, root, apply: false })
  report(preview)
  if (preview.mode === 'mismatch' || (source && preview.mode !== 'full')) {
    throw Error('种子与标准包不符，已停止。请核对差异清单。')
  }
  const single = preview.mode === 'minimal'
  if (single) say('未提供种子。只导入《潜水员戴夫》，3 个历史图片引用待补。')
  else say('完整基线为 55 部作品、7 类、游戏 11 部、精选 5 部、横幅 4 张、静态图 58 张和 3 个待补引用。')
  if (preview.missingStatic) say('静态图片不齐，缺失素材将标记为待补。')
  const answer = await terminal.question(
    single
      ? '确认仅导入单条非公开草稿？输入 ONE 继续，其他输入取消 > '
      : '确认导入非公开草稿？输入 YES 继续，其他输入取消 > ',
  )
  if (answer.trim() !== (single ? 'ONE' : 'YES')) return say('已取消导入。')
  const result = await migrate({ source, root, apply: true, expectedSnapshot: preview.snapshot })
  report(result)
  if (
    !result.applied ||
    result.mode !== preview.mode ||
    result.invalid ||
    result.errors.length ||
    result.conflicts.length
  ) {
    throw Error('存在差异或冲突，请按清单复核。已编辑记录不会回退。')
  }
  if (single) say('单条已验证，54 条基础数据待核对。')
  say('重复导入不会覆盖现有编辑。新迁入的作品仅在后台可见。')
}
function view(place) {
  if (!config.local || process.env.SIXUAN_NO_OPEN === '1') return
  if (process.platform === 'win32') {
    const child = spawn(join(process.env.SystemRoot, 'explorer.exe'), [place], { stdio: 'ignore' })
    child.on('error', () => say('请手动打开本机地址或模拟信箱目录。'))
    child.unref()
  }
}
async function invite(db) {
  const exists = db.prepare("SELECT 1 FROM identity_settings WHERE key='roster'").get()
  say('仅在本机模拟，不发送邮件。两人分别负责编辑与审核发布。两个账号均须使用独立的动态口令验证器。')
  if (exists) say('初始名册已锁定，仅可按原顺序补发尚未使用的邀请。')
  const a = (await terminal.question('编辑管理员邮箱 > ')).trim()
  if (!a) return
  const b = (await terminal.question('审核管理员邮箱 > ')).trim()
  if (!b) return
  if ((await terminal.question('请核对名册。输入 YES 确认 > ')).trim() !== 'YES') return
  const count = inviteAdmins(db, config, [a, b], !!exists)
  say('已生成 ' + count + ' 封本机邀请。使用 M 查看。')
}
async function mailbox() {
  const messages = readdirSync(config.mailDir)
    .filter((n) => n.endsWith('.json'))
    .sort()
    .reverse()
    .slice(0, 20)
    .map((name) => JSON.parse(readFileSync(join(config.mailDir, name), 'utf8')))
  if (!messages.length) return say('信箱暂无邮件。')
  messages.forEach((m, i) =>
    say(i + 1, ' ', m.to?.slice(0, 1) + '***', m.subject, new Date(m.createdAt).toLocaleString('zh-CN')),
  )
  const n = await terminal.question('输入编号打开本机链接，输入 F 打开邮件目录，直接回车返回 > ')
  if (n.trim().toUpperCase() === 'F') return view(config.mailDir)
  const record = messages[Number(n) - 1]
  if (!record?.url) return
  const link = new URL(record.url)
  if (
    link.origin !== config.origin ||
    !/^\/account\/(?:verify|reset|invite)$/.test(link.pathname) ||
    !/^#token=[A-Za-z0-9_-]+$/.test(link.hash)
  )
    throw Error('邮件数据不匹配，无法打开。')
  if (record.expiresAt < Date.now()) throw Error('链接已过期。')
  view(link.href)
}
async function main() {
  if (
    privatePath(bundle) ||
    relative(bundle, realpathSync.native(bundle)) !== '' ||
    /(?:^|[\\/])(?:UserData|LocalData|uploads|private-media|\.archive)(?:[\\/]|$)|\.(?:db|sqlite)(?:-wal|-shm)?(?:[\\/]|$)|admin-password|^[\\/]{2}/i.test(
      workingRoot,
    ) ||
    lstatSync(workingRoot, { throwIfNoEntry: false })?.isSymbolicLink()
  ) {
    throw Error('请将新版单独解压到本机普通目录，不能使用私人数据目录或联接。')
  }
  if (mode === 'import') {
    await importDrafts()
    return
  }
  config = configuration(options)
  if (mode === 'inbox') {
    await mailbox()
    return
  }
  if (mode === 'invite') {
    const db = openDatabase(config.root)
    try {
      await invite(db)
    } finally {
      db.close()
    }
    return
  }
  const { server, db } = createSite(options)
  try {
    server.listen(config.port, config.host)
    await once(server, 'listening')
    say('\n私选 v1.2  ·  本地隔离评审站    ' + config.origin + '/')
    say('本机工作目录', config.root)
    say('资料仅在本机保存。公开目录仅显示通过审核并发布的版本。')
    say('O 首页    A 邀请两名管理员    M 模拟信箱    B 管理台    Q 退出\n')
    view(config.origin + '/')
    while (!terminal.closed) {
      const input = await terminal.question('输入字母并回车 > ')
      try {
        switch (input.trim().toUpperCase()) {
          case 'O':
            view(config.origin + '/')
            break
          case 'B':
            view(config.origin + '/admin')
            break
          case 'A':
            await invite(db)
            break
          case 'M':
            await mailbox()
            break
          case 'Q':
            return
          default:
            say('请输入 O、A、M、B 或 Q')
        }
      } catch (e) {
        say(e.message)
      }
    }
  } finally {
    if (server.listening) server.close()
  }
}
try {
  await main()
} catch (e) {
  console.error(e.code === 'EADDRINUSE' ? '本机端口已在使用，请先退出已有实例。' : e.message)
  process.exitCode = 1
} finally {
  terminal.close()
}

