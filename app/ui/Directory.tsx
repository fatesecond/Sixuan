import { useEffect, useRef } from 'react'
import { ChevronLeft } from 'lucide-react'
import { collect, queryFrom, queryString, selectWorks, type CatalogPage, type Query } from './catalog'
import { Cards, Empty, Spotlight, type Actions } from './Parts'
import { Pagination, Toolbar, Topics } from './Library'
import { BookmarkTools, type useFavorites } from './Favorites'
import { paths, useResource } from './navigation'

export function Failure({
  retry,
  missing,
  home,
}: {
  retry: () => void
  missing?: string
  home: () => void
}) {
  return (
    <div role="alert" className="empty">
      <p>{missing || '暂时无法载入，请检查网络连接。'}</p>
      {missing ? (
        <button className="secondary" onClick={home}>
          返回作品库
        </button>
      ) : (
        <button className="secondary" onClick={retry}>
          重新载入
        </button>
      )}
    </div>
  )
}

export function Loading() {
  return <div className="loading" role="status" aria-label="正在载入" />
}

type Props = {
  url: URL
  go: (to: string, replace?: boolean, preserveScroll?: boolean) => void
  actions: Actions
  favorites: ReturnType<typeof useFavorites>
  list: boolean
  setList: (value: boolean) => void
}

export function Directory({ url, go, actions, list, setList, favorites }: Props) {
  const path = url.pathname.replace(/\/+$/, '') || '/'
  const saved = path === '/saved'
  const rank = path === '/ranking'
  const { query, page, limit } = queryFrom(url.searchParams, rank)
  const slug = path.startsWith('/topics/') ? path.slice(8) : ''
  const params = new URLSearchParams(queryString(query, page, limit))
  if (slug) params.set('topic', slug)
  const live = useResource<CatalogPage>(saved ? '' : '/api/works' + (params.size ? '?' + params : ''))
  const previousTopic = useRef('')
  const available = live.data?.topics.some((topic) => topic.slug === slug)
  // An already open topic can disappear when its last work is withdrawn.
  // Never close a detail dialog on top of it, and keep direct 404s explanatory.
  useEffect(() => {
    if (!slug || available) previousTopic.current = slug
    else if (
      previousTopic.current === slug &&
      (available === false || live.error === 404) &&
      location.pathname === path
    )
      go('/topics', true)
  }, [available, live.error, slug, path, go, url])
  const home = () => go('/')
  const clean = () => go(path)
  const searching = !!query.search.trim()
  const filtered = !!(searching || query.category || query.grade || query.tag || query.year)
  const update = (patch: Partial<Query>) =>
    go(path + queryString({ ...query, ...patch }, 1, limit), false, true)

  let data = live.data
  let unavailable: string[] = []
  if (saved) {
    const items = favorites.works
    if (favorites.error) return <Failure retry={favorites.retry} home={home} />
    if (!items) return <Loading />
    const valid = new Set(items.map((w) => w.id))
    const hidden = filtered ? [] : favorites.ids.filter((id) => !valid.has(id))
    const ordered = selectWorks(items, query)
    const total = ordered.length + hidden.length
    const current = Math.min(page, Math.max(1, Math.ceil(total / limit)))
    const offset = (current - 1) * limit
    unavailable = hidden.slice(
      Math.max(0, offset - ordered.length),
      Math.max(0, offset + limit - ordered.length),
    )
    data = {
      works: ordered.slice(offset, offset + limit),
      total,
      page: current,
      limit,
      index: collect(items),
      featured: [],
      topics: [],
    }
  }
  if (live.error)
    return (
      <Failure retry={live.retry} home={home} missing={live.error === 404 ? '专题暂不可用' : undefined} />
    )
  if (!data) return <Loading />
  const topic = data.topics.find((t) => t.slug === slug)
  if (slug && !topic) return <Failure retry={live.retry} missing="专题暂不可用" home={home} />
  const topics = path === '/topics'
  const title = topic?.title || (searching && path === '/' ? '搜索结果' : paths[path])
  const showHero = path === '/' && page === 1 && !filtered && !!data.featured.length
  const current = data.page
  const empty = !data.total && !filtered

  return (
    <>
      {showHero && <Spotlight items={data.featured} actions={actions} />}
      <section className={'library' + (showHero ? ' with-hero' : '')} aria-label={title}>
        {!showHero && (
          <div className="section-title">
            {slug && (
              <button className="icon" onClick={() => go('/topics')} aria-label="全部专题">
                <ChevronLeft />
              </button>
            )}
            <h1>{title}</h1>
            {saved && <span>{favorites.owner ? '账号收藏' : '本机收藏'}</span>}
            {!topics && !saved && !filtered && <span>{data.total} 部作品</span>}
            {searching && (
              <button className="query-token" onClick={() => update({ search: '' })}>
                {query.search}
                <span aria-label="清除搜索">×</span>
              </button>
            )}
          </div>
        )}
        {rank && <p className="section-note">按编辑评分排列，同分作品按首次发布时间由近到远排列。</p>}
        {saved && (
          <BookmarkTools
            key={favorites.owner || 'guest'}
            favorites={favorites}
            login={() => go('/account/login?next=%2Fsaved')}
          />
        )}
        {topics ? (
          data.topics.length ? (
            <Topics topics={data.topics} open={(slug) => go('/topics/' + slug)} />
          ) : (
            <div className="empty">
              <p>暂无公开专题</p>
              <button className="secondary" onClick={home}>
                返回作品库
              </button>
            </div>
          )
        ) : (
          <>
            {(!saved || !empty) && (
              <Toolbar
                index={data.index.categories.length ? data.index : collect([])}
                query={query}
                update={update}
                list={list}
                setList={setList}
                rank={rank}
                count={data.total}
              />
            )}
            {data.works.length > 0 && (
              <Cards
                works={data.works}
                actions={actions}
                list={list || rank}
                rank={rank}
                offset={(current - 1) * data.limit}
              />
            )}
            {unavailable.map((id) => (
              <div className="unavailable" key={id}>
                <span>作品暂不可用</span>
                <button
                  className="secondary"
                  disabled={favorites.blocked}
                  onClick={() => favorites.toggle(id)}
                >
                  移除收藏
                </button>
              </div>
            ))}
            {!data.works.length &&
              !unavailable.length &&
              (empty && !saved ? (
                <div className="empty empty-library">
                  <h2>暂无公开作品</h2>
                  <div>
                    <a href="/about">了解私选</a>
                    <a href="/scores">评分标准</a>
                  </div>
                </div>
              ) : data.total > 0 ? (
                <div className="empty">
                  <button className="secondary" onClick={() => go(path + queryString(query, 1, limit))}>
                    返回第一页
                  </button>
                </div>
              ) : (
                <Empty saved={saved && !filtered} reset={saved && !filtered ? home : clean} />
              ))}
            <Pagination
              total={data.total}
              page={current}
              limit={data.limit}
              move={(target, size) => go(path + queryString(query, target, size))}
            />
          </>
        )}
      </section>
    </>
  )
}
