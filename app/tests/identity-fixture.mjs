import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { TOTP } from 'otpauth'
import { inviteAdmins } from '../server/identity-store.mjs'

export function latestMail(config, email, kind) {
  const files = readdirSync(config.mailDir).filter((name) => name.endsWith('.json'))
  const messages = files.map((name) => JSON.parse(readFileSync(join(config.mailDir, name), 'utf8')))
  const mail = messages
    .filter((row) => row.to === email && row.url && new URL(row.url).pathname === '/account/' + kind)
    .sort((a, b) => b.createdAt - a.createdAt)[0]
  if (!mail) throw new Error('未找到测试邮件')
  return { ...mail, token: new URLSearchParams(new URL(mail.url).hash.slice(1)).get('token') }
}

export function codeFor(secret, timestamp = Date.now()) {
  return new TOTP({ secret, digits: 6, period: 30, algorithm: 'SHA1' }).generate({ timestamp })
}

export async function bootstrapAdmins(base, config, db) {
  if (!config.local || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) {
    throw new Error('只能在本地测试实例使用')
  }
  const emails = ['editor@example.test', 'reviewer@example.test']
  inviteAdmins(db, config, emails)
  const accounts = []
  for (const email of emails) {
    const headers = { Origin: new URL(base).origin, 'Content-Type': 'application/json' }
    async function post(action, payload) {
      const response = await fetch(new URL('/api/account/invite/' + action, base), {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      })
      const data = await response.json()
      if (!response.ok) throw new Error('测试邀请激活失败 ' + data.error)
      return { response, data }
    }
    const { token } = latestMail(config, email, 'invite')
    const {
      data: { secret },
    } = await post('setup', { token })
    const password = randomBytes(20).toString('hex')
    const { response, data } = await post('activate', {
      token,
      password,
      otp: codeFor(secret),
      terms: '1.0',
      privacy: '1.0',
    })
    const cookie = response.headers.get('set-cookie').split(';')[0]
    const { csrf, user } = data
    accounts.push({
      id: user.id,
      email,
      name: user.name,
      secret,
      password,
      cookie,
      csrf,
      user,
      headers: { ...headers, Cookie: cookie, 'X-CSRF-Token': csrf },
    })
  }
  return accounts
}
