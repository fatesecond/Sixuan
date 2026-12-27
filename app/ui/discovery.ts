export type Artwork = {
  url: string
  thumb?: string
  kind: 'cover' | 'poster' | 'key' | 'promo'
  source: string
  sourceUrl: string
  license: string
  policy: 'cache' | 'confirm'
}
export type Match = {
  key: string
  keys: string[]
  title: string
  originalTitle: string
  aliases: string[]
  year: number | null
  category: string
  creator: string
  tags: string[]
  source: string
  sourceUrl: string
  license: string
  images: Artwork[]
  confident: boolean
}
export type SearchResult = { results: Match[]; partial: boolean }
export async function searchWorks(
  q: string,
  category: string,
  signal: AbortSignal,
  force = false,
  context?: HTMLFormElement | null,
) {
  const value = (name: string) => (context?.elements.namedItem(name) as HTMLInputElement | null)?.value
  const response = await fetch('/api/discover', {
    method: 'POST',
    signal,
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      q,
      category,
      creator: value('creator'),
      year: Number(value('year')) || null,
      force,
    }),
  })
  if (!response.ok) throw new Error('检索暂不可用')
  return (await response.json()) as SearchResult
}
