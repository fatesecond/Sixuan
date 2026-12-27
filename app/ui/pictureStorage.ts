import { type CoverArt, type Crop, type Work } from './catalog'
import type { Artwork } from './discovery'
import { address, derivatives, getPicture, decode } from './pictures'

export async function storeFile(blob: Blob): Promise<string> {
  const response = await fetch('/api/upload', {
    method: 'POST',
    body: blob,
    headers: { 'Content-Type': blob.type },
    signal: AbortSignal.timeout(30000),
  })
  const result = (await response.json()) as { url?: string; error?: string }
  if (!response.ok || !result.url) throw Error(result.error || '图片上传失败')
  return result.url
}

export type Selection = {
  url: string
  blob?: Blob
  art?: Artwork
  crop: Crop
  copy: boolean
  origin: 'original' | 'manual' | 'auto' | 'selected'
}
export type SavedPicture = { cover: string; coverArt?: CoverArt | null }
export async function storePicture(s: Selection, category: string, work?: Work): Promise<SavedPicture> {
  const old = work?.coverArt
  if (
    s.origin === 'original' &&
    work &&
    (old?.x ?? 0.5) === s.crop.x &&
    (old?.y ?? 0.5) === s.crop.y &&
    (old?.zoom ?? 1) === s.crop.zoom &&
    (!s.copy || old?.storage !== 'linked')
  )
    return { cover: work.cover, coverArt: old ?? null }
  const url = address(s.url.trim())
  const local = url.startsWith('/')
  const original = s.origin === 'original'
  const art = s.art
  const meta: CoverArt = {
    ...s.crop,
    source: art?.source || (original && old?.source) || (local ? '本地图片' : '外部图片'),
    sourceUrl: art?.sourceUrl || (original && old?.sourceUrl) || '',
    imageUrl: art?.url || (original && old?.imageUrl) || (local ? '' : url),
    license: art?.license || (original && old?.license) || (local ? '用户提供' : '版权归原权利人'),
    storage: local
      ? (original && old?.storage) || 'upload'
      : art?.policy === 'cache'
        ? 'cache'
        : s.copy
          ? 'confirmed'
          : 'linked',
  }
  const blob =
    s.blob ??
    (await getPicture(url, !!art || !!old?.sourceUrl, new AbortController().signal).catch(() => {
      throw Error('此图片无法读取，请检查地址、授权与跨域限制，或直接上传图片')
    }))
  if (meta.storage === 'linked') {
    const check = await decode(blob)
    check.close()
    return { cover: url, coverArt: meta }
  }
  const { hd, thumb } = await derivatives(blob, s.crop, category)
  const [cover, big, small] = await Promise.all([
    local ? url : storeFile(blob),
    storeFile(hd),
    storeFile(thumb),
  ])
  return { cover, coverArt: { ...meta, thumb: small, hd: big } }
}
