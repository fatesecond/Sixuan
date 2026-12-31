import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve, join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { atomic, audit, fail, openDatabase } from '../server/database.mjs'
import { configuration } from '../server/config.mjs'
import { createIdentity } from '../server/identity.mjs'
import { inviteAdmins } from '../server/identity-store.mjs'
import { latestMail, codeFor } from './identity-fixture.mjs'

const reader = 'reader@example.test'
const managers = ['editor@example.test', 'reviewer@example.test']
const password = () => randomBytes(24).toString('base64url')
const agree = { terms: '1.0', privacy: '1.0' }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sixuan-identity-'))
  const config = configuration({ root })
  const db = openDatabase(root)
  t.after(() => {
    db.close()
    assert.equal(dirname(resolve(root)), resolve(tmpdir()))
    rmSync(root, { recursive: true, force: true })
  })
  const identity = createIdentity(db, config)
  const mail = (address, kind) => latestMail(config, address, kind).token
  function browser() {
    const auth = { cookie: '', csrf: '' }
    async function send(route, body, extra = {}) {
      const url = new URL('/api/' + route, config.origin)
      let result
      const ctx = {
        method: body ? 'POST' : 'GET',
        url,
        path: url.pathname,
        body: body ?? {},
        db,
        config,
        fail,
        requestId: randomUUID(),
        tx: (fn) => atomic(db, fn),
        req: {
          headers: { cookie: auth.cookie, 'x-csrf-token': auth.csrf, ...extra },
          socket: { remoteAddress: '127.0.0.1' },
        },
        res: {
          setHeader(name, value) {
            if (name === 'Set-Cookie') auth.cookie = value.split(';')[0]
          },
        },
        send(data) {
          result = data
          if ('csrf' in data) auth.csrf = data.csrf
        },
        audit(...args) {
          audit(ctx, ...args)
        },
      }
      identity.attach(ctx)
      assert.ok(await identity.handle(ctx))
      return result
    }
    return { auth, send }
  }
  async function activate(email, current) {
    const client = browser()
    const token = mail(email, 'invite')
    const { secret } = await client.send('account/invite/setup', { token })
    const pass = current || password()
    const { user } = await client.send('account/invite/activate', {
      token,
      password: pass,
      otp: codeFor(secret),
      ...agree,
    })
    return { ...client, user, pass, secret, token }
  }
  async function register() {
    const pass = password()
    const client = browser()
    await client.send('account/register', { email: reader, password: pass, ...agree })
    await client.send('account/verify', { token: mail(reader, 'verify') })
    const { user } = await client.send('login', { email: reader, password: pass })
    return { ...client, user, pass }
  }
  return { db, config, browser, mail, activate, register }
}

test('注册须接受协议，邮箱规范化，服务端固定普通用户，未验证仅允许验证和重发', async (t) => {
  const { browser, db, mail } = fixture(t)
  const { send } = browser()
  const details = {
    email: '  Reader@EXAMPLE.Test  ',
    password: password(),
    role: 'admin',
    caps: ['accounts'],
  }
  await assert.rejects(send('account/register', details), { status: 400 })
  await send('account/register', { ...details, ...agree })
  const token = mail(reader, 'verify')
  await send('account/register', { ...details, ...agree, email: reader })
  const row = db.prepare('SELECT * FROM users').get()
  assert.notEqual(row.password_hash, details.password)
  assert.equal(row.email, reader)
  assert.equal(row.status, 'pending')
  assert.equal(row.role, 'user')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1)
  await assert.rejects(send('login', details), { code: 'UNVERIFIED' })
  await send('account/resend', { email: reader })
  await assert.rejects(send('account/verify', { token }), { status: 400 })
  const second = mail(reader, 'verify')
  await send('account/verify', { token: second })
  await assert.rejects(send('account/verify', { token: second }), { status: 400 })
  const { user } = await send('login', details)
  assert.deepEqual(user.caps, [])
  assert.equal(user.role, 'user')
  await assert.rejects(send('account/admin/users'), { status: 403 })
  await assert.rejects(send('account/profile', { name: '新昵称' }, { 'x-csrf-token': '' }), { status: 403 })
  const updated = await send('account/profile', { name: '读者甲', id: 'someone-else', role: 'admin' })
  assert.equal(updated.user.name, '读者甲')
  assert.equal(updated.user.role, 'user')
  const logs = JSON.stringify(db.prepare('SELECT * FROM audit').all())
  for (const value of [reader, token, details.password, second]) assert.ok(!logs.includes(value))
})

