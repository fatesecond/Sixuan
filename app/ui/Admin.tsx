import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, Check, ChevronRight, Plus, RotateCw, Search, X } from 'lucide-react'
import type { Session } from './api'
import {
  Badge,
  base,
  Dialog,
  ErrorBox,
  eventName,
  formatDate,
  Loading,
  Pager,
  Photo,
  post,
  stage,
  useRecord,
  visible,
  workPath,
  type Activity,
  type Catalog,
  type Context,
  type Entry,
  type Go,
} from './adminCommon'
import { Editor, WorkDesk } from './AdminWork'
import { MediaDesk } from './AdminMedia'
import './admin.css'

type AdminProps = { path: string; navigate: Go; session: Session; refreshSession: () => Promise<Session> }
const listStates = {
  ...visible,
  draft: stage.draft,
  submitted: stage.submitted,
  approved: stage.approved,
  returned: stage.returned,
}
const queues: Record<string, string> = { '/admin/review': 'submitted', '/admin/publish': 'approved' }
const shortcuts = [
  ['draft', '草稿'],
  ['submitted', '待审核'],
  ['approved', '待发布'],
  ['returned', '已退回'],
  ['online', '在线'],
]

function WorkList({ path, ctx }: { path: string; ctx: Context }) {
  const [q, type] = useState('')
  const [term, search] = useState('')
  const [filter, set] = useState({ category: '', state: queues[path] || '', page: 1 })
  const [stats, count] = useState<Catalog>()
  const { state, category, page } = filter
  const params = new URLSearchParams({ q: term, state, category, page: String(page), limit: '24' })
  const data = useRecord<Catalog>(base + '/works?' + params)
  useEffect(() => {
    if (data.data) count(data.data)
  }, [data.data])
  useEffect(() => {
    if (term === q.trim()) return
    const timer = setTimeout(() => {
      search(q.trim())
      set((old) => ({ ...old, page: 1 }))
    }, 240)
    return () => clearTimeout(timer)
  }, [q, term])
  const rows = data.data?.rows || []
  function choose(name: string) {
    set({ ...filter, state: name, page: 1 })
  }
  function pageTo(n: number) {
    set({ ...filter, page: n })
    window.scrollTo({ top: 0 })
  }
  return (
    <>
      {path === '/admin' && (
        <div className="am-counts">
          {shortcuts.map(([k, label]) => (
            <button key={k} aria-pressed={state === k} onClick={() => choose(k === state ? '' : k)}>
              <span>{label}</span>
              <strong>{stats?.counts?.[k] ?? '—'}</strong>
            </button>
          ))}
        </div>
      )}
      <div className="am-tools">
        <div className="am-search">
          <Search size={16} />
          <input
            aria-label="搜索作品"
            type="search"
            value={q}
            placeholder="搜索作品、原名或创作者"
            maxLength={160}
            onChange={(e) => type(e.target.value)}
          />
        </div>
        <select
          aria-label="筛选作品类型"
          value={category}
          onChange={(e) => set({ ...filter, category: e.target.value, page: 1 })}
        >
          <option value="">全部类型</option>
          {Array.from(new Set([...(stats?.categories || []), category]))
            .filter(Boolean)
            .map((c) => (
              <option key={c}>{c}</option>
            ))}
        </select>
        {!queues[path] && (
          <select aria-label="筛选作品状态" value={state} onChange={(e) => choose(e.target.value)}>
            <option value="">未归档</option>
            {Object.entries(listStates).map(([k, label]) => (
              <option value={k} key={k}>
                {label}
              </option>
            ))}
          </select>
        )}
        <span role="status" className="am-sub">
          {data.data ? '共 ' + data.data.total + ' 部作品' : ''}
        </span>
        <button className="am-icon" aria-label="刷新列表" onClick={data.reload}>
          <RotateCw size={16} />
        </button>
      </div>
      {!data.data ? (
        <Loading error={data.error} retry={data.reload} />
      ) : rows.length ? (
        <div className="am-table">
          <div className="am-table-head">
            <span>作品</span>
            <span>展示状态</span>
            <span>当前版本</span>
            <span>负责人 / 更新时间</span>
            <span />
          </div>
          {rows.map((row) => (
            <WorkRow key={row.id} row={row} go={ctx.go} />
          ))}
          <Pager {...data.data} onChange={pageTo} />
        </div>
      ) : (
        <div className="am-empty">
          <p>
            {state === 'submitted'
              ? '没有待审核的作品'
              : state === 'approved'
                ? '没有等待发布的作品'
                : '没有符合条件的作品'}
          </p>
          {(q || category || (!queues[path] && state) || page > 1) && (
            <button
              className="am-link"
              onClick={() => {
                type('')
                search('')
                set({ state: queues[path] || '', category: '', page: 1 })
              }}
            >
              重置筛选
            </button>
          )}
        </div>
      )}
    </>
  )
}

