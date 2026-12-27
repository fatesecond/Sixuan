export type Crop = { x: number; y: number; zoom: number }
export type CoverArt = Crop & {
  source: string
  sourceUrl: string
  imageUrl: string
  license: string
  storage: 'cache' | 'linked' | 'upload' | 'confirmed'
  thumb?: string
  hd?: string
}
export interface Work {
  id: string
  title: string
  originalTitle: string
  category: string
  creator: string
  year: number
  score: number
  review: string
  tags: string[]
  cover: string
  coverArt?: CoverArt
  website?: string
  infoSource?: { source: string; sourceUrl: string; license: string }
  backdrop?: string
  featured?: boolean
  credit?: string
  backdropCredit?: string
  sourceUrl?: string
  addedAt: string
}

export const media = ['电影', '剧集', '游戏', '动画', '漫画', '小说', '音乐']
export const grades = [
  {
    min: 90,
    range: '90–100',
    name: '杰作',
    note: '在表达、技艺和创造力上都很突出，值得反复欣赏。',
  },
  { min: 80, range: '80–89', name: '力荐', note: '风格鲜明，整体完成度高，值得主动推荐。' },
  { min: 70, range: '70–79', name: '推荐', note: '有让人记住的段落或想法，尽管整体留有一些遗憾。' },
  { min: 60, range: '60–69', name: '尚可', note: '基本完成了想做的事。对题材有兴趣的话，可以一试。' },
  { min: 0, range: '0–59', name: '保留', note: '核心表达或完成度有较大不足，编辑持保留意见。' },
]
export const gradeOf = (score: number) => grades.find((g) => score >= g.min)!
export const sorts = {
  recent: '最近收录',
  highest: '评分最高',
  lowest: '评分最低',
  newest: '发行最新',
  oldest: '发行最早',
  title: '名称排序',
}
export type Sort = keyof typeof sorts
export type Filters = { grade: string; year: string; tag: string }
export const emptyFilters: Filters = { grade: '', year: '', tag: '' }
export const initialState = { category: '', search: '', sort: 'recent' as Sort, ...emptyFilters }
export type Query = typeof initialState

function textKey(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '')
}

export function selectWorks(works: Work[], query: Query) {
  const { category, grade, year, tag, sort } = query
  const words = query.search.trim().split(/\s+/).map(textKey).filter(Boolean)
  const filtered = works.filter((work) => {
    if (category && work.category !== category) return false
    if (grade && gradeOf(work.score).range !== grade) return false
    if (year && String(work.year) !== year) return false
    if (tag && !work.tags.includes(tag)) return false
    if (!words.length) return true
    const values = [
      work.title,
      work.originalTitle,
      work.creator,
      work.category,
      String(work.year),
      ...work.tags,
    ].map(textKey)
    return words.every((word) => values.some((value) => value.includes(word)))
  })
  const compare = (a: Work, b: Work) => {
    switch (sort) {
      case 'highest':
        return b.score - a.score
      case 'lowest':
        return a.score - b.score
      case 'newest':
        return b.year - a.year
      case 'oldest':
        return a.year - b.year
      case 'title': {
        const left = textKey(a.title)
        const right = textKey(b.title)
        return left < right ? -1 : left > right ? 1 : 0
      }
      default:
        return 0
    }
  }
  return filtered.sort(
    (a, b) =>
      compare(a, b) ||
      Date.parse(b.addedAt) - Date.parse(a.addedAt) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}

export function collect(works: Work[]) {
  return {
    categories: [...new Set([...media, ...works.map((w) => w.category)])],
    years: [...new Set(works.map((w) => w.year))].sort((a, b) => b - a).map(String),
    tags: [...new Set(works.flatMap((w) => w.tags))].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  }
}

export type Topic = { slug: string; title: string; count: number; cover: string }
export type CatalogPage = {
  works: Work[]
  page: number
  limit: number
  total: number
  index: ReturnType<typeof collect>
  featured: Work[]
  topics: Topic[]
}

export function queryFrom(params: URLSearchParams, rank: boolean) {
  const sort = params.get('sort') ?? ''
  const query: Query = {
    search: (params.get('search') ?? '').slice(0, 160),
    category: params.get('category') ?? '',
    tag: params.get('tag') ?? '',
    year: params.get('year') ?? '',
    grade: params.get('grade') ?? '',
    sort: rank ? 'highest' : Object.hasOwn(sorts, sort) ? (sort as Sort) : 'recent',
  }
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1)
  const size = Number(params.get('limit'))
  return {
    query,
    page: Number.isSafeInteger(page) ? page : 1,
    limit: Number.isInteger(size) && size > 0 ? Math.min(size, 60) : 24,
  }
}

export function queryString(query: Partial<Query>, page = 1, limit = 24) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value && !(key === 'sort' && value === 'recent')) params.set(key, value)
  }
  if (page > 1) params.set('page', String(page))
  if (limit !== 24) params.set('limit', String(limit))
  return params.size ? '?' + params : ''
}
