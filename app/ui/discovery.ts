import { api } from './api'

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
  return api<SearchResult>('/api/discover', {
    method: 'POST',
    signal,
    body: JSON.stringify({
      q,
      category,
      creator: value('creator'),
      year: Number(value('year')) || null,
      force,
    }),
  })
}
