import { listenTestServer } from '../ops/loopback.mjs'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { createSite } from '../server/index.mjs'
import { bootstrapAdmins } from './identity-fixture.mjs'

// Run after npm run build. The report contains only synthetic site data.
// The disposable database, authentication material and browser state stay private.
const folder = resolve(import.meta.dirname, '../reports/admin-ui')
assert.ok(existsSync(resolve(import.meta.dirname, '../dist/index.html')), '请先构建站点')
const root = mkdtempSync(join(tmpdir(), 'sixuan-admin-ui-'))
const { server, config, db } = createSite({ root, port: 0 })
const result = { startedAt: new Date().toISOString(), checks: [], browser: 'msedge', passed: false }
const problems = []
let browser
function ok(label) {
  console.log('✓', label)
  result.checks.push(label)
}
function button(page, name) {
  return page.getByRole('button', { name, exact: true })
}
async function click(page, name) {
  await button(page, name).click()
}
async function snap(page, name) {
  await page.evaluate(async () => {
    await document.fonts.ready
    window.scrollTo(0, 0)
  })
  await page.locator('img[loading=lazy]').evaluateAll((images) =>
    Promise.all(
      images.map((img) => {
        img.loading = 'eager'
        return img.decode().catch(() => null)
      }),
    ),
  )
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  assert.ok(overflow <= 0, name + ' 页面出现横向溢出')
  await page.screenshot({ path: join(folder, name + '.png'), fullPage: true, animations: 'disabled' })
}
async function act(page, name, reason, confirm = true) {
  await click(page, name)
  const dialog = page.getByRole('dialog', { name, exact: true })
  await dialog.locator('textarea').fill(reason)
  if (confirm) await dialog.getByRole('checkbox').check()
  await click(dialog, '确认' + name)
  await dialog.waitFor({ state: 'hidden' })
}
async function artwork(width, height) {
  // Procedural geometric test card. No source media is ever downloaded.
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' +
    width +
    '" height="' +
    height +
    '" viewBox="0 0 740 960" preserveAspectRatio="xMidYMid slice">' +
    '<rect width="740" height="960" fill="#e7d7b3"/><circle cx="414" cy="406" r="206" fill="#ba4325"/>' +
    '<path d="M0 475 Q131 404 228 464 T462 500 T740 366 V960 H0Z" fill="#264547"/>' +
    '<path d="M0 564 Q250 521 376 642 T740 529 V960 H0Z" fill="#12262e"/></svg>'
  return sharp(Buffer.from(svg)).png().toBuffer()
}
async function upload(page, label, buffer) {
  const type = label === '封面' ? 'cover' : 'backdrop'
  await page
    .getByLabel('选择' + label + '文件', { exact: true })
    .setInputFiles({ name: type + '.png', mimeType: 'image/png', buffer })
  await click(page, '登记' + label + '授权')
  const dialog = page.getByRole('dialog', { name: '登记图片授权' })
  await dialog.getByLabel('权利人').fill('本地测试组')
  await dialog.getByLabel('图片署名').fill('几何图形 · 本地验证')
  await dialog.getByLabel('授权凭据').fill('test-local-' + type)
  await dialog.getByLabel('授权地域').fill('仅本机隔离验收')
  for (const permission of ['凭据明确授予永久使用权', '公开展示', '复制及存储', '裁剪与缩放', '缓存分发']) {
    const field = dialog.getByLabel(permission)
    assert.equal(await field.isChecked(), false)
    await field.check()
  }
  await click(dialog, '保存授权')
  await dialog.waitFor({ state: 'hidden' })
}

