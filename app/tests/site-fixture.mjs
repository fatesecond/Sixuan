// All generated accounts, artwork and texts in this helper are restricted to fresh temporary test sites.
import sharp from 'sharp'
import { randomUUID } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { tmpdir } from 'node:os'
import { relative, isAbsolute } from 'node:path'
import { bootstrapAdmins } from './identity-fixture.mjs'

export function apiClient(base, actor) {
  return async function call(path, body, method, expected, extra = {}) {
    const binary = Buffer.isBuffer(body)
    const result = await fetch(new URL(path, base), {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: {
        ...actor?.headers,
        Origin: new URL(base).origin,
        'Content-Type': binary ? 'image/png' : 'application/json',
        ...extra,
      },
      body: binary ? body : JSON.stringify(body),
    })
    const payload = await result.json()
    assert.ok(
      expected ? result.status === expected : result.ok,
      path + ' ' + result.status + ' ' + (payload.error || 'unexpected status'),
    )
    return payload
  }
}
export async function syntheticCover(color = '#25475d') {
  return sharp({ create: { width: 460, height: 650, channels: 3, background: color } })
    .png()
    .toBuffer()
}
export const testRights = {
  holder: '内部测试',
  credit: '流程样张',
  evidence: '仅限本临时测试库',
  region: '本机',
  expiresAt: 'permanent',
  display: true,
  copy: true,
  crop: true,
  cache: true,
}
export async function grantCover(editor, raw, rights = testRights) {
  const { media } = await editor('/api/admin/media', raw || (await syntheticCover()))
  return (await editor('/api/admin/media/' + media.id + '/rights', { revision: media.revision, rights }))
    .media
}
export const act = (client, entry, action, opts = {}) =>
  client('/api/admin/works/' + entry.id + '/' + action, {
    key: randomUUID(),
    versionId: entry.version.id,
    revision: entry.revision,
    reason: '内部隔离测试',
    ...opts,
  }).then((r) => r.entry)
export function sample(coverId, n = 0) {
  return {
    title: ['潮汐试验', '林间试验', '暮色试验'][n],
    originalTitle: 'Test ' + n,
    category: ['电影', '游戏', '小说'][n],
    year: 2020 + n,
    creator: '虚构测试作者',
    score: [92, 95, 92][n],
    review: '仅供界面回归的临时作品。',
    featured: n !== 2,
    featureOrder: n,
    tags: [['科幻'], ['冒险', '成长'], ['家庭']][n],
    coverId,
    editorialConfirmed: true,
  }
}
export async function seedPublic(base, config, db) {
  const rel = relative(tmpdir(), config.root)
  assert.ok(
    rel &&
      !rel.startsWith('..') &&
      !isAbsolute(rel) &&
      config.local &&
      db.prepare('SELECT COUNT(*) n FROM works').get().n === 0,
    '只能使用全新临时测试库',
  )
  const admins = await bootstrapAdmins(base, config, db)
  const [editor, reviewer] = admins.map((a) => apiClient(base, a))
  const works = []
  for (let i = 0; i < 3; i++) {
    const asset = await grantCover(editor, await syntheticCover(['#364d5b', '#466044', '#ab613c'][i]))
    const draft = (await editor('/api/admin/works', { data: sample(asset.id, i), key: randomUUID() })).entry
    const pending = await act(editor, draft, 'submit')
    const approved = await act(reviewer, pending, 'approve')
    works.push(await act(reviewer, approved, 'publish'))
  }
  return { admins, works, editor, reviewer }
}
