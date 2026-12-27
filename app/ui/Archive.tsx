import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Bookmark, CircleUserRound, Menu, Moon, Search, Sun, X } from 'lucide-react'
import { queryFrom, queryString, type Work } from './catalog'
import { Brand, Details, Modal, Ratings, type Actions } from './Parts'
import { Directory, Failure, Loading } from './Directory'
import { useFavorites } from './Favorites'
import { Information } from './Information'
import { mediaUrl, paths, useIdentity, useNavigation, useResource, validId } from './navigation'

const Account = lazy(() => import('./Account'))
const Admin = lazy(() => import('./Admin'))
const navigation = ['/', '/ranking', '/topics', '/scores']
const anonymous = [
  '/account/login',
  '/account/register',
  '/account/verify',
  '/account/reset',
  '/account/invite',
]
const documents = ['/about', '/privacy', '/terms', '/complaints']

function usePreference(key: string) {
  const [value, set] = useState(() => {
    try {
      return localStorage.getItem(key) === 'true'
    } catch {
      return false
    }
  })
  return [
    value,
    (next: boolean) => {
      set(next)
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        /* Session only */
      }
    },
  ] as const
}

function useMetadata(path: string, work: Work | undefined, missing: boolean) {
  useEffect(() => {
    const personal = /^\/(?:saved|account|admin|complaints)(?:\/|$)/.test(path)
    const title =
      work?.title ??
      paths[path] ??
      (path.startsWith('/account')
        ? '账号中心'
        : path.startsWith('/admin')
          ? '管理作品'
          : path.startsWith('/topics/')
            ? '专题'
            : missing
              ? '作品暂不可用'
              : '作品详情')
    const description = work
      ? [work.category, work.year, work.creator, work.review].join(' · ').slice(0, 160)
      : '浏览私选编辑收录的电影、剧集、游戏、动画、漫画、小说和音乐。'
    const canonical = new URL(path, location.origin).href
    document.title = title + ' · 私选'
    function meta(name: string, value: string) {
      const key = name.startsWith('og:') ? 'property' : 'name'
      const node =
        document.head.querySelector<HTMLMetaElement>('meta[' + key + '="' + name + '"]') ??
        document.createElement('meta')
      if (!value) {
        node.remove()
        return
      }
      node.setAttribute(key, name)
      node.content = value
      if (!node.isConnected) document.head.append(node)
    }
    meta('description', description)
    meta('robots', personal || missing || location.search ? 'noindex,nofollow' : 'index,follow')
    meta('og:title', document.title)
    meta('og:description', description)
    meta('og:url', personal || missing ? '' : canonical)
    const cover = mediaUrl(work?.backdrop) || mediaUrl(work?.cover)
    meta('og:image', cover ? location.origin + cover : '')
    const link =
      document.head.querySelector<HTMLLinkElement>('link[rel=canonical]') ?? document.createElement('link')
    if (personal || missing) link.remove()
    else {
      link.rel = 'canonical'
      link.href = canonical
      if (!link.isConnected) document.head.append(link)
    }
  }, [path, work, missing])
}

