import { listenTestServer } from '../ops/loopback.mjs'
import { chromium, expect } from 'playwright/test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createSite } from '../server/index.mjs'
import { bookmarkServer } from '../ops/bookmarks.mjs'
import { latestMail } from './identity-fixture.mjs'
import { act, seedPublic } from './site-fixture.mjs'

const output = resolve(import.meta.dirname, '../reports/e2e')
if (!existsSync(resolve(import.meta.dirname, '../dist/index.html'))) throw Error('请先执行 npm run build')
await mkdir(output, { recursive: true })
const root = await mkdtemp(join(tmpdir(), 'sixuan-public-e2e-'))
const { server, db, config } = createSite({ root, port: 0 })
const faults = []
const button = (page, name) => page.getByRole('button', { name, exact: true })
const titles = (page) => page.locator('.work-card .work-title')
const firstAccount = { email: 'reader-1@example.test', name: '测试读者甲', password: randomUUID() }
const secondAccount = { email: 'reader-2@example.test', name: '测试读者乙', password: randomUUID() }

async function capture(page, name) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(
      [...document.images]
        .filter((img) => img.loading !== 'lazy')
        .map((img) => img.decode().catch(() => {})),
    )
  })
  await page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' })
  const overflow = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog[open]')].some(
      (node) => node.scrollWidth > node.clientWidth + 1,
    ),
  )
  expect(overflow, name + ' 出现横向溢出').toBe(false)
}

async function register(page, account) {
  await page.goto('/account/register')
  const form = page.locator('.ac-form')
  for (const [field, value] of Object.entries({ ...account, confirm: account.password })) {
    await form.locator('[name="' + field + '"]').fill(value)
  }
  await form.locator('[name=agree]').check()
  await button(form, '注册').click()
  await expect(button(page, '前往登录')).toBeVisible()
  const { url } = latestMail(config, account.email, 'verify')
  if (new URL(url).origin !== config.origin) throw Error('测试验证地址越界')
  await page.goto(url)
  await button(page, '确认验证邮箱').click()
  await expect(page.getByText(/邮箱已验证/)).toBeVisible()
  await button(page, '前往登录').click()
}

async function login(page, account, next = '/account') {
  const form = page.locator('.ac-form')
  await form.locator('[name=email]').fill(account.email)
  await form.locator('[name=password]').fill(account.password)
  await button(form, '登录').click()
  await page.waitForURL((url) => url.pathname === next)
}

async function browse(page, works) {
  await page.goto('/')
  await expect(titles(page)).toHaveCount(works.length)
  await capture(page, 'catalog')
  const first = works[0]
  await page.keyboard.press('/')
  const search = page.getByRole('searchbox')
  await expect(search).toBeFocused()
  await search.fill('空检索' + randomUUID())
  await expect(page.getByText('没有找到匹配的作品')).toBeVisible()
  await search.fill(first.title)
  const trigger = page.getByRole('link', { name: '查看《' + first.title + '》详情', exact: true })
  await expect(trigger).toBeVisible()
  const previous = page.url()
  await trigger.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveAccessibleName(first.title)
  await expect(dialog).toContainText(first.review)
  await expect(page).toHaveURL(config.origin + '/works/' + first.id)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page).toHaveURL(previous)
  await expect(trigger).toBeFocused()
  await expect(search).toHaveValue(first.title)
  await page.goto('/#library?work=' + first.id)
  await expect(page).toHaveURL(config.origin + '/works/' + first.id)
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(first.title)
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/media\//)
  await button(page, '收藏').click()
  await expect(button(page, '取消收藏')).toBeVisible()
  await page.goto('/saved')
  await expect(titles(page)).toHaveText([first.title])
  await page.goto('/#library?work=unknown-test-work')
  await expect(page.getByText('作品暂不可用')).toBeVisible()
  await button(page, '返回作品库').click()
  await expect(titles(page)).toHaveCount(works.length)
  console.log('✓ 公开目录、旧地址映射、直达刷新、弹层返回、访客收藏及未知作品')
}