test('找回请求统一响应，凭证按用途单用，重置使所有会话立即失效，注销移除身份资料', async (t) => {
  const { browser, register, mail, db } = fixture(t)
  const client = await register()
  const other = browser()
  await other.send('login', { email: reader, password: client.pass })
  const { send } = browser()
  assert.deepEqual(
    await send('account/forgot', { email: reader }),
    await send('account/forgot', { email: 'nobody@example.test' }),
  )
  const token = mail(reader, 'reset')
  const next = password()
  await assert.rejects(send('account/verify', { token }), { status: 400 })
  await send('account/reset', { token, password: next })
  await assert.rejects(send('account/reset', { token, password: next }), { status: 400 })
  assert.equal((await client.send('session')).user, null)
  assert.equal((await other.send('session')).user, null)
  await assert.rejects(send('login', { email: reader, password: client.pass }), { status: 401 })
  await send('login', { email: reader, password: next })
  db.prepare("INSERT INTO works(id,updated) VALUES('sample','2026-01-01')").run()
  db.prepare("INSERT INTO favorites VALUES(?,'sample','2026-01-01')").run(client.user.id)
  await send('account/delete', { confirm: '注销账号' })
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM favorites').get().n, 0)
  assert.equal(db.prepare('SELECT 1 FROM users WHERE email=?').get(reader), undefined)
  assert.equal((await send('session')).user, null)
})

test('双管理员名册封存，必须绑定动态口令，禁止重放，复验轮换且保留会话上限', async (t) => {
  const { db, config, activate, browser, mail } = fixture(t)
  assert.throws(() => inviteAdmins(db, config, [reader, reader]))
  inviteAdmins(db, config, managers)
  assert.throws(() => inviteAdmins(db, config, managers))
  assert.throws(() => inviteAdmins(db, config, [reader, managers[1]], true))
  const start = Date.now()
  let now = start
  t.mock.method(Date, 'now', () => now)
  const a = await activate(managers[0])
  const b = await activate(managers[1])
  assert.throws(() => inviteAdmins(db, config, managers, true))
  assert.ok(a.user.caps.includes('edit') && !a.user.caps.includes('publish'))
  assert.ok(b.user.caps.includes('review') && !b.user.caps.includes('edit'))
  assert.ok(!db.prepare('SELECT mfa FROM users WHERE id=?').get(a.user.id).mfa.includes(a.secret))
  const { send } = browser()
  await assert.rejects(send('account/invite/setup', { token: a.token }), { status: 400 })
  const credentials = { email: a.user.email, password: a.pass }
  await assert.rejects(send('login', credentials), { code: 'MFA' })
  await assert.rejects(send('login', { ...credentials, otp: codeFor(a.secret) }), { code: 'MFA' })
  now += 6 * 60000
  await assert.rejects(a.send('account/admin/status', {}), { code: 'REAUTH' })
  const previous = a.auth.cookie
  const end = db.prepare('SELECT expires_at FROM sessions WHERE user_id=?').get(a.user.id).expires_at
  await a.send('account/reauth', { password: a.pass, otp: codeFor(a.secret) })
  assert.notEqual(a.auth.cookie, previous)
  assert.equal(db.prepare('SELECT expires_at FROM sessions WHERE user_id=?').get(a.user.id).expires_at, end)
  await send('account/forgot', { email: a.user.email })
  const reset = { token: mail(a.user.email, 'reset'), password: password() }
  await assert.rejects(send('account/reset', reset), { code: 'MFA' })
  now += 31000
  await send('account/reset', { ...reset, otp: codeFor(a.secret) })
  await assert.rejects(send('login', { email: a.user.email, password: reset.password }), { code: 'MFA' })
  now += 31 * 60000
  assert.equal((await b.send('session')).user, null)
})

