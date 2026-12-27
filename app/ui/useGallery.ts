import { useEffect, useState } from 'react'
import type { Artwork, Match } from './discovery'
import { checkSource, ranked, type Picture } from './pictures'

async function more(key: string, signal: AbortSignal) {
  const response = await fetch('/api/gallery', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
  })
  if (!response.ok) throw Error('图库暂时不可用')
  return ((await response.json()) as { images: Artwork[] }).images
}

// Evaluate full-size pictures with at most three downloads in flight.
// Never mix art from sibling results. Extra editions are fetched on demand.
export function useGallery(item: Match | undefined, expand: boolean) {
  const [base, setBase] = useState<Picture[]>([])
  const [extra, setExtra] = useState<Picture[]>([])
  const [running, busy] = useState(false)
  const [loading, loadingMore] = useState(false)
  const [note, report] = useState('')
  const [again, reload] = useState(0)
  const [identified, setIdentified] = useState<Match>()
  useEffect(() => {
    setBase([])
    setExtra([])
    report('')
    setIdentified(item)
    busy(!!item)
    if (!item) return
    const controller = new AbortController()
    load(item.images, item.category, controller.signal, setBase).then((rows) => {
      if (controller.signal.aborted) return
      if (!rows.length) report(item.images.length ? '图片未通过检查或暂时无法读取' : '此条目没有可用封面')
      busy(false)
    })
    return () => controller.abort()
  }, [item, again])
  useEffect(() => {
    loadingMore(false)
    if (!expand || !item) return
    const key = item.keys.find((k) => /^(?:openlibrary|tvmaze|musicbrainz):/.test(k))
    if (!key) return
    const controller = new AbortController()
    const { signal } = controller
    loadingMore(true)
    more(key, signal)
      .then((images) =>
        load(
          images.filter((a) => !item.images.some((b) => b.url === a.url)),
          item.category,
          signal,
          setExtra,
        ),
      )
      .catch(() => {
        if (!signal.aborted) report('更多封面暂时无法读取')
      })
      .finally(() => {
        if (!signal.aborted) loadingMore(false)
      })
    return () => controller.abort()
  }, [item, expand, again])
  return {
    pictures: identified === item ? ranked([...base, ...extra]) : [],
    running,
    loading,
    note,
    retry: () => reload((i) => i + 1),
  }
}

async function load(
  images: Artwork[],
  category: string,
  signal: AbortSignal,
  update: (p: Picture[]) => void,
) {
  const queue = [...new Map(images.map((p) => [p.url, p])).values()].slice(0, 12)
  const obtained: Picture[] = []
  const worker = async () => {
    while (queue.length && !signal.aborted) {
      const current = queue.shift()!
      try {
        const candidate = await checkSource(current, category, signal)
        if (signal.aborted) return
        obtained.push(candidate)
        update([...obtained])
      } catch {
        /* Missing editions and images failing quality checks are omitted. */
      }
    }
  }
  await Promise.all([worker(), worker(), worker()])
  return obtained
}
