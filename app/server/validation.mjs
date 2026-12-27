export class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024

/** Matches the declared MIME type to a known binary image signature. */
export function imageExtension(bytes, contentType = '') {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new RequestError(413, '图片大小不能超过 8 MB')
  const type = (contentType ?? '').split(';', 1)[0].trim().toLowerCase()
  const head = String.fromCharCode(...bytes.subarray(0, 16))
  if (bytes.length >= 16) {
    if (type === 'image/jpeg' && head.startsWith('\xff\xd8\xff')) return 'jpg'
    if (type === 'image/png' && head.startsWith('\x89PNG\r\n\x1a\n')) return 'png'
    if (type === 'image/gif' && /^GIF8[79]a/.test(head)) return 'gif'
    if (type === 'image/webp' && head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'webp'
    if (type === 'image/avif' && /^ftypavi[fs]/.test(head.slice(4))) return 'avif'
  }
  throw new RequestError(415, '请上传有效的 JPEG、PNG、WebP、GIF 或 AVIF 图片')
}

function check(condition, message) {
  if (!condition) throw new RequestError(400, message)
}

function text(value, label, max, required = true) {
  check(typeof value === 'string', `${label}应为文本`)
  const content = value.trim()
  check(!required || content, `请填写${label}`)
  check(content.length <= max, `${label}不能超过 ${max} 个字符`)
  return content
}

function image(value, label, required = true, previous) {
  const src = text(value, label, 2048, required)
  if (!src) return ''
  const local = /^\/(?!\/)/.test(src)
  const remote = /^https?:\/\//i.test(src)
  check(
    (local || remote) && !/[\x00-\x1f\\]/.test(src) && URL.canParse(src, 'http://archive.local'),
    `${label}需使用站内路径或 HTTP(S) 地址`,
  )
  if (remote && src !== previous) {
    const u = new URL(src)
    check(
      u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.port &&
        /[.][a-z]{2,}$/i.test(u.hostname) &&
        !/(?:^|\.)(?:internal|local|localhost|test|lan|home|invalid|arpa)$/i.test(u.hostname),
      label + '需使用公开的 HTTPS 图片网址',
    )
  }
  return src
}

function external(value, label) {
  const link = text(value ?? '', label, 2048, false)
  if (!link) return ''
  check(URL.canParse(link), label + '无效')
  const u = new URL(link)
  check(u.protocol === 'https:' && !u.username && !u.password && !u.port, label + '必须使用 HTTPS 地址')
  return u.href
}

function variant(value) {
  if (!value) return ''
  check(
    typeof value === 'string' && /^\/uploads\/[a-f0-9-]{32,64}\.(webp|png|jpg)$/i.test(value),
    '图片衍生版本路径无效',
  )
  return value
}
function artwork(entry) {
  check(entry && typeof entry === 'object' && !Array.isArray(entry), '封面信息无效')
  const { x = 0.5, y = 0.5, zoom = 1 } = entry
  check(
    [x, y, zoom].every(Number.isFinite) && x >= 0 && x <= 1 && y >= 0 && y <= 1 && zoom >= 1 && zoom <= 3,
    '裁剪范围无效',
  )
  return {
    source: text(entry.source, '图片来源', 120),
    sourceUrl: external(entry.sourceUrl, '来源链接'),
    imageUrl: external(entry.imageUrl, '原图地址'),
    license: text(entry.license ?? '', '授权说明', 400, false),
    storage: ['cache', 'linked', 'upload', 'confirmed'].includes(entry.storage) ? entry.storage : 'linked',
    thumb: variant(entry.thumb),
    hd: variant(entry.hd),
    x,
    y,
    zoom,
  }
}

export function workFrom(input, existing = {}) {
  check(input && typeof input === 'object' && !Array.isArray(input), '作品数据格式有误')
  const data = { ...existing, ...input }
  const { year, score, tags = [], featured = false } = data
  check(Number.isInteger(year) && year >= 1 && year <= 9999, '请输入有效的发行年份')
  check(Number.isInteger(score) && score >= 0 && score <= 100, '评分应为 0 至 100 的整数')
  check(Array.isArray(tags) && tags.length <= 20, '每部作品最多添加 20 个标签')
  check(typeof featured === 'boolean', '精选状态格式有误')
  const art = Object.hasOwn(input, 'coverArt')
    ? input.coverArt
    : data.cover === existing.cover
      ? existing.coverArt
      : null
  const info = data.infoSource
  const website = external(data.website, '作品链接')
  return {
    ...(website ? { website } : {}),
    ...(info
      ? {
          infoSource: {
            source: text(info.source, '作品资料来源', 120),
            sourceUrl: external(info.sourceUrl, '资料链接'),
            license: text(info.license, '资料许可', 400, false),
          },
        }
      : {}),
    ...(art ? { coverArt: artwork(art) } : {}),
    id: existing.id ?? crypto.randomUUID(),
    title: text(data.title, '作品名称', 160),
    originalTitle: text(data.originalTitle ?? '', '原名', 240, false),
    category: text(data.category, '作品类型', 32),
    creator: text(data.creator, '创作者', 240),
    year,
    score,
    review: text(data.review, '简评', 4000),
    tags: [...new Set(tags.map((tag) => text(tag, '标签', 32)))],
    cover: image(data.cover, '封面', true, existing.cover),
    backdrop: image(data.backdrop ?? '', '横幅图', false, existing.backdrop),
    featured,
    addedAt: existing.addedAt ?? new Date().toISOString(),
  }
}
