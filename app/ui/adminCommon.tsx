import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, ImageIcon, ImageOff, RotateCw, X } from 'lucide-react'
import { api, type User } from './api'

export type Go = (path: string) => void
export type Context = { user: User; go: Go; notice: (message: string) => void }
export type Crop = { x: number; y: number; zoom: number }
export type Draft = {
  title: string
  originalTitle: string
  category: string
  creator: string
  year: number | null
  score: number | null
  review: string
  tags: string[]
  coverId: string
  backdropId: string
  cover: string
  backdrop: string
  credit: string
  backdropCredit: string
  sourceUrl: string
  website: string
  featured: boolean
  featureOrder: number
  sourceNote: string
  editorialConfirmed: boolean
  coverArt?: Crop
  missingMedia?: string[]
}
export type Version = {
  id: string
  number: number
  status: keyof typeof stage
  data: Draft
  editorId: string
  editorName: string
  submittedBy?: string
  note: string
  updatedAt: string
  canEdit: boolean
  canReview: boolean
  canPublish: boolean
  canReturn?: boolean
}
export type Entry = {
  id: string
  state: keyof typeof visible
  liveId: string | null
  firstPublishedAt: string | null
  revision: number
  version: Version
  canRevise: boolean
}
export type Activity = { action: string; actor: string; at: string; reason: string }
export type Detail = { entry: Entry; versions: Version[]; events: Activity[] }
export type Catalog = {
  rows: Entry[]
  categories: string[]
  total: number
  page: number
  limit: number
  counts: Record<string, number>
  discovery: boolean
}
export type Rights = {
  holder: string
  credit: string
  sourceUrl: string
  evidence: string
  region: string
  expiresAt: string
  display: boolean
  copy: boolean
  crop: boolean
  cache: boolean
}
export type Asset = {
  id: string
  url: string
  thumb: string
  width: number
  height: number
  rights: Rights
  revision: number
  ready: boolean
  name: string
  canEdit?: boolean
}
export const visible = { unpublished: '未发布', online: '在线', offline: '已下线', archived: '已归档' }
export const stage = {
  draft: '草稿',
  submitted: '待审核',
  approved: '待发布',
  returned: '已退回',
  withdrawn: '已撤回',
  published: '已发布',
  superseded: '历史版',
}
export const actions = {
  save: '保存草稿',
  submit: '提交审核',
  withdraw: '撤回审核',
  approve: '审核通过',
  return: '退回修改',
  publish: '发布',
  offline: '下线',
  archive: '归档',
  revise: '新建修订',
}
export type Action = keyof typeof actions
const eventNames: Record<string, string> = {
  ...actions,
  create: '新增作品',
  import: '迁入草稿',
  login: '登录',
  logout: '退出登录',
  upload: '上传图片',
  rights: '更新授权',
  resolve: '处理投诉',
  expire: '授权到期',
  register: '注册',
  disable: '停用账号',
  enable: '恢复账号',
  reset: '重置密码',
  revoke: '撤销会话',
  'account.verify': '人工激活账号',
  verify: '完成验证',
}
export function eventName(action: string) {
  return eventNames[action] || eventNames[action.split(/[./:]/).at(-1) || ''] || action
}
export const base = '/api/admin'
export const workPath = (id: string) => '/admin/work/' + encodeURIComponent(id)
export const workAPI = (id: string) => base + '/works/' + encodeURIComponent(id)
export const post = <T,>(url: string, body: unknown) =>
  api<T>(url, { method: 'POST', body: JSON.stringify(body) })