function WorkRow({ row, go }: { row: Entry; go: Go }) {
  const v = row.version,
    d = v.data
  return (
    <button
      className="am-table-item"
      onClick={() => go(workPath(row.id))}
      aria-label={'查看《' + d.title + '》'}
    >
      <span className="am-work">
        <span className="am-photo">
          <Photo url={d.cover} crop={d.coverArt} />
        </span>
        <span>
          <strong>
            {d.title || '未命名作品'} {d.featured && <small>精选</small>}
          </strong>
          <small>
            {[d.category, d.year, d.creator, d.score != null ? d.score + ' 分' : null]
              .filter(Boolean)
              .join(' · ')}
          </small>
        </span>
      </span>
      <span>
        <Badge name={row.state} />
      </span>
      <span className="am-row">
        <Badge name={v.status} />
        <small>第 {v.number} 版</small>
      </span>
      <span>
        {v.editorName || '待认领'}
        <small>{formatDate(v.updatedAt)}</small>
      </span>
      <ChevronRight size={17} />
    </button>
  )
}

type Complaint = {
  id: string
  workId: string
  message: string
  contact: string
  status: 'open' | 'resolved'
  at: string
  decision?: string
}
function Complaints({ ctx }: { ctx: Context }) {
  const list = useRecord<{ complaints: Complaint[] }>(base + '/complaints')
  const [selected, pick] = useState<Complaint>()
  const [status, filter] = useState('open')
  const [reason, set] = useState('')
  const [pending, busy] = useState(false)
  const [error, fail] = useState<unknown>()
  function reset() {
    pick(undefined)
    set('')
    fail(null)
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!selected || pending) return
    if (!reason.trim()) return fail(Error('请填写处理结果'))
    busy(true)
    fail(null)
    try {
      await post(base + '/complaints/' + encodeURIComponent(selected.id) + '/resolve', {
        reason: reason.trim(),
      })
      reset()
      list.reload()
      ctx.notice('已记录投诉处理结果。')
    } catch (e) {
      fail(e)
    } finally {
      busy(false)
    }
  }
  if (!list.data) return <Loading error={list.error} retry={list.reload} />
  const rows = list.data.complaints.filter((x) => x.status === status)
  return (
    <>
      <div className="am-tools">
        <select aria-label="投诉状态" value={status} onChange={(e) => filter(e.target.value)}>
          <option value="open">待处理</option>
          <option value="resolved">已处理</option>
        </select>
        <span className="am-sub">{rows.length} 件投诉</span>
        <button type="button" className="am-icon" aria-label="刷新投诉" onClick={list.reload}>
          <RotateCw size={15} />
        </button>
      </div>
      {rows.length ? (
        rows.map((item) => (
          <article className="am-complaint am-stack" key={item.id}>
            <div className="am-spread">
              <div className="am-row">
                <strong>{formatDate(item.at)}</strong>
                {item.workId && (
                  <button className="am-link" onClick={() => ctx.go(workPath(item.workId))}>
                    核查作品 <ChevronRight size={14} />
                  </button>
                )}
              </div>
              {item.status === 'open' && (
                <button className="am-btn" onClick={() => pick(item)}>
                  登记处理结果
                </button>
              )}
            </div>
            <p className="am-copy">{item.message}</p>
            {item.contact && <p className="am-sub">回复方式 · {item.contact}</p>}
            {item.decision && <p>处理结果 · {item.decision}</p>}
          </article>
        ))
      ) : (
        <p className="am-empty">{status === 'open' ? '没有待处理投诉' : '没有已处理投诉'}</p>
      )}
      {selected && (
        <Dialog
          title="登记处理结果"
          close={() => {
            if (!reason || confirm('放弃本次处理记录？')) reset()
          }}
          locked={pending}
        >
          <form onSubmit={submit} data-unsaved={!!reason}>
            <div className="am-dialog-body am-stack">
              <p className="am-copy">{selected.message}</p>
              <label>
                处理结果与通知记录
                <textarea
                  required
                  rows={4}
                  maxLength={500}
                  value={reason}
                  onChange={(e) => set(e.target.value)}
                />
              </label>
              <p className="am-sub">若需停止展示，请先到作品页执行下线。登记结果后，此投诉将标为已处理。</p>
              <ErrorBox error={error} />
            </div>
            <footer className="am-dialog-actions">
              <button className="am-btn am-solid" disabled={pending}>
                确认处理
              </button>
            </footer>
          </form>
        </Dialog>
      )}
    </>
  )
}

