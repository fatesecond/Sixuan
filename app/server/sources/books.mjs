const library = 'Open Library'
const museum = '芝加哥艺术博物馆'
const builtIn = new Set(['全部', '小说', '漫画', '游戏', '电影', '剧集', '动画', '音乐'])
const coverRights = '封面版权归原权利人，使用前请确认授权'
const publicDomain = 'CC0 1.0'

const text = (value) => (typeof value === 'string' ? value.trim() : '')
const strings = (items) => (Array.isArray(items) ? items.map(text).filter(Boolean) : [])
const unique = (values) => [...new Set(values.filter(Boolean))]
const year = (n) => (Number.isInteger(n) && n >= 1 && n <= 9999 ? n : null)
const han = (value) => /\p{Script=Han}/u.test(value)

// Use recognized subject headings. Open Library also returns catalog codes and
// very long free-text subjects which don't make useful tags.
const labels = new Map([
  ['science fiction', '科幻'],
  ['fantasy', '奇幻'],
  ['fantasy fiction', '奇幻'],
  ['historical fiction', '历史'],
  ['detective and mystery stories', '推理'],
  ['romance fiction', '爱情'],
  ['horror tales', '恐怖'],
  ['magical realism', '魔幻现实主义'],
  ['adventure stories', '冒险'],
  ['coming of age', '成长'],
  ['dystopias', '反乌托邦'],
  ['impressionism', '印象派'],
  ['post-impressionism', '后印象派'],
  ['realism', '现实主义'],
  ['oil on canvas', '布面油画'],
  ['painting', '绘画'],
  ['landscapes', '风景'],
  ['portraits', '肖像'],
  ['still lifes', '静物'],
  ['sculpture', '雕塑'],
])

function tags(items, includeUntranslated = false) {
  return unique(
    strings(items).map(
      (item) =>
        labels.get(item.toLowerCase()) ||
        ((includeUntranslated || han(item)) && item.length <= 32 ? item : ''),
    ),
  ).slice(0, 5)
}

function author(name) {
  // Some Chinese editions include a bookseller prefix and publishing credits.
  return name
    .replace(/^\S*书店\S*\s+/u, '')
    .replace(/\s+(?:原著|著|编著)(?:[，,；;].*)?$/u, '')
    .trim()
}

function bookCover(cover, path) {
  const base = 'https://covers.openlibrary.org/b/id/' + cover
  return {
    url: base + '-L.jpg?default=false',
    thumb: base + '-M.jpg?default=false',
    kind: 'cover',
    source: library,
    sourceUrl: 'https://openlibrary.org' + path,
    license: coverRights,
    policy: 'confirm',
  }
}

const validCover = (cover) => Number.isSafeInteger(cover) && cover > 0 && cover < 1e10
const editionKey = /^\/books\/OL[1-9]\d*M$/

export async function bookGallery(key, getJSON) {
  const id = /^openlibrary:(OL[1-9]\d{0,11}W)$/.exec(text(key))?.[1]
  if (!id) return []
  const path = '/works/' + id
  const result = await getJSON('https://openlibrary.org' + path + '/editions.json?limit=12')
  if (result?.error || !Array.isArray(result?.entries)) throw new Error('Open Library 返回的版本信息无效')
  const images = []
  const seen = new Set()
  for (const edition of result.entries.slice(0, 12)) {
    if (!editionKey.test(text(edition?.key)) || seen.has(edition.key)) continue
    if (!Array.isArray(edition.works) || !edition.works.some((work) => work?.key === path)) continue
    const cover = Array.isArray(edition.covers) && edition.covers.find(validCover)
    if (!cover || seen.has(cover)) continue
    seen.add(cover)
    seen.add(edition.key)
    images.push(bookCover(cover, text(edition.key)))
  }
  return images
}