async function legacyExport(browser, first, second) {
  const local = bookmarkServer()
  const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: 'block' })
  try {
    await listenTestServer(local)
    const origin = 'http://127.0.0.1:' + local.address().port
    const requests = []
    await context.route('**/*', (route) => {
      const request = route.request()
      requests.push([request.method(), request.url()])
      if (request.method() === 'GET' && request.url() === origin + '/') return route.continue()
      return route.abort()
    })
    const old = await context.newPage()
    const response = await old.goto(origin)
    expect(response.headers()['content-security-policy']).toContain("connect-src 'none'")
    await button(old, '导出收藏文件').click()
    await expect(old.getByText(/没有找到收藏/)).toBeVisible()
    const stored = JSON.stringify([first.id, second.id, second.id, 'missing-work', null, '无效 编号'])
    await old.evaluate((value) => {
      localStorage.setItem('sixuan-bookmarks', value)
      localStorage.setItem('private-test', 'never-export-this')
    }, stored)
    const pending = old.waitForEvent('download')
    await button(old, '导出收藏文件').click()
    const download = await pending
    const stream = await download.createReadStream()
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    const buffer = Buffer.concat(chunks)
    expect(JSON.parse(buffer.toString('utf8'))).toEqual({ ids: [first.id, second.id, 'missing-work'] })
    expect(await old.evaluate(() => localStorage.getItem('sixuan-bookmarks'))).toBe(stored)
    expect(requests).toEqual([['GET', origin + '/']])
    console.log('✓ 隔离旧站端口，显式导出仅含去重编号的文件，未发送收藏且原记录不变')
    return { name: download.suggestedFilename(), mimeType: 'application/json', buffer }
  } finally {
    await context.close()
    await new Promise((done) => {
      local.close(done)
      local.closeAllConnections()
    })
  }
}

async function imports(page, first, second, exported) {
  await page.goto('/saved')
  await expect(page.getByText('还没有收藏作品')).toBeVisible()
  const dialog = page.getByRole('dialog')
  const merge = page.getByRole('button', { name: /合并本机收藏/ })
  await merge.click()
  await expect(dialog).toContainText('新增 1 部')
  await button(dialog, '取消').click()
  await expect(page.getByText('还没有收藏作品')).toBeVisible()
  await merge.click()
  await button(dialog, '确认导入').click()
  await expect(titles(page)).toHaveText([first.title])
  const file = page.getByLabel('选择收藏文件')
  const upload = (value) =>
    file.setInputFiles({
      name: 'favorites.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(value)),
    })
  const ids = [first.id, second.id, second.id, 'missing-work']
  await file.setInputFiles(exported)
  await expect(dialog).toContainText('新增 1 部，重复 1 部，无效 1 部')
  await button(dialog, '确认导入').click()
  await expect(titles(page)).toHaveCount(2)
  await upload(ids)
  await expect(dialog).toContainText('新增 0 部，重复 3 部，无效 1 部')
  await expect(button(dialog, '确认导入')).toBeDisabled()
  await button(dialog, '取消').click()
  await upload({ unrelated: 'ignore' })
  await expect(page.getByText(/没有有效的作品编号/)).toBeVisible()
  await expect(titles(page)).toHaveCount(2)
  console.log('✓ 合并需确认，取消不变，文件导入校验、重复导入及无效作品')
}