type Log = Activity & { id: number; target: string; requestId: string; before: unknown; after: unknown }
function Audit() {
  const [page, change] = useState(1)
  const logs = useRecord<{ events: Log[]; total: number; page: number; limit: number }>(
    base + '/audit?page=' + page,
  )
  if (!logs.data) return <Loading error={logs.error} retry={logs.reload} />
  return (
    <>
      <div className="am-spread">
        <p className="am-sub">共 {logs.data.total} 条记录 · 只读</p>
        <button className="am-link" onClick={logs.reload}>
          <RotateCw size={15} />
          刷新
        </button>
      </div>
      {logs.data.events.map((item) => (
        <details key={item.id} className="am-log">
          <summary>
            <ChevronRight size={15} />
            <span>{formatDate(item.at)}</span>
            <b>{eventName(item.action)}</b>
            <span>{item.actor}</span>
            <span className="am-sub">{item.target}</span>
          </summary>
          <div className="am-stack">
            <dl className="am-defs">
              <dt>操作代码</dt>
              <dd>{item.action}</dd>
              <dt>请求编号</dt>
              <dd>{item.requestId || '—'}</dd>
              <dt>原因</dt>
              <dd>{item.reason || '—'}</dd>
            </dl>
            <div className="am-pair">
              {[item.before, item.after].map((x, i) => (
                <div key={i}>
                  <h3>{i ? '变更后' : '变更前'}</h3>
                  <pre>{x == null ? '—' : JSON.stringify(x, null, 2)}</pre>
                </div>
              ))}
            </div>
          </div>
        </details>
      ))}
      {!logs.data.total && <p className="am-empty">没有审计记录</p>}
      <Pager
        {...logs.data}
        onChange={(n) => {
          change(n)
          window.scrollTo({ top: 0 })
        }}
      />
    </>
  )
}

export default function Admin({ session, path, navigate }: AdminProps) {
  const [message, notice] = useState('')
  useEffect(() => {
    function unload(e: BeforeUnloadEvent) {
      if (document.querySelector('.am-admin [data-unsaved=true]')) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    window.addEventListener('beforeunload', unload)
    return () => window.removeEventListener('beforeunload', unload)
  }, [])
  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => notice(''), 6000)
    return () => clearTimeout(timer)
  }, [message])
  const user = session.user
  if (user?.role !== 'admin')
    return (
      <p className="am-empty" role="alert">
        需要管理员权限
      </p>
    )
  const ctx: Context = { user, go: navigate, notice }
  const has = (cap: (typeof user.caps)[number]) => user.caps.includes(cap)
  const library = has('edit') || has('review') || has('publish')
  const tabs: [string, string, boolean][] = [
    ['/admin', '作品管理', library],
    ['/admin/review', '待审核', has('review')],
    ['/admin/publish', '待发布', has('publish')],
    ['/admin/media', '媒体授权', library],
    ['/admin/complaints', '投诉处理', has('publish')],
    ['/account/accounts', '账号管理', has('accounts')],
    ['/admin/audit', '审计记录', has('audit')],
  ]
  const id = /^\/admin\/work\/([\w-]{1,128})$/.exec(path)?.[1]
  const selected = id || path === '/admin/new' ? '/admin' : path
  const title = tabs.find(([url, , can]) => can && url === selected)?.[1]
  const active = Boolean(title) && (path !== '/admin/new' || has('edit'))
  return (
    <section className="am-admin">
      <div className="am-spread am-top">
        <button className="am-link" onClick={() => navigate('/')}>
          <ArrowLeft size={15} />
          返回作品库
        </button>
        <span className="am-sub">{user.name} · 管理工作台</span>
      </div>
      <nav className="am-tabs" aria-label="管理工作台">
        {tabs.map(
          ([url, name, can]) =>
            can && (
              <button
                key={url}
                aria-current={selected === url ? 'page' : undefined}
                onClick={() => navigate(url)}
              >
                {name}
              </button>
            ),
        )}
      </nav>
      {message && (
        <p className="am-status" role="status">
          <Check size={16} />
          {message}
          <button type="button" className="am-icon" aria-label="关闭提示" onClick={() => notice('')}>
            <X size={15} />
          </button>
        </p>
      )}
      {!active ? (
        <div className="am-empty">
          <p>请从上方选择有权限的管理区域。</p>
        </div>
      ) : id ? (
        <WorkDesk key={id} ctx={ctx} id={id} />
      ) : path === '/admin/new' ? (
        <Editor ctx={ctx} finish={(e) => navigate(workPath(e.id))} close={() => navigate('/admin')} />
      ) : (
        <>
          <div className="am-spread am-head">
            <h1>{title}</h1>
            {has('edit') && path === '/admin' && (
              <button className="am-btn am-solid" onClick={() => navigate('/admin/new')}>
                <Plus size={17} />
                新增作品
              </button>
            )}
          </div>
          {path === '/admin/media' ? (
            <MediaDesk canEdit={has('edit')} />
          ) : path === '/admin/complaints' ? (
            <Complaints ctx={ctx} />
          ) : path === '/admin/audit' ? (
            <Audit />
          ) : (
            <WorkList key={path} path={path} ctx={ctx} />
          )}
        </>
      )}
    </section>
  )
}
