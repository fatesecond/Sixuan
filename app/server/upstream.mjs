import { RequestError } from './validation.mjs'

const intervals = new Map([
  ['api.bgm.tv', 300],
  ['store.steampowered.com', 450],
  ['api.tvmaze.com', 550],
  ['musicbrainz.org', 1100],
  ['openlibrary.org', 1100],
  ['api.artic.edu', 1050],
  ['coverartarchive.org', 550],
  ['www.wikidata.org', 500],
])
const next = new Map()
const cache = new Map()
const pending = new Map()
export const agent = 'Sixuan/Archive/1.1 (https://sixen-archive-4726.upliftingapricot32.chatgpt.site)'
const bad = () => new RequestError(502, '数据源暂时不可用')

export async function readLimited(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw new RequestError(413, '文件超过大小限制')
  }
  const chunks = []
  let size = 0
  const reader = response.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > limit) {
      await reader.cancel()
      throw new RequestError(413, '文件超过大小限制')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

async function fetchJSON(url, init, signal) {
  const host = url.hostname
  const delay = Math.max(0, (next.get(host) ?? 0) - Date.now())
  if (delay > 2400) throw bad()
  next.set(host, Date.now() + delay + intervals.get(host))
  if (delay) await new Promise((done) => setTimeout(done, delay))
  signal.throwIfAborted()
  const headers = new Headers(init.headers)
  headers.set('User-Agent', agent)
  headers.set('Accept', 'application/json')
  let res
  try {
    res = await fetch(url, {
      ...init,
      headers,
      signal,
      redirect: 'manual',
      credentials: 'omit',
    })
  } catch (error) {
    console.error('上游检索网络错误', host, error?.code || error?.name || 'unknown')
    throw bad()
  }
  if (!res.ok) {
    await res.body?.cancel()
    if ([429, 503].includes(res.status)) {
      next.set(
        host,
        Date.now() + Math.min(90000, Math.max(5000, (Number(res.headers.get('retry-after')) || 10) * 1000)),
      )
    }
    throw bad()
  }
  const raw = await readLimited(res, 2 * 1024 * 1024)
  return JSON.parse(new TextDecoder().decode(raw))
}

// Only trusted adapters call this function. Server sessions are never forwarded.
export function jsonClient(signal, force = false) {
  return async function getJSON(address, init = {}) {
    signal.throwIfAborted()
    const url = new URL(address)
    if (
      url.protocol !== 'https:' ||
      url.port ||
      url.username ||
      url.password ||
      !intervals.has(url.hostname)
    )
      throw bad()
    const key = [init.method || 'GET', url.href, init.body || ''].join(' ')
    const hit = cache.get(key)
    if (!force && hit && hit.until > Date.now()) return hit.value
    let task = pending.get(key)
    if (!task || task.controller.signal.aborted) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 6200)
      const promise = fetchJSON(url, init, controller.signal)
        .then((value) => {
          // Bound stored data even if a provider includes large descriptions.
          if (JSON.stringify(value).length < 160000) {
            if (cache.size >= 56) cache.delete(cache.keys().next().value)
            cache.set(key, { value, until: Date.now() + 300000 })
          }
          return value
        })
        .finally(() => {
          clearTimeout(timer)
          if (pending.get(key)?.controller === controller) pending.delete(key)
        })
      task = { promise, controller, readers: 0 }
      pending.set(key, task)
    }
    task.readers++
    return new Promise((resolve, reject) => {
      let active = true
      const release = () => {
        if (!active) return
        active = false
        signal.removeEventListener('abort', abort)
        if (!--task.readers && pending.get(key) === task) task.controller.abort()
      }
      const abort = () => {
        release()
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      task.promise.then(resolve, reject).finally(release)
    })
  }
}
