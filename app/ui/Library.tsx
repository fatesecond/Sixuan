import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, LayoutGrid, List, SlidersHorizontal, X } from 'lucide-react'
import {
  emptyFilters,
  grades,
  sorts,
  type Query,
  type Filters,
  type Sort,
  type collect,
  type Topic,
} from './catalog'
import { mediaUrl } from './navigation'
import { Modal } from './Parts'

type Index = ReturnType<typeof collect>
type Update = (q: Partial<Query>) => void

function FilterDialog({
  index,
  current,
  apply,
  close,
}: {
  index: Index
  current: Filters
  apply: Update
  close: () => void
}) {
  const [filters, set] = useState<Filters>({ grade: current.grade, year: current.year, tag: current.tag })
  const field = (key: keyof Filters, title: string, values: string[]) => (
    <fieldset>
      <legend>{title}</legend>
      <div className={'filter-set ' + key + '-set'}>
        {['', ...values].map((value) => (
          <button
            key={value}
            aria-pressed={filters[key] === value}
            onClick={() => set({ ...filters, [key]: filters[key] === value ? '' : value })}
          >
            {value || '全部'}
          </button>
        ))}
      </div>
    </fieldset>
  )
  return (
    <Modal kind="filter-dialog" label="筛选作品" close={close}>
      <h2>筛选作品</h2>
      <div className="filter-fields">
        {field(
          'grade',
          '编辑评分',
          grades.map((g) => g.range),
        )}
        {field('year', '发行年份', index.years)}
        {field('tag', '标签', index.tags)}
      </div>
      <div className="filter-buttons">
        <button className="secondary" onClick={() => set(emptyFilters)}>
          重置
        </button>
        <button
          className="primary"
          onClick={() => {
            apply(filters)
            close()
          }}
        >
          确认筛选
        </button>
      </div>
    </Modal>
  )
}

function Menu({ label, children }: { label: string; children: ReactNode }) {
  const [active, setActive] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!active) return
    function away(e: Event) {
      if (!container.current?.contains(e.target as Node)) setActive(false)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') setActive(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('focusin', away)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('focusin', away)
      document.removeEventListener('keydown', key)
    }
  }, [active])
  return (
    <div className="drop" ref={container}>
      <button className="tool-trigger" aria-expanded={active} onClick={() => setActive(!active)}>
        {label}
        <ChevronDown size={15} />
      </button>
      {active && (
        <div className="choices" onClick={() => setActive(false)}>
          {children}
        </div>
      )}
    </div>
  )
}

export function Toolbar({
  index,
  query,
  update,
  list,
  setList,
  rank,
  count,
}: {
  index: Index
  query: Query
  update: Update
  list: boolean
  setList: (value: boolean) => void
  rank: boolean
  count: number
}) {
  const [filtering, setFiltering] = useState(false)
  const active = (['grade', 'year', 'tag'] as const).filter((key) => query[key])
  const showCount = active.length || query.category || query.search
  return (
    <>
      <div className="toolbar">
        <div
          className={'category-set' + (index.categories.length <= 7 ? ' standard' : '')}
          role="group"
          aria-label="作品分类"
        >
          {['', ...index.categories].map((category) => (
            <button
              key={category}
              onClick={(e) => {
                update({ category })
                e.currentTarget.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' })
              }}
              aria-pressed={category === query.category}
            >
              {category || '全部'}
            </button>
          ))}
        </div>
        <div className="tools">
          <button className="tool-trigger" aria-label="筛选" onClick={() => setFiltering(true)}>
            <SlidersHorizontal size={17} strokeWidth={1.8} /> 筛选
            {active.length > 0 && <b>{active.length}</b>}
          </button>
          {rank ? (
            <Menu label={query.year ? query.year + ' 年' : '全部年份'}>
              {['', ...index.years].map((year) => (
                <button key={year} onClick={() => update({ year })}>
                  {year || '全部年份'}
                  {query.year === year && <Check size={16} />}
                </button>
              ))}
            </Menu>
          ) : (
            <Menu label={sorts[query.sort]}>
              {(Object.keys(sorts) as Sort[]).map((sort) => (
                <button key={sort} onClick={() => update({ sort })}>
                  {sorts[sort]}
                  {sort === query.sort && <Check size={16} />}
                </button>
              ))}
            </Menu>
          )}
          {!rank && (
            <div className="view-select">
              <button
                className="icon"
                aria-label="网格视图"
                title="网格视图"
                aria-pressed={!list}
                onClick={() => setList(false)}
              >
                <LayoutGrid size={19} strokeWidth={list ? 1.8 : 2} fill={!list ? 'currentColor' : 'none'} />
              </button>
              <button
                className="icon"
                aria-label="列表视图"
                title="列表视图"
                aria-pressed={list}
                onClick={() => setList(true)}
              >
                <List size={22} strokeWidth={list ? 2.4 : 1.8} />
              </button>
            </div>
          )}
        </div>
      </div>
      {!!showCount && (
        <div className="applied" aria-live="polite">
          <span>{count} 部作品</span>
          {active.map((key) => (
            <button key={key} onClick={() => update({ [key]: '' })}>
              {query[key]}
              {key === 'year' ? ' 年' : key === 'grade' ? ' 分' : ''}
              <X size={13} />
            </button>
          ))}
          {active.length > 1 && (
            <button className="reset" onClick={() => update(emptyFilters)}>
              清除筛选
            </button>
          )}
        </div>
      )}
      {filtering && (
        <FilterDialog index={index} current={query} apply={update} close={() => setFiltering(false)} />
      )}
    </>
  )
}

export function Topics({ topics, open }: { topics: Topic[]; open: (s: string) => void }) {
  return (
    <div className="topic-grid">
      {topics.map((topic) => {
        if (!topic.count) return null
        const cover = mediaUrl(topic.cover)
        return (
          <a
            key={topic.slug}
            className="topic"
            href={'/topics/' + topic.slug}
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              open(topic.slug)
            }}
          >
            {cover && (
              <img
                src={cover}
                key={cover}
                alt=""
                onError={(e) => {
                  e.currentTarget.hidden = true
                }}
              />
            )}
            <span>
              <strong>{topic.title}</strong>
              {topic.count} 部作品
            </span>
          </a>
        )
      })}
    </div>
  )
}

export function Pagination({
  page,
  limit,
  total,
  move,
}: {
  page: number
  limit: number
  total: number
  move: (page: number, limit: number) => void
}) {
  const pages = Math.ceil(total / limit)
  if (total <= Math.min(limit, 24)) return null
  return (
    <nav className="pagination" aria-label="作品分页">
      <span>共 {total} 部</span>
      <div>
        <button type="button" onClick={() => move(page - 1, limit)} disabled={page <= 1}>
          上一页
        </button>
        <span aria-live="polite">
          {page} / {pages}
        </span>
        <button type="button" onClick={() => move(page + 1, limit)} disabled={page >= pages}>
          下一页
        </button>
      </div>
      <select aria-label="每页数量" value={limit} onChange={(e) => move(1, Number(e.target.value))}>
        {[...new Set([24, 48, 60, limit])]
          .sort((a, b) => a - b)
          .map((n) => (
            <option key={n} value={n}>
              每页 {n} 部
            </option>
          ))}
      </select>
    </nav>
  )
}
