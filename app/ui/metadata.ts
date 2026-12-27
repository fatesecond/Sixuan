import type { Work } from './catalog'
import type { Match } from './discovery'

export const labels = {
  title: '作品名称',
  originalTitle: '原名',
  creator: '创作者',
  year: '年份',
  tags: '标签',
  website: '详情链接',
}
export type Field = keyof typeof labels
export type Values = Record<Field, string>
export const keys = Object.keys(labels) as Field[]

export function fromWork(w?: Work): Values {
  return {
    title: w?.title ?? '',
    originalTitle: w?.originalTitle ?? '',
    creator: w?.creator ?? '',
    year: w?.year ? String(w.year) : '',
    tags: w?.tags.join('、') ?? '',
    website: w?.website ?? '',
  }
}
export function propose(item: Match, previous: Values, editing: boolean) {
  const options: Values = {
    title: item.title.slice(0, 160),
    originalTitle: item.originalTitle.slice(0, 240),
    creator: item.creator.slice(0, 240),
    year: item.year ? String(item.year) : '',
    tags: item.tags
      .filter((tag) => tag.length <= 32)
      .slice(0, 20)
      .join('、'),
    website: item.sourceUrl,
  }
  const updated = { ...previous }
  for (const key of keys) {
    if (options[key] && (!previous[key].trim() || (!editing && key === 'title')))
      updated[key] = options[key]
  }
  return { options, updated, previous, item }
}
export type Proposal = ReturnType<typeof propose>

// Discard only values supplied by a previous selection. Never clear hand-edited fields.
export function clearProposal(values: Values, proposal?: Proposal) {
  const base = { ...values }
  if (proposal)
    for (const key of keys) {
      if (values[key] === proposal.options[key]) base[key] = proposal.previous[key]
    }
  return base
}
