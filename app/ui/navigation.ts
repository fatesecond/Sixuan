import { useCallback, useEffect, useRef, useState } from 'react'
import { api, session, type Session } from './api'

export const paths: Record<string, string> = {
  '/': '作品库',
  '/ranking': '排行榜',
  '/topics': '专题',
  '/scores': '评分标准',
  '/saved': '我的收藏',
  '/about': '关于与版权',
  '/terms': '用户协议',
  '/privacy': '隐私政策',
  '/complaints': '投诉与反馈',
}
const oldPaths: Record<string, string> = {
  library: '/',
  ranking: '/ranking',
  topics: '/topics',
  saved: '/saved',
  admin: '/admin',
  scores: '/scores',
}
export const workPath = (id: string) => '/works/' + encodeURIComponent(id)
export const validId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
export const mediaUrl = (value?: string) =>
  value && /^\/media\/[\w-]+\/(?:hd|thumb|backdrop)$/.test(value) ? value : ''
export const publicLink = (value?: string) => {
  if (!value || !URL.canParse(value)) return ''
  const url = new URL(value)
  return url.protocol === 'https:' && !url.password && !url.username ? url.href : ''
}

function current() {
  // Keep token fragments on account pages intact. Only the old app used /#library etc.
  const [fragment, query] = location.hash.slice(1).split('?')
  const [key, slug] = fragment.split('/')
  if (location.pathname === '/' && Object.hasOwn(oldPaths, key)) {
    const id = new URLSearchParams(query).get('work')
    const topic = key === 'topics' && /^[\w-]+$/.test(slug || '') ? '/' + slug : ''
    const target = id ? workPath(validId(id) ? id : 'unknown') : oldPaths[key] + topic
    history.replaceState(null, '', target)
  }
  const path = location.pathname.replace(/\/+$/, '') || '/'
  const state = history.state
  const modal =
    path.startsWith('/works/') &&
    typeof state?.list === 'string' &&
    /^\/(?:(?:ranking|saved|topics\/[\w-]+))?(?:\?|$)/.test(state.list)
  const list = new URL(modal ? state.list : location.href, location.origin)
  return {
    path,
    href: location.pathname + location.search + location.hash,
    params: new URLSearchParams(location.search),
    list,
    modal: !!modal,
    state,
  }
}

function leave() {
  return (
    !document.querySelector('[data-unsaved="true"]') || window.confirm('有尚未保存的修改，确定离开吗？')
  )
}

export function useNavigation() {
  const [route, set] = useState(current)
  const last = useRef(route)
  const opener = useRef<HTMLElement | null>(null)
  const sync = useCallback(() => {
    const next = current()
    if (last.current.href === next.href) return
    if (last.current.modal && next.href === last.current.state.list) {
      const y = last.current.state.y
      const trigger = opener.current
      requestAnimationFrame(() => {
        if (typeof y === 'number') window.scrollTo(0, y)
        trigger?.focus({ preventScroll: true })
      })
    }
    last.current = next
    set(next)
  }, [])
  useEffect(() => {
    const pop = () => {
      if (last.current.href === location.pathname + location.search + location.hash) return
      if (!leave()) history.pushState(last.current.state, '', last.current.href)
      else sync()
    }
    window.addEventListener('popstate', pop)
    window.addEventListener('hashchange', pop)
    return () => {
      window.removeEventListener('popstate', pop)
      window.removeEventListener('hashchange', pop)
    }
  }, [sync])
  const go = useCallback(
    (to: string, replace = false, preserveScroll = false) => {
      if (
        !to.startsWith('/') ||
        !URL.canParse(to, location.origin) ||
        new URL(to, location.origin).origin !== location.origin
      )
        return
      if (!leave()) return
      if (replace) history.replaceState(null, '', to)
      else if (to !== last.current.href) history.pushState(null, '', to)
      sync()
      if (!preserveScroll) window.scrollTo(0, 0)
    },
    [sync],
  )
  const open = (id: string) => {
    if (!leave()) return
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    history.pushState({ list: route.href, y: window.scrollY }, '', workPath(id))
    sync()
  }
  return { route, go, open }
}

