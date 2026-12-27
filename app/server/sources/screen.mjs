const tvAPI = 'https://api.tvmaze.com'
const musicRoot = 'https://musicbrainz.org'
const tvLicense = 'CC BY-SA 4.0'
const coverLicense = '封面版权归原权利人，保存前请确认使用权'
const isMBID = (id) => typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)

const text = (value) => (typeof value === 'string' ? value.trim() : '')
const list = (value) => (Array.isArray(value) ? value : [])
const unique = (values) => [...new Set(values.map(text).filter(Boolean))]
const year = (date) => Number(text(date).match(/^(\d{4})(?:-|$)/)?.[1]) || null

const tvGenres = new Map(
  Object.entries({
    Action: '动作',
    Adventure: '冒险',
    Anime: '动画',
    Comedy: '喜剧',
    Crime: '犯罪',
    Drama: '剧情',
    Family: '家庭',
    Fantasy: '奇幻',
    History: '历史',
    Horror: '恐怖',
    Legal: '律政',
    Medical: '医疗',
    Music: '音乐',
    Mystery: '悬疑',
    Romance: '爱情',
    'Science-Fiction': '科幻',
    Sports: '运动',
    Supernatural: '超自然',
    Thriller: '惊悚',
    War: '战争',
    Western: '西部',
    Espionage: '谍战',
    'Dark Comedy': '黑色幽默',
  }),
)

function tvImageURL(value) {
  return /^https:\/\/static\.tvmaze\.com\/uploads\/images\/[\w-]+\/\d+\/\d+\.(?:jpe?g|png|webp)$/i.test(
    text(value),
  )
    ? text(value)
    : ''
}

function poster(original, medium, sourceUrl) {
  const thumb = tvImageURL(medium)
  const url = tvImageURL(original) || thumb
  return url
    ? {
        url,
        thumb: thumb || url,
        kind: 'poster',
        source: 'TVmaze',
        sourceUrl,
        license: 'TVmaze 允许缓存，海报版权归原权利人',
        policy: 'cache',
      }
    : null
}

function showCandidate(show) {
  const title = text(show?.name)
  if (!title || !Number.isSafeInteger(show.id) || show.id <= 0) return null
  const base = `https://www.tvmaze.com/shows/${show.id}`
  const sourceUrl = text(show.url).startsWith(base + '/') ? show.url : base
  const image = poster(show.image?.original, show.image?.medium, sourceUrl)
  return {
    key: 'tvmaze:' + show.id,
    category: '剧集',
    title,
    originalTitle: title,
    aliases: [],
    year: year(show.premiered),
    creator: '',
    tags: unique(list(show.genres).map((name) => tvGenres.get(name) ?? name)).slice(0, 5),
    source: 'TVmaze',
    sourceUrl,
    license: tvLicense,
    images: image ? [image] : [],
  }
}

// A single optional detail request supplies both the credits and international titles.
function addShowDetails(work, embedded) {
  const names = list(embedded?.akas).flatMap((aka) =>
    text(aka?.name)
      .split(/\s+\/\s+/)
      .map((name) => ({ name, code: aka?.country?.code })),
  )
  const chinese = ['CN', 'TW', 'HK'].flatMap((code) =>
    names
      .filter((item) => item.code === code && /\p{Script=Han}/u.test(item.name))
      .map((item) => item.name),
  )
  if (chinese.length) work.title = chinese[0]
  work.aliases = unique([...chinese, ...names.map((item) => item.name)])
    .filter((name) => name !== work.title && name !== work.originalTitle)
    .slice(0, 16)
  for (const role of ['Creator', 'Developer', 'Director', 'Writer']) {
    const credits = unique(
      list(embedded?.crew)
        .filter((entry) => entry?.type === role)
        .map((entry) => entry.person?.name),
    )
    if (credits.length) {
      work.creator = credits.slice(0, 3).join('、')
      break
    }
  }
}

export async function tvmaze(query, category, getJSON) {
  if (!text(query) || (category !== '全部' && category !== '剧集')) return []
  const results = await getJSON(`${tvAPI}/search/shows?` + new URLSearchParams({ q: text(query) }))
  if (!Array.isArray(results)) throw new Error('TVmaze 检索结果格式错误')
  const works = results
    .map((row) => showCandidate(row?.show))
    .filter(Boolean)
    .slice(0, 10)
  if (works.length) {
    const id = works[0].key.slice('tvmaze:'.length)
    try {
      const details = await getJSON(`${tvAPI}/shows/${id}?embed[]=akas&embed[]=crew`)
      if (details?.id === Number(id)) addShowDetails(works[0], details._embedded)
    } catch {
      // Search already succeeded. Keep the original result if details are unavailable.
    }
  }
  return works
}

const albumTypes = new Map(
  Object.entries({
    Album: '专辑',
    Compilation: '精选集',
    Soundtrack: '原声',
    Live: '现场',
    Remix: '混音',
    'DJ-mix': 'DJ 混音',
    'Mixtape/Street': '混音带',
    Demo: '样带',
  }),
)

