import { listenTestServer } from '../ops/loopback.mjs'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { migrate } from '../ops/migrate.mjs'
import { createSite } from '../server/index.mjs'
import { bootstrapAdmins } from './identity-fixture.mjs'

// Only the cross-computer importer reads the designated seed and static directories.
// Browser sessions have no access outside this disposable loopback site.
const app = resolve(import.meta.dirname, '..')
// node tests/cross-ui.mjs --source <project or data/works.json>
// Omitting --source exercises only the document's single additional record.
const { values } = parseArgs({ options: { source: { type: 'string' } } })
const source = values.source ? resolve(values.source) : undefined
const report = join(app, 'reports', 'cross-ui', source ? '' : 'minimal')
const id = 'b4e11ae9-830b-4f45-8900-e5e44866f3b3'
const name = '潜水员戴夫'
const tags = ['AVG', 'Windows', 'PC', 'iOS', 'NS', 'Android']
const sizes = [
  ['desktop', { width: 1440, height: 960 }],
  ['mobile', { width: 390, height: 844 }],
]
assert.ok(existsSync(join(app, 'dist', 'index.html')), '请先构建新站')
const temp = realpathSync.native(tmpdir())
const root = mkdtempSync(join(temp, 'sixuan-cross-ui-'))
const checks = {
  passed: false,
  at: new Date().toISOString(),
  screenshots: [],
  externalRequests: 0,
  browserWrites: 0,
}
let site, browser

async function screenshot(page, filename) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(
      [...document.images]
        .filter((img) => img.getBoundingClientRect().top < innerHeight)
        .map(async (img) => {
          img.loading = 'eager'
          await img.decode()
        }),
    )
  })
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    '管理页面水平溢出',
  )
  await page.screenshot({ path: join(report, filename), animations: 'disabled' })
  checks.screenshots.push(filename)
}

async function verifyViewport(base, editor, layout, viewport) {
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport, serviceWorkers: 'block' })
  try {
    const [cookieName, value] = editor.cookie.split('=')
    await ctx.addCookies([{ url: base, name: cookieName, value, httpOnly: true, sameSite: 'Strict' }])
    await ctx.route('**/*', (route) => {
      const req = route.request()
      if (new URL(req.url()).origin !== base) {
        checks.externalRequests++
        return route.abort()
      }
      if (req.method() !== 'GET') {
        checks.browserWrites++
        return route.abort()
      }
      return route.continue()
    })
    const page = await ctx.newPage()
    page.setDefaultTimeout(9000)
    let errors = 0
    page.on('pageerror', () => {
      errors++
    })
    const status = await page.goto(base + '/admin')
    assert.equal(status?.status(), 200)
    const row = page.getByRole('button', { name: '查看《' + name + '》', exact: true })
    await row.waitFor()
    await row.locator('.am-missing-photo').waitFor()
    assert.equal(await row.locator('img').count(), 0)
    await screenshot(page, layout + '-list.png')
    await row.click()
    const missing = page.getByText('封面待补，暂不能送审', { exact: true })
    await missing.waitFor()
    assert.equal(new URL(page.url()).pathname, '/admin/work/' + id)
    const send = page.getByRole('button', { name: '提交审核', exact: true })
    assert.ok(await send.isDisabled(), '无获准封面时不能进入送审操作')
    assert.equal(
      await send.getAttribute('aria-describedby'),
      await missing.locator('..').getAttribute('id'),
    )
    assert.equal(await page.locator('.am-preview img').count(), 0)
    await page.getByText('已标记精选 · 未设置横幅', { exact: true }).waitFor()
    await page.getByText('待补文件 · 封面、缩略图、高清图', { exact: true }).waitFor()
    await screenshot(page, layout + '-detail.png')
    await page.getByRole('button', { name: '预览', exact: true }).click()
    const popup = page.getByRole('dialog', { name: '作品预览', exact: true })
    await popup.waitFor()
    await popup.getByRole('img', { name: '封面待补', exact: true }).waitFor()
    await popup.getByText('DAVE THE DIVER', { exact: true }).waitFor()
    await popup.getByText('不错的模拟经营+水下探索', { exact: true }).waitFor()
    await popup.getByText('已标记精选 · 未设置横幅', { exact: true }).waitFor()
    assert.equal(await popup.locator('img').count(), 0)
    await screenshot(page, layout + '-preview.png')
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'hidden' })
    assert.equal(errors, 0)
  } finally {
    await ctx.close()
  }
}