export const center: Crop = { x: 0.5, y: 0.5, zoom: 1 }
export function formatDate(value: string | null) {
  const time = value && new Date(value)
  return time && Number.isFinite(time.getTime())
    ? time.toLocaleString('zh-CN', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—'
}
export function useRecord<T>(url: string) {
  const [key, refresh] = useState(0)
  const [result, set] = useState<{ url: string; key: number; data?: T; error?: unknown }>()
  useEffect(() => {
    if (!url) return
    const controller = new AbortController()
    api<T>(url, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) set({ url, key, data })
      },
      (error) => {
        if (!controller.signal.aborted) set({ url, key, error })
      },
    )
    return () => controller.abort()
  }, [url, key])
  const current = result?.url === url && result.key === key ? result : undefined
  return { ...current, reload: () => refresh((k) => k + 1) }
}
export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null
  const issue = error as { code?: string; status?: number; message?: string; requestId?: string }
  if (issue.code === 'REAUTH') return <Reauthenticate key={issue.requestId} />
  const next = encodeURIComponent(location.pathname + location.search)
  return (
    <div className="am-error" role="alert">
      <span>
        {error instanceof TypeError
          ? '连接失败，请检查网络后重试。'
          : issue.message || '操作失败，请稍后重试。'}
      </span>
      {issue.status === 401 && <a href={'/account/login?next=' + next}>重新登录</a>}
      {retry && issue.status !== 401 && (
        <button type="button" onClick={retry}>
          <RotateCw size={14} /> 重试
        </button>
      )}
      {issue.requestId && <small>请求编号 {issue.requestId}</small>}
    </div>
  )
}

function Reauthenticate() {
  const [open, show] = useState(true)
  const [done, finish] = useState(false)
  const [error, fail] = useState<unknown>()
  const [pending, busy] = useState(false)
  async function verify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const data = new FormData(event.currentTarget)
    busy(true)
    fail(null)
    try {
      await post('/api/account/reauth', { password: data.get('password'), otp: data.get('otp') })
      finish(true)
    } catch (e) {
      fail(e)
    } finally {
      busy(false)
    }
  }
  if (done)
    return (
      <p role="status" className="am-note">
        身份已确认，请再次提交本次操作。
      </p>
    )
  return (
    <>
      <button className="am-btn" type="button" onClick={() => show(true)}>
        重新验证身份
      </button>
      {open && (
        <Dialog title="安全复验" close={() => show(false)} locked={pending}>
          <form onSubmit={verify}>
            <div className="am-dialog-body am-stack">
              <p>本次输入将保留。请验证身份后继续操作。</p>
              <label>
                当前密码
                <input
                  name="password"
                  type="password"
                  maxLength={128}
                  autoComplete="current-password"
                  required
                />
              </label>
              <label>
                动态口令
                <input
                  name="otp"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  autoComplete="one-time-code"
                  required
                />
              </label>
              <ErrorBox error={error} />
            </div>
            <footer className="am-dialog-actions">
              <button className="am-btn am-solid" disabled={pending}>
                确认身份
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  )
}
export function Loading({ error, retry }: { error?: unknown; retry: () => void }) {
  return error ? (
    <ErrorBox error={error} retry={retry} />
  ) : (
    <p className="am-empty" role="status">
      正在读取…
    </p>
  )
}

export function Dialog({
  title,
  children,
  close,
  wide = false,
  locked = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
  locked?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return createPortal(
    <dialog
      className={'am-admin am-dialog' + (wide ? ' am-large' : '')}
      aria-label={title}
      ref={ref}
      onSubmit={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) close()
      }}
    >
      <header className="am-dialog-header">
        <h2>{title}</h2>
        <button type="button" className="am-icon" aria-label="关闭" disabled={locked} onClick={close}>
          <X size={20} />
        </button>
      </header>
      {children}
    </dialog>,
    document.body,
  )
}

// A historical reference alone never resolves an image in the new site.
const privateImage = (url?: string): url is string =>
  !!url && /^\/api\/admin\/media\/[\w-]+\/(?:hd|thumb)$/.test(url)
export const hasCover = (draft: Draft) => !!draft.coverId && privateImage(draft.cover)