async function library(page, works) {
  await page.goto('/')
  const hero = page.locator('.spotlight')
  const feature = works.filter((w) => w.featured).sort((a, b) => a.year - b.year)
  await expect(hero).toHaveClass(/no-banner/)
  await expect(hero.locator('h1')).toHaveText(feature[0].title)
  await button(hero, '播放轮播').click()
  await button(hero, '暂停轮播').click()
  await button(hero, '下一部精选').click()
  await expect(hero.locator('h1')).toHaveText(feature[1].title)
  await button(hero, '查看详情').press('ArrowLeft')
  await expect(hero.locator('h1')).toHaveText(feature[0].title)
  await button(page, '列表视图').click()
  await expect(page.locator('.card-review')).toHaveCount(3)
  await button(page, '网格视图').click()

  for (const [code, label, compare] of [
    ['highest', '评分最高', (a, b) => b.score - a.score],
    ['lowest', '评分最低', (a, b) => a.score - b.score],
    ['oldest', '发行最早', (a, b) => a.year - b.year],
    ['newest', '发行最新', (a, b) => b.year - a.year],
    ['title', '名称排序', (a, b) => (a.title < b.title ? -1 : 1)],
    ['recent', '最近收录', () => 0],
  ]) {
    await page.locator('.drop > button').click()
    await button(page.locator('.choices'), label).click()
    await expect(titles(page), code).toHaveText([...works].sort(compare).map((w) => w.title))
  }
  await page.goto('/?limit=2')
  await expect(titles(page)).toHaveCount(2)
  await button(page, '下一页').click()
  await expect(titles(page)).toHaveText([works[2].title])
  await button(page, '游戏').click()
  expect(new URL(page.url()).searchParams.has('page')).toBe(false)
  await button(page, '筛选').click()
  const dialog = page.getByRole('dialog')
  for (const filter of ['90–100', '2021', '冒险']) await button(dialog, filter).click()
  await button(dialog, '确认筛选').click()
  await page.getByRole('searchbox').fill('Ｔｅｓｔ １ 试验')
  await expect(titles(page)).toHaveText(['林间试验'])
  await page.getByRole('link', { name: '排行榜', exact: true }).click()
  await expect(page.locator('.works .score')).toHaveText(['95', '92', '92'])
  await expect(page.locator('.work-card .rank')).toHaveText(['01', '02', '03'])
  await page.getByRole('link', { name: '专题', exact: true }).click()
  await expect(page.locator('.topic')).toHaveCount(3)
  await page.getByText('未来的记忆', { exact: true }).click()
  await expect(titles(page)).toHaveText(['潮汐试验'])
  await page.getByRole('link', { name: '评分标准', exact: true }).click()
  await expect(page.locator('.grade-rows > div')).toHaveCount(5)
  await button(page, '切换深色模式').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await button(page, '切换浅色模式').click()

  await page.route('**/api/works', (route) => route.abort('internetdisconnected'), { times: 1 })
  await page.goto('/')
  await expect(button(page, '重新载入')).toBeVisible()
  await button(page, '重新载入').click()
  await expect(titles(page)).toHaveCount(3)
  await page.route('**/media/**', (route) => route.abort('failed'))
  await page.reload()
  await expect(page.locator('.work-card .no-image')).toHaveCount(3)
  await page.unroute('**/media/**')
  console.log('✓ 轮播和无横幅回退、六种排序、分页与组合检索、榜单专题、评分说明、断网重试和图片回退')
}

async function verifyWithdrawal(phone, desktop, item, fixture) {
  await desktop.clock.install()
  await desktop.goto('/topics/journey')
  await expect(titles(desktop)).toHaveText([item.title])
  await phone.bringToFront()
  await phone.clock.install()
  await phone.reload()
  await expect(titles(phone)).toHaveText([item.title])
  await act(
    fixture.reviewer,
    fixture.works.find((entry) => entry.id === item.id),
    'offline',
  )
  for (const path of ['/works/' + item.id, '/api/works/' + item.id, item.cover, item.coverArt.thumb]) {
    expect((await phone.request.get(path)).status(), path).toBe(404)
  }
  const sitemap = await (await phone.request.get('/sitemap.xml')).text()
  expect(sitemap).not.toContain(item.id)
  await phone.clock.fastForward(31_000)
  await expect(phone.getByText('作品暂不可用')).toBeVisible()
  await expect(phone.locator('body')).not.toContainText(item.title)
  await expect(phone.locator('.work-card')).toHaveCount(0)
  await button(phone, '移除收藏').click()
  await expect(phone.getByText('还没有收藏作品')).toBeVisible()
  await desktop.bringToFront()
  await desktop.clock.fastForward(31_000)
  await desktop.waitForURL(config.origin + '/topics')
  await expect(desktop.locator('.topic')).toHaveCount(2)
  await desktop.goto('/#library?work=' + item.id)
  await expect(desktop.getByText('作品暂不可用')).toBeVisible()
  console.log('✓ 撤回后旧详情及图片均不可读，收藏仅显示可移除占位，专题与站点地图不残留')
  await phone.bringToFront()
  const { csrf } = await (await phone.request.get('/api/session')).json()
  const revoked = await phone.request.post('/api/account/logout-all', {
    headers: { 'X-CSRF-Token': csrf, Origin: config.origin },
    data: {},
  })
  expect(revoked.ok()).toBe(true)
  await phone.clock.fastForward(31_000)
  await expect(phone.getByText(/登录已失效/)).toBeVisible()
  await button(phone, '重新登录').click()
  await phone.waitForURL(
    (url) => url.pathname === '/account/login' && url.searchParams.get('next') === '/saved',
  )
  await login(phone, firstAccount, '/saved')
  await expect(phone.getByText('账号收藏')).toBeVisible()
  console.log('✓ 会话撤销后清除账号视图，并支持重新登录返回原页')
}

