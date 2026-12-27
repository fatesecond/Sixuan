import { agent, readLimited } from './upstream.mjs'
import { imageExtension, MAX_UPLOAD_BYTES, RequestError } from './validation.mjs'

const invalidImage = () => new RequestError(415, '无法读取图片尺寸，请换一张图片')

function size(width, height) {
  if (!width || !height) throw invalidImage()
  if (width > 10000 || height > 10000 || width * height > 36_000_000) {
    throw new RequestError(413, '图片单边不能超过 10000 像素，总像素不能超过 3600 万')
  }
  return { width, height }
}

function jpegSize(view) {
  // Walk length-delimited markers up to the first frame, never scan EXIF payloads.
  let pos = 2
  while (pos < view.byteLength && view.getUint8(pos++) === 0xff) {
    while (pos < view.byteLength && view.getUint8(pos) === 0xff) pos++
    if (pos + 3 > view.byteLength) break
    const marker = view.getUint8(pos++)
    if (marker === 0xda || marker === 0xd9) break
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue
    const length = view.getUint16(pos)
    if (length < 2 || pos + length > view.byteLength) break
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) break
      return size(view.getUint16(pos + 5), view.getUint16(pos + 3))
    }
    pos += length
  }
  throw invalidImage()
}

function webpSize(view) {
  const format = view.getUint32(12)
  if (format === 0x5650384c && view.byteLength >= 25 && view.getUint8(20) === 0x2f) {
    // VP8L
    const packed = view.getUint32(21, true)
    return size((packed & 0x3fff) + 1, ((packed >>> 14) & 0x3fff) + 1)
  }
  if (view.byteLength >= 30) {
    if (format === 0x56503858) {
      // VP8X canvas, two little-endian 24-bit lengths
      const length = (pos) => view.getUint16(pos, true) + view.getUint8(pos + 2) * 65536 + 1
      return size(length(24), length(27))
    }
    if (format === 0x56503820 && view.getUint32(22) % 0x1000000 === 0x9d012a) {
      // VP8
      return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff)
    }
  }
  throw invalidImage()
}

function avifSize(view) {
  // Follow meta → iprp → ipco → ispe and check each declared image, including
  // auxiliary images. A byte sequence inside compressed image data is not a box.
  const path = [0x6d657461, 0x69707270, 0x6970636f, 0x69737065]
  let largest
  function visit(pos, end, depth) {
    while (pos + 8 <= end) {
      let length = view.getUint32(pos)
      let start = pos + 8
      if (length === 0) length = end - pos
      else if (length === 1) {
        if (pos + 16 > end || view.getUint32(pos + 8) !== 0) throw invalidImage()
        length = view.getUint32(pos + 12)
        start += 8
      }
      const next = pos + length
      if (next < start || next > end) throw invalidImage()
      if (view.getUint32(pos + 4) === path[depth]) {
        if (depth < 3) visit(start + (depth === 0 ? 4 : 0), next, depth + 1)
        else {
          if (start + 12 > next) throw invalidImage()
          const current = size(view.getUint32(start + 4), view.getUint32(start + 8))
          if (!largest || current.width * current.height > largest.width * largest.height) largest = current
        }
      }
      pos = next
    }
  }
  visit(0, view.byteLength, 0)
  if (!largest) throw invalidImage()
  return largest
}

/** Check header dimensions after imageExtension has verified the MIME signature.
 * The browser must still decode the image before accepting a preview. */
export function validateDimensions(bytes, type) {
  if (bytes.byteLength < 16) throw invalidImage()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  switch (type.split(';')[0].trim().toLowerCase()) {
    case 'image/jpeg':
      return jpegSize(view)
    case 'image/webp':
      return webpSize(view)
    case 'image/avif':
      return avifSize(view)
    case 'image/gif':
      return size(view.getUint16(6, true), view.getUint16(8, true))
    case 'image/png':
      if (view.byteLength >= 33 && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
        return size(view.getUint32(16), view.getUint32(20))
      }
  }
  throw invalidImage()
}