export default function Archive() {
  const { route, go, open } = useNavigation()
  const { viewer, refreshSession, retry, error, expired, dismiss } = useIdentity()
  const { path, list: locationList } = route
  const listPath = locationList.pathname.replace(/\/+$/, '') || '/'
  const { query, limit } = queryFrom(locationList.searchParams, listPath === '/ranking')
  const [list, setList] = usePreference('sixuan-list')
  const [dark, setDark] = usePreference('sixuan-dark')
  const [ratings, setRatings] = useState(false)
  const [showNav, menu] = useState(false)
  const [showSearch, searching] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const account = path === '/account' || path.startsWith('/account/')
  const admin = path === '/admin' || path.startsWith('/admin/')
  const privatePage = admin || (account && !anonymous.includes(path))
  const signedIn = !!viewer?.user
  const loginTarget = '/account/login?next=' + encodeURIComponent(path + location.search)
  const userAdmin = viewer?.user?.role === 'admin'
  const favorites = useFavorites(viewer, listPath === '/saved')
  const detail = path.startsWith('/works/')
  const id = path.slice(7)
  const item = useResource<{ work: Work }>(detail && validId(id) ? '/api/works/' + id : '')
  const work = item.data?.work
  const actions: Actions = {
    saved: favorites.ids,
    blocked: favorites.blocked,
    save: (w) => favorites.toggle(w.id),
    open: (w) => open(w.id),
  }
  const home = () => go('/')
  const sessionError = <Failure home={home} retry={retry} />
  const personal = error ? sessionError : <Loading />
  const unknown = !(Object.hasOwn(paths, path) || account || admin || detail || path.startsWith('/topics/'))
  useMetadata(path, work, unknown || (detail && (item.error === 404 || !validId(id))))

  useEffect(() => {
    if (privatePage && viewer && !viewer.user) {
      go(loginTarget, true)
    }
  }, [privatePage, viewer, go, loginTarget])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  }, [dark])
  useEffect(() => {
    menu(false)
    setRatings(false)
  }, [route.href])
  useEffect(() => {
    if (showNav) document.querySelector<HTMLAnchorElement>('#public-navigation a')?.focus()
  }, [showNav])
  const focusSearch = () => {
    menu(false)
    searching(true)
    requestAnimationFrame(() => search.current?.focus())
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector('dialog[open]')) return
      if (e.key === 'Escape') {
        if (showNav) menuButton.current?.focus()
        menu(false)
        searching(false)
      }
      if (
        e.target instanceof HTMLElement &&
        (e.target.isContentEditable || e.target.matches('input,textarea,select'))
      )
        return
      if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault()
        focusSearch()
      }
    }
    window.addEventListener('keydown', keys)
    return () => window.removeEventListener('keydown', keys)
  }, [showNav])
  function searchWorks(value: string) {
    const library = listPath === '/'
    go('/' + queryString({ ...(library ? query : {}), search: value }, 1, library ? limit : 24), library)
    searching(true)
  }
  const navigate = (to: string) => {
    searching(false)
    menu(false)
    go(to)
  }
  const link = (to: string, label: string, className?: string) => (
    <a
      key={to}
      href={to}
      className={className}
      aria-current={
        listPath === to || (to === '/topics' && listPath.startsWith('/topics/')) ? 'page' : undefined
      }
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        navigate(to)
      }}
    >
      {label}
    </a>
  )
  const portal = { path, navigate: go, refreshSession }
  const missing = !validId(id) || item.error === 404
  const unavailable = (
    <Failure home={home} retry={item.retry} missing={missing ? '作品暂不可用' : undefined} />
  )
  const closeDetail = () => (route.modal ? history.back() : go('/', true))
  const details = work ? (
    <Details
      work={work}
      actions={actions}
      standalone={!route.modal}
      notice={favorites.notice}
      close={closeDetail}
      byCreator={(creator) => navigate('/' + queryString({ search: creator }))}
      byTag={(tag) => navigate('/' + queryString({ tag }))}
      explain={() => setRatings(true)}
      complaint={() => navigate('/complaints?work=' + encodeURIComponent(work.id))}
    />
  ) : route.modal ? (
    <Modal label="作品详情" close={closeDetail}>
      {missing || item.error ? unavailable : <Loading />}
    </Modal>
  ) : missing || item.error ? (
    unavailable
  ) : (
    <Loading />
  )

  let content: ReactNode
  if (account || admin) {
    if (!viewer || (privatePage && !signedIn)) content = personal
    else if (admin && !userAdmin)
      content = <Failure home={home} retry={retry} missing="当前账号没有管理权限" />
    else {
      const key = [viewer.user?.id, viewer.user?.caps.join(',')].join(':')
      content = (
        <Suspense fallback={<Loading />}>
          {admin ? (
            <Admin key={key} {...portal} session={viewer} />
          ) : (
            <Account key={key} {...portal} session={viewer} />
          )}
        </Suspense>
      )
    }
  } else if (path === '/scores') content = <Ratings />
  else if (documents.includes(path))
    content = <Information key={route.href} path={path} params={route.params} />
  else if (detail && !route.modal) content = details
  else if (unknown) content = <Failure missing="页面不存在" home={home} retry={retry} />
  else if (listPath === '/saved' && !viewer) content = personal
  else
    content = (
      <Directory
        url={locationList}
        go={go}
        actions={actions}
        list={list}
        setList={setList}
        favorites={favorites}
      />
    )

  return (
    <>
      <header className={'masthead' + (showSearch ? ' searching' : '')}>
        <div className="container head-row">
          <a
            className="brand-link"
            href="/"
            aria-label="私选首页"
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              navigate('/')
            }}
          >
            <Brand />
          </a>
          <nav id="public-navigation" aria-label="主导航" className={'nav' + (showNav ? ' expanded' : '')}>
            {navigation.map((to) => link(to, paths[to]))}
            {userAdmin && link('/admin', '管理作品', 'only-phone')}
            {!signedIn && link('/account/register', '注册', 'only-phone')}
          </nav>
          <div className="head-actions">
            <button className="icon search-toggle" onClick={focusSearch} aria-label="搜索">
              <Search size={21} />
            </button>
            <form
              className="search"
              role="search"
              onSubmit={(e) => {
                e.preventDefault()
                search.current?.blur()
              }}
            >
              <Search size={17} />
              <input
                ref={search}
                value={query.search}
                type="search"
                aria-label="搜索作品或创作者"
                placeholder="搜索作品、创作者"
                maxLength={160}
                autoComplete="off"
                onChange={(e) => searchWorks(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    if (query.search) searchWorks('')
                    searching(false)
                    search.current?.blur()
                  }
                }}
              />
              {query.search ? (
                <button
                  aria-label="清空搜索"
                  className="clear"
                  type="button"
                  onClick={() => {
                    searchWorks('')
                    search.current?.focus()
                  }}
                >
                  <X size={16} />
                </button>
              ) : (
                <kbd>/</kbd>
              )}
            </form>
            <button
              className="cancel-search"
              onClick={() => {
                if (query.search) searchWorks('')
                searching(false)
              }}
            >
              取消
            </button>
            <button
              className="icon saved"
              aria-label="我的收藏"
              title="我的收藏"
              aria-pressed={listPath === '/saved'}
              onClick={() => navigate(listPath === '/saved' ? '/' : '/saved')}
            >
              <Bookmark size={21} fill={listPath === '/saved' ? 'currentColor' : 'none'} />
              {!!favorites.ids.length && <i />}
            </button>
            <button
              className="icon theme"
              onClick={() => setDark(!dark)}
              aria-label={dark ? '切换浅色模式' : '切换深色模式'}
              title={dark ? '浅色模式' : '深色模式'}
            >
              {dark ? <Sun size={21} /> : <Moon size={21} />}
            </button>
            <span className="divider" />
            {signedIn ? (
              <button
                className="icon account-link"
                aria-label="账号中心"
                title="账号中心"
                onClick={() => navigate('/account')}
              >
                <CircleUserRound size={22} />
              </button>
            ) : (
              link(account ? '/account/login' : loginTarget, '登录', 'sign-in-link')
            )}
            <button
              ref={menuButton}
              aria-label={showNav ? '关闭导航' : '打开导航'}
              aria-expanded={showNav}
              aria-controls="public-navigation"
              className="icon menu-toggle"
              onClick={() => menu(!showNav)}
            >
              <Menu size={22} />
            </button>
          </div>
        </div>
      </header>
      {showNav && <div className="nav-shade" onClick={() => menu(false)} />}
      <main className="container main">
        {expired && !signedIn && (
          <p className="access-note" role="alert">
            登录已失效。
            {path !== '/account/login' && <button onClick={() => navigate(loginTarget)}>重新登录</button>}
            <button className="icon" aria-label="关闭提示" onClick={dismiss}>
              <X size={15} />
            </button>
          </p>
        )}
        {error && !account && !admin && listPath !== '/saved' && (
          <p className="access-note" role="alert">
            暂时无法确认登录状态。<button onClick={retry}>重试</button>
          </p>
        )}
        {favorites.error && signedIn && listPath !== '/saved' && (
          <p className="access-note" role="alert">
            暂时无法同步收藏。<button onClick={favorites.retry}>重试</button>
          </p>
        )}
        {content}
      </main>
      <footer className="container footer">
        <span>私选 · 作品档案馆</span>
        <div>
          {documents.map((to) => link(to, paths[to]))}
          {!signedIn && link('/account/register', '注册')}
          {userAdmin && link('/admin', '管理作品')}
        </div>
      </footer>
      {detail && route.modal && details}
      {ratings && <Ratings close={() => setRatings(false)} />}
      {favorites.notice && !detail && (
        <p className="save-notice" role="status">
          {favorites.notice}
        </p>
      )}
    </>
  )
}
