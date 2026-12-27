// Normalise for comparison only. Store the spelling supplied by the user/source.
function normalize(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s\p{S}]/gu, '')
    .replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 96))
    .slice(0, 160)
}
function similarity(a, b) {
  if (!a || !b) return 0
  if (a === b) return 1
  if (b.includes(a)) return (b.startsWith(a) ? 0.72 : 0.6) + (0.17 * a.length) / b.length
  if (a.includes(b)) return 0.55 + (0.25 * b.length) / a.length
  if (
    Math.min(a.length, b.length) < 2 ||
    Math.abs(a.length - b.length) > Math.max(a.length, b.length) * 0.6
  )
    return 0
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const old = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
      diagonal = old
    }
  }
  return 1 - row[b.length] / Math.max(a.length, b.length)
}
const names = (item) =>
  [item.title, item.originalTitle, ...(item.aliases || [])].map(normalize).filter(Boolean)
function compatible(a, b) {
  if (a.key === b.key) return true
  if (a.category !== b.category || a.source === b.source || !a.year || a.year !== b.year) return false
  const sameName = [a.title, a.originalTitle]
    .map(normalize)
    .some((s) => s && [b.title, b.originalTitle].map(normalize).includes(s))
  const ca = normalize(a.creator),
    cb = normalize(b.creator)
  // Steam credits studios, Bangumi may only credit a director. Require both
  // localized AND original titles, not a single translated title, in that case.
  const bilingualGame =
    a.category === '游戏' &&
    a.originalTitle &&
    b.originalTitle &&
    normalize(a.title) !== normalize(a.originalTitle) &&
    normalize(a.title) === normalize(b.title) &&
    normalize(a.originalTitle) === normalize(b.originalTitle)
  return sameName && (bilingualGame || (ca && cb && (ca.includes(cb) || cb.includes(ca))))
}
export function rankMatches(items, { q, category, creator, year }) {
  const target = normalize(q),
    author = normalize(creator)
  const merged = []
  for (const v of items) {
    if (!v?.title || v.category !== category) continue
    const existing = merged.find((m) => compatible(m, v))
    if (!existing) {
      merged.push({ ...v, images: [...v.images], aliases: [...(v.aliases || [])], keys: [v.key] })
      continue
    }
    for (const art of v.images)
      if (!existing.images.some((image) => image.url === art.url)) existing.images.push(art)
    existing.aliases = [...new Set([...existing.aliases, ...(v.aliases || [])])]
    if (!existing.keys.includes(v.key)) existing.keys.push(v.key)
    if (!existing.creator || (v.source === 'Steam' && v.creator)) existing.creator = v.creator
    if (!existing.originalTitle) existing.originalTitle = v.originalTitle
  }
  const ranked = merged
    .map((item, i) => {
      const title = Math.max(...names(item).map((n) => similarity(target, n)), 0)
      const who = similarity(author, normalize(item.creator))
      const yearDiff = year && item.year ? Math.abs(year - item.year) : null
      const exact = title === 1
      const byCreator = similarity(target, normalize(item.creator))
      const points =
        Math.max(title * 100, byCreator * 66) +
        (author && item.creator ? who * 24 - 8 : 0) +
        (yearDiff === null ? 0 : yearDiff === 0 ? 24 : yearDiff === 1 ? -6 : -30) +
        (item.images.length ? 1 : 0) +
        (item.creator ? 1 : 0) +
        (item.year ? 1 : 0) -
        i * 0.28
      return { item, points, exact, who, yearDiff }
    })
    .sort((a, b) => b.points - a.points)
  const best = ranked[0]
  const confident =
    !!best &&
    target.length >= 2 &&
    best.exact &&
    best.yearDiff !== 1 &&
    (!year || best.yearDiff === 0) &&
    (!author || best.who >= 0.72) &&
    !ranked
      .slice(1)
      .some(
        (r) =>
          r.exact &&
          (!year || r.yearDiff === null || r.yearDiff === 0) &&
          (!author || !r.item.creator || r.who >= 0.6),
      )
  return ranked
    .filter((r) => r.points > 12)
    .slice(0, 12)
    .map(({ item }, i) => ({ ...item, confident: i === 0 && confident }))
}