async function run(browser, base) {
  async function openPage(width, height) {
    const context = await browser.newContext({
      baseURL: base,
      viewport: { width, height },
      isMobile: width === 360,
      hasTouch: width === 360,
      reducedMotion: 'reduce',
      locale: 'zh-CN',
      serviceWorkers: 'block',
    })
    // This suite uses the actual isolated origin and never queries outside services.
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin === base) return route.continue()
      faults.push('站外请求 ' + url.hostname)
      return route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => faults.push(error.message))
    page.on('response', (response) => {
      if (response.status() >= 500) faults.push(response.status() + ' ' + new URL(response.url()).pathname)
    })
    return page
  }
  const desktop = await openPage(1440, 950)
  const phone = await openPage(360, 800)
  for (const page of [desktop, phone]) {
    await page.goto('/')
    await expect(page.getByText('暂无公开作品')).toBeVisible()
    await expect(page.locator('.spotlight')).toHaveCount(0)
    await capture(page, page === desktop ? 'empty' : 'empty-360')
  }
  console.log('✓ 全新站点不展示未审核作品，360px 无横向溢出')
  const fixture = await seedPublic(base, config, db)
  const { works } = await (await desktop.request.get('/api/works')).json()
  expect(works.length).toBe(3)
  const [first, second] = works
  const exported = await legacyExport(browser, first, second)
  await library(desktop, works)
  await browse(desktop, works)
  await register(desktop, firstAccount)
  await login(desktop, firstAccount)
  await imports(desktop, first, second, exported)

  await phone.reload()
  await expect(titles(phone)).toHaveCount(3)
  await capture(phone, 'catalog-360')
  await phone.getByRole('link', { name: '查看《' + first.title + '》详情', exact: true }).click()
  await expect(phone.getByRole('dialog')).toHaveAccessibleName(first.title)
  await capture(phone, 'detail-360')
  await button(phone, '关闭').click()
  await phone.goto('/account/security')
  await phone.waitForURL((url) => url.pathname === '/account/login')
  await login(phone, firstAccount, '/account/security')
  await phone.goto('/saved')
  await expect(titles(phone)).toHaveCount(2)
  await capture(phone, 'saved-360')
  const card = phone.locator('.work-card').filter({ has: phone.getByText(first.title, { exact: true }) })
  await button(card, '取消收藏').click()
  await expect(titles(phone)).toHaveText([second.title])
  await desktop.reload()
  await expect(titles(desktop)).toHaveText([second.title])
  await desktop.goto('/admin')
  await expect(desktop.getByText('当前账号没有管理权限')).toBeVisible()
  await desktop.goto('/account')
  await button(desktop, '退出登录').click()
  await desktop.waitForURL(base + '/')
  await desktop.goto('/saved')
  await expect(titles(desktop)).toHaveText([first.title])
  await register(desktop, secondAccount)
  await login(desktop, secondAccount)
  await desktop.goto('/saved')
  await expect(desktop.getByText('还没有收藏作品')).toBeVisible()
  await expect(titles(desktop)).toHaveCount(0)
  await phone.reload()
  await expect(titles(phone)).toHaveText([second.title])
  console.log('✓ 同一账号双设备同步、登录回跳、角色限制、退出恢复游客数据及换号隔离')
  await verifyWithdrawal(phone, desktop, second, fixture)
  expect(faults).toEqual([])
}

let browser
try {
  await listenTestServer(server)
  const base = 'http://127.0.0.1:' + server.address().port
  if (config.root !== root || config.origin !== base || !config.local) throw Error('测试环境隔离检查失败')
  browser = await chromium.launch({
    headless: true,
    channel: process.platform === 'win32' ? 'msedge' : undefined,
  })
  await run(browser, base)
  console.log('截图目录', output)
} finally {
  try {
    await browser?.close()
  } finally {
    await new Promise((done) => {
      server.close(done)
      server.closeAllConnections()
    })
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
