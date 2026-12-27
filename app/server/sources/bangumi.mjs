// Bangumi: https://github.com/bangumi/api/blob/master/open-api/v0.yaml
const types = new Map([
  ['全部', [1, 2, 3, 4, 6]],
  ['小说', [1]],
  ['漫画', [1]],
  ['动画', [2]],
  ['音乐', [3]],
  ['游戏', [4]],
  ['电影', [6]],
  ['剧集', [6]],
])
const roles = {
  小说: ['作者', '原作'],
  漫画: ['作者', '原作', '作画'],
  动画: ['导演', '总导演', '监督', '动画制作'],
  音乐: ['艺术家', '歌手', '演唱', '作曲'],
  游戏: ['开发', '开发商', '开发者', '导演', '制作人'],
  电影: ['导演', '总导演'],
  剧集: ['主创', '总导演', '导演', '编剧'],
}
const rights = '图片版权归原权利人所有，使用前请确认授权。'
const text = (value) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '')
const unique = (values) => [...new Set(values.map(text).filter(Boolean))]
const yearOf = (value) => Number(text(value).match(/\b[1-9]\d{3}\b/)?.[0]) || null
const validID = (id) => Number.isSafeInteger(id) && id > 0
const normalize = (value) =>
  value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '')

// Exact localized titles, original names and aliases take precedence over fuzzy hits.
function ordered(items, query, promotePartial = true) {
  const key = normalize(query)
  function match(item) {
    const names = [item.title, item.originalTitle, ...item.aliases].map(normalize)
    if (names.includes(key)) return 0
    return promotePartial && names.some((name) => name.includes(key)) ? 1 : 2
  }
  return items.sort((a, b) => match(a) - match(b))
}

// A detail lookup may fail without losing valid hits from the search endpoint.
async function supplement(getJSON, url) {
  try {
    return await getJSON(url)
  } catch {
    return null
  }
}

// Books and live action each share a Bangumi type. An art book, stage play or
// variety show must not become a comic or TV series just because of its tags.
function categoryOf(item) {
  const platform = text(item.platform)
  switch (item.type) {
    case 1:
      if (platform === '漫画') return '漫画'
      if (['小说', '轻小说'].includes(platform)) return '小说'
      break
    case 2:
      return '动画'
    case 3:
      return '音乐'
    case 4:
      return '游戏'
    case 6:
      if (platform === '电影') return '电影'
      if (
        [
          '电视剧',
          '剧集',
          '日剧',
          '韩剧',
          '华语剧',
          '欧美剧',
          '其他剧',
          '港台剧',
          '国产剧',
          '网络剧',
        ].includes(platform)
      )
        return '剧集'
      break
  }
  return ''
}

function values(box, key) {
  if (!Array.isArray(box)) return []
  return unique(
    box
      .filter((field) => field?.key === key)
      .flatMap(({ value }) => (Array.isArray(value) ? value.map((part) => part?.v ?? part) : [value])),
  )
}

function creatorFor(category, names) {
  if (category === '漫画' && !names('作者').length) {
    return unique([...names('原作'), ...names('作画')]).join('、')
  }
  for (const role of roles[category]) {
    const people = names(role)
    if (people.length) return people.join('、')
  }
  return ''
}

