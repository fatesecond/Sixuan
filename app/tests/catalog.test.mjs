import test from 'node:test'
import assert from 'node:assert/strict'
import { collect, gradeOf, initialState, queryFrom, queryString, selectWorks } from '../ui/catalog.ts'

// Synthetic values exercise browser-side filtering of the private favorites list.
// Never read a workstation database or package sample entries with this test.
const medium = {
  id: 'b',
  title: '乙',
  originalTitle: 'North Sea',
  year: 2025,
  creator: '作者甲',
  tags: ['海洋'],
  category: '小说',
  score: 90,
  addedAt: '2025-01-01T00:00:00Z',
}
const items = [
  medium,
  { ...medium, id: 'a', title: '甲', category: '展览' },
  { ...medium, id: 'c', year: 2020, title: '丙', score: 59, addedAt: '2026-01-01T00:00:00Z' },
  { ...medium, id: 'd', year: 2021, title: '丁', addedAt: '2026-02-01T00:00:00Z' },
]
const find = (patch) => selectWorks(items, { ...initialState, ...patch }).map((w) => w.id)

test('all grade boundaries include their endpoints', () => {
  for (const [name, values] of [
    ['保留', [0, 59]],
    ['尚可', [60, 69]],
    ['推荐', [70, 79]],
    ['力荐', [80, 89]],
    ['杰作', [90, 100]],
  ])
    for (const score of values) assert.equal(gradeOf(score).name, name)
})

test('favorites combine normalized keyword and exact filters', () => {
  const search = 'ＮＯＲＴＨ Sea 甲 小说 海洋 ２０２５'
  assert.deepEqual(find({ search, tag: '海洋', grade: '90–100', category: '小说', year: '2025' }), ['b'])
  assert.deepEqual(find({ search, category: '展览' }), [])
  assert.ok(collect(items).categories.includes('展览'))
  assert.deepEqual(collect(items).tags, ['海洋'])
})

test('six sort orders use initial publication and stable ID to break ties', () => {
  assert.deepEqual(find({ sort: 'recent' }), ['d', 'c', 'a', 'b'])
  assert.deepEqual(find({ sort: 'highest' }), ['d', 'a', 'b', 'c'])
  assert.deepEqual(find({ sort: 'lowest' }), ['c', 'd', 'a', 'b'])
  assert.deepEqual(find({ sort: 'newest' }), ['a', 'b', 'd', 'c'])
  assert.deepEqual(find({ sort: 'oldest' }), ['c', 'd', 'a', 'b'])
  const named = selectWorks(items, { ...initialState, sort: 'title' })
  assert.deepEqual(
    named.map((w) => w.title),
    items.map((w) => w.title).sort(),
  )
  assert.deepEqual(
    items.map((v) => v.id),
    ['b', 'a', 'c', 'd'],
  )
})

test('query round-trip keeps filters, starts at 24 entries, and limits the ranking order', () => {
  const state = {
    ...initialState,
    category: '剧集',
    search: 'A & B',
    grade: '70–79',
    sort: 'oldest',
    tag: '甲',
  }
  const params = new URLSearchParams(queryString(state, 3, 48))
  assert.deepEqual(queryFrom(params, false), { query: state, page: 3, limit: 48 })
  assert.equal(queryFrom(params, true).query.sort, 'highest')
  assert.deepEqual(queryFrom(new URLSearchParams('page=-1&sort=bogus'), false), {
    query: initialState,
    page: 1,
    limit: 24,
  })
  assert.equal(queryFrom(new URLSearchParams('limit=800'), false).limit, 60)
  assert.equal(new URLSearchParams(queryString(state)).has('page'), false)
})