function bookResult(work, chinese) {
  const id = /^(?:\/works\/)?(OL\d+W)$/.exec(text(work?.key))?.[1]
  const editions = Array.isArray(work?.editions?.docs) ? work.editions.docs : []
  const editionTitles = strings(editions.map((edition) => edition?.title))
  const main = text(work?.title)
  const title = (chinese && editionTitles.find(han)) || main || editionTitles[0]
  if (!id || !title) return null

  const sourceUrl = 'https://openlibrary.org/works/' + id
  const images = []
  const seen = new Set()
  // Include the matching edition and work covers without extra API calls.
  for (const record of [...editions, work]) {
    const cover = record?.cover_i
    if (!validCover(cover) || seen.has(cover)) continue
    seen.add(cover)
    const key = text(record.key)
    images.push(bookCover(cover, editionKey.test(key) ? key : '/works/' + id))
  }

  return {
    key: 'openlibrary:' + id,
    category: '小说',
    title,
    originalTitle: main === title ? '' : main,
    aliases: unique([main, ...editionTitles]).filter((name) => name !== title),
    year: year(work.first_publish_year),
    creator: unique(strings(work.author_name).map(author)).join('、'),
    tags: tags(work.subject),
    source: library,
    sourceUrl,
    license: coverRights,
    images,
  }
}

// https://openlibrary.org/dev/docs/api/search
// https://openlibrary.org/dev/docs/api/covers
export async function books(query, category, getJSON) {
  const term = text(query)
    .replace(/^《(.+)》$/u, '$1')
    .trim()
  if (category !== '小说' || !term) return []
  const chinese = han(term)
  // An unqualified query shorter than three characters is rejected with HTTP 422.
  const literal = JSON.stringify(term)
  const q = [...term].length < 3 ? `title:${literal} OR author:${literal}` : term
  const params = new URLSearchParams({
    q,
    lang: chinese ? 'zh' : 'en',
    limit: '8',
    fields:
      'key,title,author_name,first_publish_year,cover_i,subject,editions,editions.key,editions.title,editions.cover_i',
  })
  const result = await getJSON('https://openlibrary.org/search.json?' + params)
  if (result?.error || !Array.isArray(result?.docs)) throw new Error('Open Library 返回的书目数据无效')
  return result.docs.map((work) => bookResult(work, chinese)).filter(Boolean)
}

function artworkResult(item, category) {
  const title = text(item?.title)
  if (item?.is_public_domain !== true || !title || !Number.isSafeInteger(item.id) || item.id <= 0)
    return null
  const sourceUrl = 'https://www.artic.edu/artworks/' + item.id
  const image = text(item.image_id)
  const images = []
  if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(image)) {
    const base = 'https://www.artic.edu/iiif/2/' + image + '/full/'
    images.push({
      url: base + '1200,/0/default.jpg',
      thumb: base + '400,/0/default.jpg',
      kind: 'cover',
      source: museum,
      sourceUrl,
      license: publicDomain,
      policy: 'cache',
    })
  }
  return {
    key: 'artic:' + item.id,
    category,
    title,
    originalTitle: '',
    aliases: unique(strings(item.alt_titles)).filter((name) => name !== title),
    year: year(item.date_end) ?? year(item.date_start),
    creator: text(item.artist_title) || text(item.artist_display),
    tags: tags([item.style_title, item.classification_title, ...strings(item.subject_titles)], true),
    source: museum,
    sourceUrl,
    license: publicDomain,
    images,
  }
}

// https://api.artic.edu/docs/ — request public-domain works and also verify
// each result individually. The separately licensed description is not fetched.
export async function art(query, category, getJSON) {
  const q = text(query)
  if (!q || !text(category) || builtIn.has(category)) return []
  const params = new URLSearchParams({
    q,
    limit: '8',
    'query[term][is_public_domain]': 'true',
    fields:
      'id,title,alt_titles,artist_title,artist_display,date_start,date_end,image_id,is_public_domain,style_title,classification_title,subject_titles',
  })
  const result = await getJSON('https://api.artic.edu/api/v1/artworks/search?' + params)
  if (result?.error || !Array.isArray(result?.data)) throw new Error('芝加哥艺术博物馆返回的藏品数据无效')
  return result.data.map((item) => artworkResult(item, category)).filter(Boolean)
}
