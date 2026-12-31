export type Capability = 'edit' | 'review' | 'publish' | 'accounts' | 'audit'
export type User = { id: string; email: string; name: string; role: 'admin' | 'user'; caps: Capability[] }
export type Session = { user: User | null; csrf: string }
export type ApiError = Error & { status: number; code?: string; requestId?: string }

let csrf: string | undefined

/** All site requests use same-origin endpoints. Never forward session headers to external URLs. */
export async function apiResponse(path: string, init: RequestInit = {}): Promise<Response> {
  const url = new URL(path, location.origin)
  if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) throw new Error('接口地址无效')
  const headers = new Headers(init.headers)
  if (typeof init.body === 'string' && !headers.has('content-type'))
    headers.set('Content-Type', 'application/json')
  if (!['GET', 'HEAD'].includes((init.method || 'GET').toUpperCase())) {
    if (csrf === undefined) await session()
    if (csrf) headers.set('X-CSRF-Token', csrf)
  }
  return fetch(url, {
    ...init,
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
  })
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await apiResponse(path, init)
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 401) {
      csrf = undefined
      window.dispatchEvent(new Event('sixuan:expired'))
    }
    throw Object.assign(new Error(result?.error || '请求暂时无法完成'), {
      status: response.status,
      code: result?.code,
      requestId: result?.requestId,
    })
  }
  if (typeof result?.csrf === 'string') csrf = result.csrf
  return result as T
}

export function session(): Promise<Session> {
  return api<Session>('/api/session')
}
