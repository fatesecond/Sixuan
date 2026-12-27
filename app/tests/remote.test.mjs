import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request } from 'node:http'
import { once } from 'node:events'
import { createSite } from '../server/index.mjs'
import { configuration } from '../server/config.mjs'
import { inviteAdmins } from '../server/identity-store.mjs'

const origin = 'https://sixuan.example.com'
function call(port, path, { host = 'sixuan.example.com', method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: { Host: host, ...headers } }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

test('remote configuration rejects missing or unsafe origins', () => {
  for (const value of ['', 'http://example.com', 'https://a:b@example.com', 'https://example.com/path', 'https://example.com/?q=1', 'https://example.com/#x'])
    assert.throws(() => configuration({ mode: 'remote', origin: value }))
  assert.throws(() => configuration({ mode: 'remote', origin, host: '0.0.0.0' }))
  assert.throws(() => configuration({ mode: 'local', origin }))
})

test('local mode retains loopback access and dynamic port', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sixuan-local-'))
  const site = createSite({ root, mode: 'local', port: 0 })
  try {
    site.server.listen(0, '127.0.0.1')
    await once(site.server, 'listening')
    const port = site.server.address().port
    assert.equal(site.config.origin, `http://127.0.0.1:${port}`)
    assert.equal((await call(port, '/api/session', { host: `127.0.0.1:${port}` })).status, 200)
  } finally {
    if (site.server.listening) await new Promise(resolve => site.server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})

test('remote mode supports proxy requests, account lifecycle and secure sessions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sixuan-remote-'))
  const site = createSite({ root, mode: 'remote', origin, port: 0 })
  try {
    site.server.listen(0, '127.0.0.1')
    await once(site.server, 'listening')
    const port = site.server.address().port
    assert.equal(site.config.origin, origin)
    const post = (path, body, extra = {}) => call(port, path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...extra }, body })
    assert.equal((await call(port, '/')).status, 200)
    assert.equal((await call(port, '/api/session')).status, 200)
    assert.equal((await call(port, '/api/session', { host: 'evil.example' })).status, 403)
    assert.equal((await call(port, '/api/session', { host: 'evil.example', headers: { 'X-Forwarded-Host': 'sixuan.example.com' } })).status, 403)
    assert.equal((await post('/api/login', {}, { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await post('/api/login', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403)
    assert.equal(inviteAdmins(site.db, site.config, ['editor@example.test', 'reviewer@example.test']), 2)
    const account = { email: 'reader@example.test', password: 'a-long-test-password-123', name: 'Reader', terms: '1.0', privacy: '1.0' }
    assert.equal((await post('/api/account/register', account)).status, 202)
    const records = readdirSync(site.config.mailDir).map(name => JSON.parse(readFileSync(join(site.config.mailDir, name), 'utf8')))
    assert.equal(records.length, 3)
    assert.ok(records.every(record => record.url.startsWith(origin + '/account/')))
    const verify = records.find(record => record.to === account.email)
    assert.equal((await call(port, '/outbox/')).status, 404)
    assert.equal((await call(port, '/site.sqlite')).status, 404)
    assert.equal((await post('/api/account/verify', { token: new URL(verify.url).hash.slice(7) })).status, 200)
    const login = await post('/api/login', account)
    assert.equal(login.status, 200)
    assert.match(login.headers['set-cookie'][0], /; Secure/)
    assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/)
    const cookie = login.headers['set-cookie'][0].split(';')[0]
    const session = JSON.parse(login.text)
    assert.equal(session.user.role, 'user')
    assert.equal((await post('/api/account/profile', { name: 'Updated' }, { Cookie: cookie })).status, 403)
    assert.equal((await post('/api/account/profile', { name: 'Updated' }, { Cookie: cookie, 'X-CSRF-Token': session.csrf })).status, 200)
    assert.equal((await post('/api/account/forgot', { email: account.email })).status, 202)
    assert.equal((await post('/api/logout', {}, { Cookie: cookie, 'X-CSRF-Token': session.csrf })).status, 200)
    assert.equal(JSON.parse((await call(port, '/api/session', { headers: { Cookie: cookie } })).text).user, null)
  } finally {
    if (site.server.listening) await new Promise(resolve => site.server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
})