test('账号权限变更须独立复核、受益人绑定 MFA 后才生效，降权与停用即刻撤销会话', async (t) => {
  const { db, config, activate, register } = fixture(t)
  inviteAdmins(db, config, managers)
  const a = await activate(managers[0])
  const b = await activate(managers[1])
  const c = await register()
  const request = {
    targetId: c.user.id,
    role: 'admin',
    caps: ['audit', 'accounts'],
    reason: '演练职责调整',
  }
  await assert.rejects(a.send('account/admin/propose', { ...request, targetId: a.user.id }), {
    status: 403,
  })
  const { id } = await a.send('account/admin/propose', request)
  const decision = { id, approve: true, reason: '身份核验通过' }
  await assert.rejects(a.send('account/admin/decide', decision), { status: 403 })
  assert.equal((await b.send('account/admin/decide', decision)).state, 'enrolling')
  await assert.rejects(b.send('account/admin/decide', decision), { status: 409 })
  assert.equal((await c.send('session')).user.role, 'user')
  const elevated = await activate(reader, c.pass)
  assert.equal((await c.send('session')).user, null)
  assert.equal(elevated.user.role, 'admin')
  const remove = await a.send('account/admin/propose', { ...request, role: 'user', caps: [] })
  await assert.rejects(elevated.send('account/admin/decide', { ...decision, id: remove.id }), {
    status: 403,
  })
  await b.send('account/admin/decide', { ...decision, id: remove.id })
  assert.equal((await elevated.send('session')).user, null)
  await c.send('login', { email: reader, password: c.pass })
  await a.send('account/admin/status', { ...request, action: 'disable' })
  assert.equal((await c.send('session')).user, null)
  await assert.rejects(c.send('login', { email: reader, password: c.pass }), { status: 403 })
  await a.send('account/admin/status', { ...request, action: 'enable' })
  assert.equal((await c.send('login', { email: reader, password: c.pass })).user.role, 'user')
})

test('账号管理员可直接激活待验证的普通用户，同时作废旧验证链接，不可用于管理员账号', async (t) => {
  const { db, config, activate, browser, mail } = fixture(t)
  inviteAdmins(db, config, managers)
  const a = await activate(managers[0])
  const pendingAdmin = db.prepare('SELECT id FROM users WHERE email=?').get(managers[1])
  await assert.rejects(
    a.send('account/admin/status', { targetId: pendingAdmin.id, action: 'verify', reason: '越权测试' }),
    { status: 403 },
  )
  const pass = password()
  const newcomer = browser()
  await newcomer.send('account/register', { email: reader, password: pass, ...agree })
  const token = mail(reader, 'verify')
  const row = db.prepare('SELECT id FROM users WHERE email=?').get(reader)
  await assert.rejects(newcomer.send('login', { email: reader, password: pass }), { code: 'UNVERIFIED' })
  await a.send('account/admin/status', { targetId: row.id, action: 'verify', reason: '人工核验通过' })
  await assert.rejects(
    a.send('account/admin/status', { targetId: row.id, action: 'verify', reason: '重复激活' }),
    { status: 409 },
  )
  await assert.rejects(newcomer.send('account/verify', { token }), { status: 400 })
  const updated = db.prepare('SELECT status, verified_at FROM users WHERE id=?').get(row.id)
  assert.equal(updated.status, 'active')
  assert.ok(updated.verified_at)
  const loggedIn = await newcomer.send('login', { email: reader, password: pass })
  assert.equal(loggedIn.user.role, 'user')
})
