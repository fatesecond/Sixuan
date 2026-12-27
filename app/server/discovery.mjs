import { bangumi, steam } from './sources/bangumi.mjs'
import { tvmaze, music, screenGallery } from './sources/screen.mjs'
import { books, art, bookGallery } from './sources/books.mjs'
import { jsonClient } from './upstream.mjs'
import { RequestError } from './validation.mjs'
import { rankMatches } from './match.mjs'

const registry = new Map([
  ['电影', [bangumi]],
  ['剧集', [bangumi, tvmaze]],
  ['动画', [bangumi]],
  ['漫画', [bangumi]],
  ['游戏', [bangumi, steam]],
  ['小说', [bangumi, books]],
  ['音乐', [bangumi, music]],
])
const text = (s, max) => (typeof s === 'string' ? s.trim().slice(0, max) : '')
export async function gallery(input, signal) {
  const key = text(input?.key, 96)
  const getJSON = jsonClient(signal || new AbortController().signal, input?.force === true)
  try {
    const images = key.startsWith('openlibrary:')
      ? await bookGallery(key, getJSON)
      : /^(?:tvmaze|musicbrainz):/.test(key)
        ? await screenGallery(key, getJSON)
        : []
    return { images: images.slice(0, 12) }
  } catch {
    throw new RequestError(503, '暂时无法获取更多封面')
  }
}
export async function discover(input, signal, adapters = registry) {
  const q = text(input?.q, 160)
  const category = text(input?.category, 32)
  if (!q || !category) throw new RequestError(400, '请输入作品名称并选择类型')
  const options = {
    q,
    category,
    year: Number.isInteger(input.year) ? input.year : null,
    creator: text(input.creator, 240),
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.throwIfAborted()
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(cancel, 8500)
  try {
    const getJSON = jsonClient(controller.signal, input.force === true)
    const settled = await Promise.allSettled(
      (adapters.get(category) ?? [art]).map((fn) => fn(q, category, getJSON)),
    )
    const entries = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
    const partial = settled.some((item) => item.status === 'rejected')
    if (!entries.length && partial) throw new RequestError(503, '暂时无法完成检索，可重试或继续手填')
    const results = rankMatches(entries, options)
    return { results, partial }
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}