function simplified(aliases) {
  return text(
    list(aliases).find(
      (alias) => /^zh[-_](?:Hans|CN)(?:[-_]|$)/i.test(alias?.locale) && alias.primary !== false,
    )?.name,
  )
}

function frontCover(type, id) {
  const image = `https://coverartarchive.org/${type}/${id}/front`
  return {
    url: image + '-1200',
    thumb: image + '-250',
    kind: 'cover',
    source: 'Cover Art Archive',
    sourceUrl: `${musicRoot}/${type}/${id}`,
    license: coverLicense,
    policy: 'confirm',
  }
}

function albumCandidate(group) {
  const originalTitle = text(group?.title)
  if (!originalTitle || !isMBID(group.id)) return null
  const title = simplified(group.aliases) || originalTitle
  const aliases = unique([
    ...list(group.aliases).map((alias) => alias?.name),
    ...list(group.releases).map((release) => release?.title),
  ])
    .filter((alias) => alias !== title && alias !== originalTitle)
    .slice(0, 12)
  const creator = unique(
    list(group['artist-credit']).map(
      (credit) => simplified(credit?.artist?.aliases) || text(credit?.name) || text(credit?.artist?.name),
    ),
  )
    .slice(0, 4)
    .join('、')
  const tags = unique(
    [group['primary-type'], ...list(group['secondary-types'])].map((type) => albumTypes.get(type)),
  )
  // Cover Art Archive represents a release group by its front cover. Resolve it
  // lazily instead of making a request per album during type-ahead.
  const image = frontCover('release-group', group.id)
  return {
    key: 'musicbrainz:' + group.id,
    category: '音乐',
    title,
    originalTitle,
    aliases,
    year: year(group['first-release-date']),
    creator,
    tags,
    source: 'MusicBrainz',
    sourceUrl: image.sourceUrl,
    license: 'CC0 1.0',
    images: [image],
  }
}

export async function music(query, category, getJSON) {
  if (!text(query) || (category !== '全部' && category !== '音乐')) return []
  // Keep user input inside a literal Lucene phrase, including quotes and slashes.
  const term = '"' + text(query).replace(/[\\"]/g, '\\$&') + '"'
  const params = new URLSearchParams({
    query: `(releasegroup:${term}^4 OR artist:${term} OR alias:${term}^2) AND primarytype:album`,
    fmt: 'json',
    limit: '10',
  })
  const data = await getJSON(musicRoot + '/ws/2/release-group?' + params)
  const groups = data?.['release-groups']
  if (!Array.isArray(groups)) throw new Error('MusicBrainz 检索结果格式错误')
  return groups.map(albumCandidate).filter(Boolean).slice(0, 10)
}

async function postersForShow(id, getJSON) {
  const rows = await getJSON(`${tvAPI}/shows/${id}/images`)
  if (!Array.isArray(rows)) throw new Error('TVmaze 海报数据格式错误')
  const area = (row) => {
    const image = row.resolutions?.original
    return image?.width * image?.height || 0
  }
  const posters = rows
    .filter((row) => row?.type === 'poster')
    .sort((a, b) => Number(b.main === true) - Number(a.main === true) || area(b) - area(a))
  const images = new Map()
  for (const row of posters) {
    const image = poster(
      row.resolutions?.original?.url,
      row.resolutions?.medium?.url,
      `https://www.tvmaze.com/shows/${id}`,
    )
    if (image && !images.has(image.url)) images.set(image.url, image)
    if (images.size === 12) break
  }
  return [...images.values()]
}

const normalizedTitle = (value) => text(value).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')

async function coversForAlbum(id, getJSON) {
  // Browse releases linked to this exact group. The embedded cover flags
  // tell us which editions have art without querying each release individually.
  const params = new URLSearchParams({
    'release-group': id,
    inc: 'release-groups',
    status: 'official',
    limit: '25',
    fmt: 'json',
  })
  const data = await getJSON(musicRoot + '/ws/2/release?' + params)
  if (!Array.isArray(data?.releases)) throw new Error('MusicBrainz 发行版数据格式错误')
  const ids = new Set()
  for (const release of data.releases) {
    const group = release?.['release-group']
    const art = release?.['cover-art-archive']
    if (group?.id !== id || release.status !== 'Official' || !isMBID(release.id)) continue
    if (!text(group.title) || normalizedTitle(group.title) !== normalizedTitle(release.title)) continue
    if (art?.front !== true || art.darkened || art.artwork === false) continue
    ids.add(release.id)
    if (ids.size === 6) break
  }
  return [...ids].map((releaseId) => frontCover('release', releaseId))
}

export async function screenGallery(key, getJSON) {
  if (typeof key !== 'string') return []
  const tv = /^tvmaze:([1-9]\d{0,9})$/.exec(key)
  if (tv) return postersForShow(tv[1], getJSON)
  if (!key.startsWith('musicbrainz:')) return []
  const id = key.slice('musicbrainz:'.length)
  return isMBID(id) ? coversForAlbum(id.toLowerCase(), getJSON) : []
}