function bangumiCover(item, sourceUrl, category) {
  const valid = (value) =>
    typeof value === 'string' &&
    /^https:\/\/lain\.bgm\.tv\/(?:r\/\d+\/)?pic\/cover\/[\w./-]+(?:\?[^#\s]*)?$/.test(value)
  const images = item.images || {}
  const url = [images.large, item.image, images.medium, images.common, images.small].find(valid)
  if (!url) return []
  const thumb = [images.common, images.small].find(valid)
  const kind = ['电影', '剧集'].includes(category) ? 'poster' : 'cover'
  return [
    {
      url,
      ...(thumb && thumb !== url ? { thumb } : {}),
      kind,
      source: 'Bangumi',
      sourceUrl,
      license: rights,
      policy: 'confirm',
    },
  ]
}

function subject(item, category) {
  const info = (key) => values(item.infobox, key)
  const originalTitle = text(item.name)
  const title = text(item.name_cn) || info('中文名')[0] || originalTitle
  const sourceUrl = 'https://bgm.tv/subject/' + item.id
  const aliases = info('别名').filter((name) => name !== title && name !== originalTitle)
  const genres = [...info('类型'), ...info('游戏类型')].flatMap((s) => s.split(/[、，,／/]/))
  const meta = Array.isArray(item.meta_tags) ? item.meta_tags : []
  const tags = unique([item.platform === '扩展包' ? '扩展包' : '', ...genres, ...meta])
    .filter((tag) => tag !== category && tag.length <= 32)
    .slice(0, 6)
  return {
    key: 'bangumi:' + item.id,
    category,
    title,
    originalTitle,
    aliases,
    year: yearOf(item.date),
    creator: creatorFor(category, info),
    tags,
    source: 'Bangumi',
    sourceUrl,
    license: 'CC BY-SA 3.0（已有版权的作品除外）',
    images: bangumiCover(item, sourceUrl, category),
  }
}

export async function bangumi(query, category, getJSON) {
  const type = types.get(category)
  if (!type || !text(query)) return []
  let keyword = text(query)
  const expansion = type.includes(4) && /(?:DLC|扩展包|资料片)$/i.test(keyword) && keyword.length > 3
  if (expansion) keyword = keyword.slice(0, -3).trim()
  if (type.includes(4) && (expansion || keyword !== '老头环'))
    keyword = keyword.replace(/^老头环/, '艾尔登法环')
  const response = await getJSON('https://api.bgm.tv/v0/search/subjects?limit=20', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ keyword, sort: 'match', filter: { type: expansion ? [4] : type, nsfw: false } }),
  })
  if (!Array.isArray(response?.data)) throw new Error('Bangumi 搜索响应格式异常')
  const items = []
  for (const item of response.data) {
    if (!validID(item?.id) || item.nsfw) continue
    const medium = categoryOf(item)
    if (!medium || (category !== '全部' && medium !== category)) continue
    if (expansion && !(medium === '游戏' && ['扩展包', 'DLC', '资料片'].includes(item.platform))) continue
    const result = subject(item, medium)
    if (result.title) items.push(result)
  }
  ordered(items, keyword)
  // One optional lookup only. Credits are not always copied into the infobox.
  const missing = items.slice(0, 3).find((work) => !work.creator)
  if (missing) {
    const id = missing.key.split(':')[1]
    const people = await supplement(getJSON, 'https://api.bgm.tv/v0/subjects/' + id + '/persons')
    if (Array.isArray(people)) {
      missing.creator = creatorFor(missing.category, (role) =>
        unique(people.filter((person) => person?.relation === role).map((person) => person.name)),
      )
    }
  }
  return items
}

function steamItem(item) {
  const sourceUrl = 'https://store.steampowered.com/app/' + item.id + '/'
  const prefix =
    'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/' + item.id + '/library_600x900'
  return {
    key: 'steam:' + item.id,
    category: '游戏',
    title: text(item.name),
    originalTitle: '',
    aliases: [],
    year: null,
    creator: '',
    tags: [],
    source: 'Steam',
    sourceUrl,
    license: 'Steam 商店资料，权利归原权利人所有。',
    images: ['_2x.jpg', '.jpg'].map((suffix) => ({
      url: prefix + suffix,
      kind: 'cover',
      source: 'Steam',
      sourceUrl,
      license: rights,
      policy: 'confirm',
    })),
  }
}

export async function steam(query, category, getJSON) {
  if (!['全部', '游戏'].includes(category) || !text(query)) return []
  const term = text(query)
    .replace(/^老头环/, '艾尔登法环')
    .replace(/^空洞骑士/, 'Hollow Knight')
  const store = 'https://store.steampowered.com/api/'
  const response = await getJSON(
    store + 'storesearch/?term=' + encodeURIComponent(term) + '&l=schinese&cc=cn',
  )
  if (!Array.isArray(response?.items)) throw new Error('Steam 搜索响应格式异常')
  const games = response.items.filter(
    (item) =>
      item?.type === 'app' &&
      validID(item.id) &&
      text(item.name) &&
      !item.streamingvideo &&
      !/(?:\bsoundtrack\b|原声带|原声音乐)/i.test(item.name),
  )
  // For an English search, a partially matching English DLC title must not
  // displace the localized base game that Steam returned first.
  const results = ordered(games.map(steamItem), term, false)
  if (!results.length) return []
  // English details supplement the localized name. Never borrow the base game's
  // credits, date or artwork for a DLC, even when Steam also returns fullgame.
  const best = results[0]
  if (text(query) !== term && normalize(best.title) === normalize(term)) best.aliases.push(text(query))
  const id = best.key.split(':')[1]
  const url =
    store + 'appdetails/?appids=' + id + '&l=english&cc=cn&filters=basic,release_date,developers,genres'
  const detail = (await supplement(getJSON, url))?.[id]
  if (detail?.success && detail.data) {
    const data = detail.data
    best.originalTitle = text(data.name)
    best.year = yearOf(data.release_date?.date)
    best.creator = Array.isArray(data.developers) ? unique(data.developers).join('、') : ''
    const genres = Array.isArray(data.genres) ? data.genres.map((genre) => genre?.description) : []
    best.tags = unique([data.type === 'dlc' ? '扩展包' : '', ...genres])
  }
  return results
}