// Clear errors and invalidate outstanding requests when switching identity.
// Never store credentials or account data in browser storage.
export function useIdentity() {
  const [viewer, set] = useState<Session>()
  const [error, fail] = useState(false)
  const [expired, markExpired] = useState(false)
  const authenticated = useRef(false)
  const seq = useRef(0)
  const channel = useRef<BroadcastChannel | null>(null)
  const load = useCallback(async (notify = false) => {
    const id = ++seq.current
    try {
      const value = await session()
      if (id === seq.current) {
        if (value.user || notify) markExpired(false)
        else if (authenticated.current) markExpired(true)
        authenticated.current = !!value.user
        set(value)
        fail(false)
        if (notify) channel.current?.postMessage('refresh')
      }
      return value
    } catch (error) {
      if (id === seq.current) {
        set(undefined)
        fail(true)
      }
      throw error
    }
  }, [])
  const refreshSession = useCallback(() => load(true), [load])
  const retry = useCallback(() => {
    void load().catch(() => {})
  }, [load])
  useEffect(() => {
    const invalidate = () => {
      seq.current++
      if (authenticated.current) markExpired(true)
      authenticated.current = false
      set({ user: null, csrf: '' })
    }
    const changed = () => {
      set(undefined)
      retry()
    }
    const focus = () => {
      if (document.visibilityState === 'visible') retry()
    }
    try {
      channel.current = new BroadcastChannel('sixuan-session')
      channel.current.onmessage = changed
    } catch {
      /* Switching back to the tab also checks the session. */
    }
    retry()
    window.addEventListener('sixuan:expired', invalidate)
    window.addEventListener('sixuan:changed', changed)
    window.addEventListener('pageshow', focus)
    document.addEventListener('visibilitychange', focus)
    return () => {
      seq.current++
      channel.current?.close()
      window.removeEventListener('sixuan:expired', invalidate)
      window.removeEventListener('sixuan:changed', changed)
      window.removeEventListener('pageshow', focus)
      document.removeEventListener('visibilitychange', focus)
    }
  }, [retry])
  return { viewer, refreshSession, retry, error, expired, dismiss: () => markExpired(false) }
}

// Public material is short-lived in memory. Hide stale content on a failed
// revalidation, and never apply a response for an obsolete URL or account.
export function useResource<T>(path: string, key = '', post = '') {
  const signature = JSON.stringify([path, key, post])
  const [state, set] = useState<{ signature: string; data?: T; error?: number }>()
  const [attempt, update] = useState(0)
  const retry = useCallback(() => update((n) => n + 1), [])
  useEffect(() => {
    if (!path) {
      set(undefined)
      return
    }
    let controller: AbortController | undefined
    let lastRead = 0
    async function read() {
      controller?.abort()
      const request = (controller = new AbortController())
      const timer = window.setTimeout(() => request.abort('timeout'), 12000)
      try {
        const data = await api<T>(path, {
          ...(post ? { method: 'POST', body: post } : {}),
          signal: request.signal,
        })
        if (!request.signal.aborted) {
          lastRead = Date.now()
          set({ signature, data })
        }
      } catch (error) {
        if (!request.signal.aborted || request.signal.reason === 'timeout') {
          set({ signature, error: (error as { status?: number })?.status || 503 })
        }
      } finally {
        clearTimeout(timer)
      }
    }
    function refresh() {
      if (document.hidden) return
      if (lastRead && Date.now() - lastRead > 45000) set(undefined)
      void read()
    }
    const timer = window.setTimeout(read, path.startsWith('/api/works?search=') ? 175 : 0)
    const interval = window.setInterval(refresh, 30000)
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    return () => {
      controller?.abort()
      clearTimeout(timer)
      clearInterval(interval)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('pageshow', refresh)
    }
  }, [signature, path, post, attempt])
  return { ...(path && state?.signature === signature ? state : {}), retry }
}