export function Photo({ url, alt = '', crop }: { url?: string; alt?: string; crop?: Crop }) {
  const [broken, setBroken] = useState('')
  if (!privateImage(url)) {
    if (alt === '横幅') return <ImageIcon aria-label="未设置横幅" size={21} />
    return (
      <span className="am-missing-photo" role="img" aria-label="封面待补">
        <ImageOff size={27} strokeWidth={1.4} aria-hidden="true" />
        <span>
          <span className="am-missing-label">封面</span>待补
        </span>
      </span>
    )
  }
  if (url === broken) return <ImageIcon aria-label="图片加载失败" size={21} />
  const position = crop ? crop.x * 100 + '% ' + crop.y * 100 + '%' : '50% 50%'
  return (
    <img
      loading="lazy"
      alt={alt}
      src={url}
      onError={() => setBroken(url)}
      style={{
        objectPosition: position,
        transformOrigin: position,
        transform: 'scale(' + (crop?.zoom || 1) + ')',
      }}
    />
  )
}

export function SafeLink({ url, children }: { url?: string; children?: ReactNode }) {
  if (!url || !/^https:\/\//i.test(url)) return null
  return (
    <a className="am-external" href={url} target="_blank" rel="noreferrer">
      {children || url}
    </a>
  )
}

export function Pager({
  total,
  page,
  limit,
  onChange,
}: {
  total: number
  page: number
  limit: number
  onChange: (n: number) => void
}) {
  const count = Math.ceil(total / limit)
  if (!(count > 1)) return null
  return (
    <nav className="am-pagination" aria-label="管理列表翻页">
      <button className="am-btn" disabled={page <= 1} onClick={() => onChange(page - 1)}>
        <ChevronLeft size={16} />
        上一页
      </button>
      <span>
        {page} / {count}
      </span>
      <button className="am-btn" disabled={page >= count} onClick={() => onChange(page + 1)}>
        下一页
        <ChevronRight size={16} />
      </button>
    </nav>
  )
}

export function Badge({ name }: { name: keyof typeof visible | keyof typeof stage }) {
  return <span className={'am-badge am-' + name}>{{ ...visible, ...stage }[name]}</span>
}

export function Preview({ draft }: { draft: Draft }) {
  const d = draft
  const covered = hasCover(d)
  const banner = privateImage(d.backdrop) ? d.backdrop : ''
  return (
    <article className="am-preview" aria-label="作品预览" data-needs-cover={!covered || undefined}>
      {d.featured && (covered || banner) && (
        <div className="am-preview-banner">
          {banner && <Photo url={banner} alt="精选横幅" />}
          <strong>{d.title || '未命名作品'}</strong>
        </div>
      )}
      <div className="am-preview-section">
        <div className={'am-photo am-poster' + (d.category === '音乐' ? ' am-square' : '')}>
          <Photo url={covered ? d.cover : undefined} crop={d.coverArt} alt={d.title + ' 封面'} />
        </div>
        <div className="am-stack">
          <div>
            <p className="am-sub">{[d.category, d.year, d.creator].filter(Boolean).join(' · ')}</p>
            <div className="am-row">
              <h2>{d.title || '未命名作品'}</h2>
              {d.score != null && <b className="am-score">{d.score}</b>}
            </div>
            {d.originalTitle && d.originalTitle !== d.title && <p className="am-sub">{d.originalTitle}</p>}
          </div>
          {d.review && <p className="am-copy">{d.review}</p>}
          {!!d.tags?.length && <p className="am-sub">{d.tags.join('　')}</p>}
          {(d.website || d.sourceUrl) && (
            <div className="am-row">
              {d.website === d.sourceUrl ? (
                <SafeLink url={d.website}>作品与资料来源 ↗</SafeLink>
              ) : (
                <>
                  <SafeLink url={d.website}>作品链接 ↗</SafeLink>
                  <SafeLink url={d.sourceUrl}>资料来源 ↗</SafeLink>
                </>
              )}
            </div>
          )}
          {(d.credit || d.backdropCredit) && (
            <p className="am-sub">
              {[...new Set([d.credit, d.backdropCredit].filter(Boolean))].join(' · ')}
            </p>
          )}
          {d.featured && !covered && !banner && <p className="am-no-banner">已标记精选 · 未设置横幅</p>}
        </div>
      </div>
    </article>
  )
}