try {
  assert.equal(config.local, true)
  assert.equal(config.root, root)
  await listenTestServer(server)
  const base = 'http://127.0.0.1:' + server.address().port
  const [editor, reviewer] = await bootstrapAdmins(base, config, db)
  mkdirSync(folder, { recursive: true })
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  const desktop = { width: 1366, height: 900 }
  const mobile = { width: 360, height: 800 }
  async function open(account, route, viewport = desktop) {
    const context = await browser.newContext({ viewport, locale: 'zh-CN' })
    const [name, value] = account.cookie.split('=')
    await context.addCookies([{ url: base, name, value, httpOnly: true, sameSite: 'Strict' }])
    await context.route('**/*', (route) =>
      new URL(route.request().url()).origin === base ? route.continue() : route.abort(),
    )
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', (error) => problems.push(error.message.slice(0, 120)))
    await page.goto(base + route)
    return page
  }
  const page = await open(editor, '/admin')
  await click(page, '新增作品')
  const title = '潮汐之间'
  await page.getByLabel('作品名称', { exact: true }).fill(title)
  await page.getByLabel('原名', { exact: true }).fill('Between Tides')
  await page.getByLabel('创作者', { exact: true }).fill('本地测试组')
  await page.getByLabel('发行年份', { exact: true }).fill('2026')
  await page.getByLabel('评分', { exact: true }).fill('87')
  await page
    .getByLabel('简评', { exact: true })
    .fill('山的轮廓沿海面移动，退潮后的沙滩把画面的光留在了最后。')
  await page.getByLabel('标签', { exact: true }).fill('自然、短片、自然')
  await page.getByLabel('已逐项复核').check()
  await page.getByLabel('在首页精选中展示').check()
  await page.getByLabel('精选顺序', { exact: true }).fill('3')
  await upload(page, '封面', await artwork(740, 960))
  await upload(page, '横幅', await artwork(1680, 600))
  await click(page, '调整裁剪')
  await page.getByRole('slider').first().press('ArrowRight')
  await click(page, '应用裁剪')
  await snap(page, '01-editor')
  await page.setViewportSize(mobile)
  await snap(page, '02-editor-360')
  await click(page, '保存草稿')
  await button(page, '编辑草稿').waitFor()
  const path = new URL(page.url()).pathname
  assert.match(path, /^\/admin\/work\/[a-f0-9-]{36}$/)
  const id = path.split('/').at(-1)
  const publicVersion = () => fetch(base + '/api/works/' + id)
  const privateVersion = async () =>
    (await (await fetch(base + '/api/admin/works/' + id, { headers: editor.headers })).json()).entry.version
  const first = await privateVersion()
  assert.deepEqual(first.data.tags, ['自然', '短片'])
  assert.equal(first.data.coverArt.zoom, 1.01)
  assert.equal(first.data.featureOrder, 3)
  assert.equal((await publicVersion()).status, 404)
  ok('双图上传、逐项登记、封面裁剪、精选顺序和未发布隔离')
  await page.setViewportSize(desktop)
  const stale = await open(editor, path)
  await click(stale, '编辑草稿')
  await stale.getByLabel('评分', { exact: true }).fill('91')
  await click(page, '编辑草稿')
  await page.getByLabel('评分', { exact: true }).fill('89')
  await page.getByLabel('已逐项复核').check()
  await click(page, '保存草稿')
  await button(page, '提交审核').waitFor()
  await click(stale, '保存草稿')
  await stale.getByText('服务器已有更新', { exact: true }).waitFor()
  assert.equal(await stale.getByLabel('评分', { exact: true }).inputValue(), '91')
  assert.equal((await privateVersion()).data.score, 89)
  await snap(stale, '03-version-conflict')
  await stale.context().close()
  ok('并发修订展示版本差异，服务器保留首次写入，后提交的输入未丢失')
  await act(page, '提交审核', '首版送审，已核对图片来源及署名。')
  await button(page, '撤回审核').waitFor()
  assert.equal(await button(page, '审核通过').count(), 0)
  assert.equal((await publicVersion()).status, 404)
  const review = await open(reviewer, '/admin/review', mobile)
  await click(review, '查看《' + title + '》')
  await button(review, '审核通过').waitFor()
  await snap(review, '04-review-360')
  await review.setViewportSize(desktop)
  await snap(review, '05-review')
  await act(review, '审核通过', '核对通过')
  await button(review, '发布').waitFor()
  assert.equal((await publicVersion()).status, 404)
  await act(review, '发布', '首版发布')
  await button(review, '下线当前作品').waitFor()
  const live = await publicVersion()
  assert.equal(live.status, 200)
  const { work } = await live.json()
  assert.equal(work.score, 89)
  assert.equal(work.featured, true)
  assert.equal((await fetch(base + work.cover)).status, 200)
  assert.equal((await fetch(base + work.backdrop)).status, 200)
  assert.equal(JSON.stringify(work).includes('test-local-'), false)
  ok('独立管理员审核后单独发布，公开衍生图可读且不返回授权凭据')
  await review.goto(base + '/admin')
  await button(review, '查看《' + title + '》').waitFor()
  await snap(review, '06-desk')
  const complaint = await fetch(base + '/api/complaints', {
    method: 'POST',
    headers: { origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ workId: id, contact: 'case@example.test', message: '仅用于测试的授权复核申请' }),
  })
  assert.equal(complaint.status, 201)
  await click(review, '投诉处理')
  await click(review, '核查作品')
  await click(review, '下线当前作品')
  const dialog = review.getByRole('dialog', { name: '下线', exact: true })
  await dialog.locator('textarea').fill('对授权范围进一步复核')
  await dialog.getByRole('checkbox').check()
  await click(dialog, '确认下线')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal((await publicVersion()).status, 404)
  assert.equal((await fetch(base + work.cover)).status, 404)
  assert.equal((await fetch(base + work.backdrop)).status, 404)
  await click(review, '投诉处理')
  await click(review, '登记处理结果')
  await review.getByLabel('处理结果与通知记录').fill('已下线待复核，已登记测试回复。')
  await click(review, '确认处理')
  await review.getByText('没有待处理投诉').waitFor()
  await click(review, '审计记录')
  await review.locator('details.am-log').first().waitFor()
  assert.equal(problems.length, 0, '后台出现浏览器运行异常')
  ok('投诉登记、下线后原图址和详情均不可读，处理记录入审计')
  result.passed = true
} finally {
  if (browser) await browser.close()
  if (server.listening) {
    server.close()
    server.closeAllConnections()
    await once(server, 'close')
  }
  if (existsSync(folder))
    writeFileSync(
      join(folder, 'checks.json'),
      JSON.stringify({ ...result, endedAt: new Date().toISOString() }, null, 2) + '\n',
    )
  assert.equal(dirname(resolve(root)), resolve(tmpdir()))
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