try {
  mkdirSync(report, { recursive: true })
  const migration = await migrate({ source, root, apply: true })
  assert.ok(migration.applied && !migration.invalid, '输入清单校验未通过，请先核对种子差异')
  checks.verifiedStaticFiles = migration.media
  checks.missingStaticFiles = migration.missingStatic
  checks.reconciled = migration.reconciled
  site = createSite({ root, port: 0 })
  const { server, config, db } = site
  assert.ok(config.local && config.root === root)
  await listenTestServer(server)
  const base = 'http://127.0.0.1:' + server.address().port
  assert.equal(config.origin, base)
  const [editor] = await bootstrapAdmins(base, config, db)
  const get = async (path, status = 200, actor = undefined) => {
    const r = await fetch(base + path, { headers: actor?.headers, redirect: 'error' })
    assert.equal(r.status, status, path)
    return r.json()
  }
  const privatePath = '/api/admin/works/' + id
  await get(privatePath, 401)
  const list = await get('/api/admin/works', 200, editor)
  assert.ok([1, 55].includes(list.total), '应为单条试迁或完整的 55 条试迁')
  assert.equal(list.rows[0].id, id, '应按原位置排序')
  assert.equal(list.counts.draft, list.total)
  assert.equal(list.counts.unpublished, list.total)
  const { entry } = await get(privatePath, 200, editor)
  const { data } = entry.version
  assert.equal(entry.state, 'unpublished')
  assert.equal(entry.version.status, 'draft')
  assert.equal(data.title, name)
  assert.deepEqual(data.tags, tags)
  assert.equal(data.featured, true)
  assert.equal(data.score, 95)
  assert.equal(data.editorialConfirmed, false)
  for (const key of ['cover', 'backdrop', 'coverId', 'backdropId']) assert.equal(data[key], '', key)
  assert.deepEqual([...data.missingMedia].sort(), ['cover', 'hd', 'thumb'])
  browser = await chromium.launch({ channel: 'msedge', headless: true })
  for (const [layout, viewport] of sizes) await verifyViewport(base, editor, layout, viewport)
  const after = await get(privatePath, 200, editor)
  assert.deepEqual(after.entry, entry, '预览不应改动草稿')
  const published = await get('/api/works')
  assert.equal(published.total, 0)
  assert.deepEqual(published.works, [])
  assert.deepEqual(published.featured, [])
  await get('/api/works/' + id, 404)
  const direct = await fetch(base + '/works/' + id, { redirect: 'error' })
  assert.equal(direct.status, 404)
  assert.equal((await direct.text()).includes(name), false)
  assert.equal(checks.externalRequests, 0)
  assert.equal(checks.browserWrites, 0)
  Object.assign(checks, {
    passed: true,
    mode: list.total === 1 ? '单条已验证，54 条基础数据待核对' : '54 条种子及 1 条文档增量',
    drafts: list.total,
    publicWorks: published.total,
    unavailableMedia: data.missingMedia.length,
    guestAdminStatus: 401,
    publicDetailStatus: 404,
    submitDisabled: true,
    draftUnchanged: true,
  })
  console.log(JSON.stringify(checks))
} finally {
  await browser?.close()
  if (site?.server.listening) {
    const closed = once(site.server, 'close')
    site.server.close()
    site.server.closeAllConnections()
    await closed
  } else site?.db.close()
  const target = realpathSync.native(root)
  assert.equal(dirname(target), temp)
  assert.match(basename(target), /^sixuan-cross-ui-[a-zA-Z0-9]{6}$/)
  rmSync(target, { recursive: true, force: true, maxRetries: 3 })
  assert.ok(!existsSync(root))
  writeFileSync(
    join(report, 'checks.json'),
    JSON.stringify({ ...checks, tempRemoved: true }, null, 2) + '\n',
  )
}