const uuid = '[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}'
const museum = new RegExp('^/iiif/2/' + uuid + '/full/(?:400|1200),/0/default[.]jpg$')
const music = new RegExp('^/(release-group|release)/(' + uuid + ')/front-(250|1200)$')
const albumFile = new RegExp('^mbid-(' + uuid + ')/mbid-\\1-[0-9]{1,20}_thumb(250|1200)[.]jpg$')
const direct = new Map([
  ['www.artic.edu', museum],
  [
    'shared.akamai.steamstatic.com',
    /^\/store_item_assets\/steam\/apps\/[1-9]\d{0,11}\/library_600x900(?:_2x)?\.jpg$/,
  ],
  [
    'static.tvmaze.com',
    /^\/uploads\/images\/(?:original_untouched|medium_(?:portrait|landscape|square))\/\d{1,9}\/\d{1,12}\.(?:jpe?g|png|webp)$/i,
  ],
  [
    'lain.bgm.tv',
    /^\/(?:r\/(?:100|200|400|800)\/)?pic\/cover\/[lmsgc]\/[a-f0-9]{2}\/[a-f0-9]{2}\/\d{1,12}(?:_[\w-]{1,64})?\.(?:jpe?g|png|webp|gif)$/i,
  ],
])

function parse(address) {
  if (typeof address !== 'string' || address.length > 1024 || !URL.canParse(address)) return null
  const url = new URL(address)
  if (
    url.href !== address ||
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    address.includes('#') ||
    address.endsWith('?')
  )
    return null
  return url
}

function sourceFor(url) {
  if (!url) return null
  if (url.hostname === 'covers.openlibrary.org' && url.search === '?default=false') {
    const match = /^\/b\/id\/([1-9]\d{0,9})-([ML])\.jpg$/.exec(url.pathname)
    if (!match) return null
    const number = match[1].padStart(10, '0')
    const group = match[2].toLowerCase() + '_covers_' + number.slice(0, 4)
    return {
      zip: group + '/' + group + '_' + number.slice(4, 6) + '.zip',
      file: number + '-' + match[2] + '.jpg',
    }
  }
  if (url.search) return null
  if (url.hostname === 'coverartarchive.org') {
    const match = music.exec(url.pathname)
    if (match) return { release: match[1] === 'release' ? match[2] : '', size: match[3] }
  }
  return direct.get(url.hostname)?.test(url.pathname) ? { direct: true } : null
}

// Archive hosts may only be reached by a redirect for the same book or album.
// A release group resolves to a release UUID, then all hops must keep that file.
function acceptsRedirect(source, url) {
  if (!url || source.direct) return false
  const archive = url.hostname === 'archive.org'
  const shard = /^(?:ia|dn)\d{5,7}\.(?:us|ca)\.archive\.org$/.test(url.hostname)
  if (!archive && !shard) return false
  if (source.zip) {
    if (archive) return !url.search && url.pathname === '/download/' + source.zip + '/' + source.file
    const path = url.searchParams.get('archive') || ''
    return (
      url.pathname === '/view_archive.php' &&
      url.searchParams.size === 2 &&
      /^\/\d{1,3}\/items\//.test(path) &&
      path.split('/').slice(3).join('/') === source.zip &&
      url.searchParams.get('file') === source.file
    )
  }
  const location = archive
    ? /^\/download\/(.+)$/.exec(url.pathname)
    : /^\/\d{1,3}\/items\/(.+)$/.exec(url.pathname)
  if (url.search || !location) return false
  const match = albumFile.exec(location[1])
  if (!match || match[2] !== source.size || (source.release && source.release !== match[1])) return false
  source.file ??= location[1]
  return source.file === location[1]
}

const redirects = new Set([301, 302, 303, 307, 308])
const formats = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']

export async function remoteImage(address, signal) {
  const source = sourceFor(parse(address))
  if (!source) throw new RequestError(400, '不支持此图片地址')
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timer = setTimeout(cancel, 9500)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    for (let hop = 0; ; hop++) {
      const response = await fetch(address, {
        redirect: 'manual',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { 'User-Agent': agent, Accept: formats.join(', ') },
        signal: controller.signal,
      })
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel()
        if (redirects.has(response.status)) {
          const next = response.headers.get('Location')
          if (hop >= 4 || !acceptsRedirect(source, parse(next))) {
            throw new RequestError(502, '图片来源重定向无效')
          }
          address = next
          continue
        }
        if ([404, 410].includes(response.status)) throw new RequestError(404, '来源未提供此图片')
        throw new RequestError(502, '图片来源暂时无法访问')
      }
      const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase()
      if (!formats.includes(type)) {
        await response.body.cancel()
        throw new RequestError(415, '图片来源返回了不支持的格式')
      }
      const bytes = await readLimited(response, MAX_UPLOAD_BYTES)
      imageExtension(bytes, type)
      validateDimensions(bytes, type)
      return { bytes, type }
    }
  } catch (error) {
    if (signal?.aborted) throw new RequestError(499, '已取消图片下载')
    if (controller.signal.aborted) throw new RequestError(504, '下载图片超时，请重试')
    if (error instanceof RequestError) throw error
    throw new RequestError(502, '无法下载此图片，请重试或手动上传')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}
