import type { Crop } from './catalog'
import type { Artwork } from './discovery'
import { assessImage, nearDuplicate } from './quality'
import { imageExtension, MAX_UPLOAD_BYTES } from '../server/validation.mjs'
import { validateDimensions } from '../server/remote-image.mjs'

export type Picture = Artwork & {
  blob: Blob
  width: number
  height: number
  preview: string
  quality: number
  hash: string
}
export const center: Crop = { x: 0.5, y: 0.5, zoom: 1 }
export const frameRatio = (category: string) => (category === '音乐' ? 1 : 0.704)

// Reject credentials, ports, non-public literal addresses and non-image local routes.
// Arbitrary third party hosts are only fetched by the browser with CORS, never by a server proxy.
export function address(value: string) {
  if (/^\/(?:covers|uploads)\/[\w.-]+$/.test(value)) return value
  if (!URL.canParse(value) || value.length > 2048) throw Error('请粘贴完整的 HTTPS 图片网址')
  const u = new URL(value)
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.port ||
    !/[.][a-z]{2,}$/i.test(u.hostname) ||
    /(?:^|\.)(?:internal|local|localhost|test|lan|home|invalid|arpa)$/i.test(u.hostname)
  ) {
    throw Error('请使用公开的 HTTPS 图片网址')
  }
  u.hash = ''
  return u.href
}

async function limitedBlob(response: Response) {
  const type = response.headers.get('content-type')?.split(';')[0].toLowerCase()
  if (!response.ok || !response.body || !type || !/^image\/(?:png|jpeg|webp|avif|gif)$/.test(type))
    throw Error('未获得可用图片')
  if (Number(response.headers.get('content-length')) > MAX_UPLOAD_BYTES) throw Error('图片不能超过 8 MB')
  const reader = response.body.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if ((size += value.length) > MAX_UPLOAD_BYTES) {
      await reader.cancel()
      throw Error('图片不能超过 8 MB')
    }
    parts.push(new Uint8Array(value))
  }
  return new Blob(parts, { type })
}
export async function getPicture(src: string, provider: boolean, signal: AbortSignal) {
  const url = address(src)
  const opts = {
    signal: AbortSignal.any([signal, AbortSignal.timeout(11500)]),
    referrerPolicy: 'no-referrer' as const,
    redirect: 'error' as const,
  }
  const direct = url.startsWith('/')
  const trusted =
    !direct &&
    [
      'www.artic.edu',
      'coverartarchive.org',
      'covers.openlibrary.org',
      'shared.akamai.steamstatic.com',
      'static.tvmaze.com',
      'lain.bgm.tv',
    ].includes(new URL(url).hostname)
  const response =
    (provider || trusted) && !direct
      ? await fetch('/api/cover-preview', {
          ...opts,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
        })
      : await fetch(url, { ...opts, credentials: 'omit', mode: 'cors' })
  return limitedBlob(response)
}
function canvas(w: number, h: number) {
  const node = document.createElement('canvas')
  node.width = w
  node.height = h
  const context = node.getContext('2d', { willReadFrequently: w === 96 })
  if (!context) throw Error('浏览器无法处理图片')
  context.imageSmoothingQuality = 'high'
  return context
}
export async function decode(blob: Blob) {
  if (!blob.size || blob.size > MAX_UPLOAD_BYTES) throw Error('图片需在 8 MB 以内')
  const bytes = new Uint8Array(await blob.arrayBuffer())
  imageExtension(bytes, blob.type)
  validateDimensions(bytes, blob.type)
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw Error('图片损坏或无法解码')
  })
  if (
    !bitmap.width ||
    !bitmap.height ||
    bitmap.width * bitmap.height > 36000000 ||
    Math.max(bitmap.width, bitmap.height) > 10000
  ) {
    bitmap.close()
    throw Error('图片尺寸过大或无效')
  }
  return bitmap
}

export async function checkSource(item: Artwork, category: string, signal: AbortSignal): Promise<Picture> {
  if (
    /(?:watermark|scr(?:een)?shot|collage|montage|contact[-_]sheet|banner|sample|advert|拼图|水印|广告|截图)/i.test(
      decodeURI(new URL(item.url).pathname),
    )
  )
    throw Error('不适合用作封面')
  const blob = await getPicture(item.url, true, signal)
  signal.throwIfAborted()
  const image = await decode(blob)
  try {
    const { width, height } = image
    const c = canvas(96, 96)
    c.drawImage(image, 0, 0, 96, 96)
    const result = assessImage(width, height, c.getImageData(0, 0, 96, 96).data, category)
    if (result.reason) throw Error(result.reason)
    const thumb = canvas(184, Math.round((184 * height) / width))
    thumb.drawImage(image, 0, 0, thumb.canvas.width, thumb.canvas.height)
    return { ...item, blob, width, height, ...result, preview: thumb.canvas.toDataURL('image/webp', 0.84) }
  } finally {
    image.close()
  }
}

const priority = { cover: 4, poster: 3, key: 2, promo: 1 }
function weight(image: Picture) {
  const official = image.source === 'Steam' ? 80 : 0
  return priority[image.kind] * 110 + image.quality + official
}
export function ranked(items: Picture[]) {
  const result: Picture[] = []
  for (const image of [...items].sort((a, b) => weight(b) - weight(a))) {
    if (!result.some((x) => x.url === image.url || nearDuplicate(x.hash, image.hash))) result.push(image)
  }
  return result.slice(0, 12)
}

// Crop a rectangle in source coordinates, without stretching the image.
export function draw(ctx: CanvasRenderingContext2D, image: ImageBitmap, crop: Crop) {
  const { width, height } = ctx.canvas
  const scale = Math.max(width / image.width, height / image.height) * crop.zoom
  const w = width / scale,
    h = height / scale
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(image, (image.width - w) * crop.x, (image.height - h) * crop.y, w, h, 0, 0, width, height)
}
function encode(ctx: CanvasRenderingContext2D, quality: number) {
  return new Promise<Blob>((resolve, reject) =>
    ctx.canvas.toBlob(
      (blob) =>
        blob && blob.size <= MAX_UPLOAD_BYTES
          ? resolve(blob)
          : reject(Error('生成图片失败，请尝试较小的原图')),
      'image/webp',
      quality,
    ),
  )
}

export async function derivatives(blob: Blob, crop: Crop, category: string) {
  const image = await decode(blob)
  try {
    const ratio = frameRatio(category)
    const w = Math.max(1, Math.floor(Math.min(image.width, image.height * ratio, 1400) / crop.zoom))
    const tw = Math.min(w, 440)
    const thumb = canvas(tw, Math.max(1, Math.round(tw / ratio)))
    draw(thumb, image, crop)
    const adjusted = crop.x !== 0.5 || crop.y !== 0.5 || crop.zoom !== 1
    const highRatio = adjusted ? ratio : image.width / image.height
    const hw = adjusted ? w : Math.max(1, Math.floor(Math.min(image.width, 1800, 2100 * highRatio)))
    const hd = canvas(hw, Math.max(1, Math.round(hw / highRatio)))
    draw(hd, image, adjusted ? crop : center)
    return { thumb: await encode(thumb, 0.85), hd: await encode(hd, 0.93) }
  } finally {
    image.close()
  }
}
