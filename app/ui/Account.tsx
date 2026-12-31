import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight, Check, ChevronRight, LoaderCircle, Search, X } from 'lucide-react'
import { api, type ApiError, type Capability, type Session, type User } from './api'
import './account.css'

type Props = {
  path: string
  navigate: (path: string) => void
  session: Session
  refreshSession: () => Promise<Session>
}
const names: Record<Capability, string> = {
  edit: '编辑',
  review: '审核',
  publish: '发布',
  accounts: '账号管理',
  audit: '审计',
}
const capList = Object.keys(names) as Capability[]
const capNames = (caps: Capability[]) => caps.map((key) => names[key]).join('、') || '普通用户'
const accountPath = '/account'
const titles: Record<string, string> = {
  login: '登录',
  register: '注册账号',
  reset: '找回密码',
  verify: '验证邮箱',
  reauth: '重新验证身份',
  invite: '绑定管理员身份',
}
const post = <T,>(route: string, data: object) =>
  api<T>('/api/' + route, { method: 'POST', body: JSON.stringify(data) })
const message = (error: unknown) =>
  error instanceof Error && !(error instanceof TypeError) ? error.message : '无法连接服务，请稍后再试'

function nextPage() {
  const next = new URLSearchParams(location.search).get('next')
  if (!next?.startsWith('/') || next.startsWith('//') || next.includes('\\')) return accountPath
  const link = new URL(next, location.origin)
  if (
    link.origin !== location.origin ||
    /^\/(?:api|account\/(?:login|reauth|invite|reset|verify))(?:\/|$)/.test(link.pathname)
  )
    return accountPath
  return link.pathname + link.search
}

function Notice({ error, note }: { error?: string; note?: string }) {
  if (error)
    return (
      <p className="ac-message ac-error" role="alert">
        {error}
      </p>
    )
  return note ? (
    <p className="ac-message" role="status">
      <Check size={16} />
      {note}
    </p>
  ) : null
}

function Submit({
  busy,
  children,
  danger = false,
}: {
  busy: boolean
  children: ReactNode
  danger?: boolean
}) {
  return (
    <button type="submit" disabled={busy} className={'ac-btn ac-solid' + (danger ? ' ac-danger' : '')}>
      {busy && <LoaderCircle size={16} className="ac-spin" />}
      {children}
    </button>
  )
}

function Agreement() {
  return (
    <label className="ac-agreement">
      <input type="checkbox" name="agree" required />
      <span>
        我已阅读并同意
        <a href="/terms" target="_blank" rel="noreferrer">
          用户协议
        </a>
        与
        <a href="/privacy" target="_blank" rel="noreferrer">
          隐私政策
        </a>
      </span>
    </label>
  )
}

function Access({ navigate, session, refreshSession, mode }: Props & { mode: string }) {
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [resend, setResend] = useState(false)
  const [verified, setVerified] = useState(false)
  const [setup, setSetup] = useState<{ secret: string; existing: boolean; email: string } | null>(null)
  const token = new URLSearchParams(location.hash.slice(1)).get('token') || ''
  const login = mode === 'login',
    register = mode === 'register',
    invite = mode === 'invite'
  const reset = mode === 'reset',
    verify = mode === 'verify',
    reauth = mode === 'reauth'
  const needPassword = register || login || reauth || (reset && !!token) || (invite && setup)
  const newPass = register || reset || (invite && !setup?.existing)
  const mustOTP = invite || (reauth && session.user?.role === 'admin')
  let action = titles[mode]
  if (reset) action = token ? '重置密码' : '发送重置链接'
  if (verify) action = token ? '确认验证邮箱' : '重新发送验证链接'
  if (invite) action = setup ? '确认绑定并登录' : '查看绑定密钥'
  if (register) action = '注册'
  const title = reset && token ? '设置新密码' : titles[mode]
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = (name: string) => String(data.get(name) ?? '')
    const email = value('email')
    const credentials = { password: value('password'), otp: value('otp') }
    const agreement = data.has('agree') ? { terms: '1.0', privacy: '1.0' } : {}
    setNote('')
    setError('')
    setPending(true)
    try {
      if (newPass && credentials.password !== value('confirm')) throw new Error('两次输入的密码不一致')
      if (register || (verify && !token)) {
        if (register)
          await post('account/register', {
            ...agreement,
            email,
            name: value('name'),
            password: credentials.password,
          })
        else await post('account/resend', { email })
        setNote('若邮箱需要验证，请在本机模拟信箱中打开验证链接。链接 30 分钟内有效。')
        setVerified(true)
      } else if (verify) {
        await post('account/verify', { token })
        setNote('邮箱已验证，可以登录了。')
        setVerified(true)
      } else if (reset) {
        if (token) {
          await post('account/reset', { ...credentials, token })
          await refreshSession()
          setNote('密码已更新，旧会话已失效。请使用新密码登录。')
        } else {
          await post('account/forgot', { email })
          setNote('如果账号可以找回，请在本机模拟信箱查看重置链接。链接 15 分钟内有效。')
        }
        setVerified(true)
      } else if (invite && !setup) {
        if (!token) throw new Error('请从本机模拟信箱打开完整的管理员邀请链接')
        setSetup(await post('account/invite/setup', { token }))
      } else {
        if (invite)
          await post('account/invite/activate', {
            ...credentials,
            ...agreement,
            token,
            name: value('name'),
          })
        else await post(login ? 'login' : 'account/reauth', { ...credentials, email })
        await refreshSession()
        if (invite) history.replaceState(null, '', '/account')
        navigate(nextPage())
      }
    } catch (e) {
      setResend((e as ApiError).code === 'UNVERIFIED')
      setError(message(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="ac-access">
      <h1>{title}</h1>
      {reauth && <p>为保护账号安全，请再次验证当前账号。验证结果在 5 分钟内有效。</p>}
      {invite && !setup && <p>仅限收到邀请的管理员。请准备好可生成六位动态口令的验证器。</p>}
      {setup && (
        <div className="ac-secret">
          <strong>{setup.email}</strong>
          <p>在验证器中选择手动添加，输入下方密钥，选择基于时间的六位口令。请勿转发或分享密钥。</p>
          <code>{setup.secret}</code>
        </div>
      )}
      {verified ? (
        <>
          <Notice note={note} />
          <button type="button" className="ac-btn ac-solid" onClick={() => navigate('/account/login')}>
            前往登录
          </button>
        </>
      ) : (
        <form className="ac-form" onSubmit={submit}>
          {(login || register || (!token && (reset || verify))) && (
            <label>
              邮箱
              <input required type="email" name="email" autoComplete="email" maxLength={254} />
            </label>
          )}
          {(register || (invite && setup && !setup.existing)) && (
            <label>
              昵称
              <input name="name" autoComplete="nickname" maxLength={48} placeholder="选填" />
            </label>
          )}
          {needPassword && (
            <label>
              {newPass ? '设置密码' : invite || reauth ? '当前密码' : '密码'}
              <input
                required
                type="password"
                name="password"
                minLength={newPass ? 12 : 1}
                maxLength={128}
                placeholder={newPass ? '12 至 128 个字符' : undefined}
                autoComplete={newPass ? 'new-password' : 'current-password'}
              />
            </label>
          )}
          {needPassword && newPass && (
            <label>
              确认密码
              <input required type="password" name="confirm" autoComplete="new-password" maxLength={128} />
            </label>
          )}
          {needPassword && (login || reset || mustOTP) && (
            <label>
              动态口令{!mustOTP && <small>仅管理员填写</small>}
              <input
                name="otp"
                autoComplete="one-time-code"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                placeholder="验证器中的 6 位数字"
                required={mustOTP}
              />
            </label>
          )}
          {(register || (invite && setup && !setup.existing)) && <Agreement />}
          <Notice error={error} note={note} />
          <Submit busy={pending}>{action}</Submit>
        </form>
      )}
      <div className="ac-links">
        {login && <button onClick={() => navigate('/account/register')}>注册账号</button>}
        {login && <button onClick={() => navigate('/account/reset')}>忘记密码</button>}
        {(resend || (verified && register)) && (
          <button onClick={() => navigate('/account/verify')}>重发验证链接</button>
        )}
        {!login && !verified && (
          <button onClick={() => navigate(reauth ? '/account' : '/account/login')}>
            {reauth ? '返回账号中心' : '返回登录'}
          </button>
        )}
      </div>
    </div>
  )
}

function Center({ navigate, session, refreshSession, path }: Props) {
  const user = session.user!
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const security = path === '/account/security'
  async function change(route: string, data: object = {}) {
    setBusy(true)
    setError('')
    setNote('')
    try {
      await post(route, data)
      await refreshSession()
      if (route === 'account/profile') setNote('昵称已更新')
      else navigate('/')
    } catch (e) {
      if ((e as ApiError).code === 'REAUTH') navigate('/account/reauth?next=' + encodeURIComponent(path))
      else setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const items: [string, string][] = [
    ['/saved', '我的收藏'],
    ['/account/security', '账号安全'],
  ]
  if (user.role === 'admin') {
    if (user.caps.some((cap) => ['edit', 'review', 'publish'].includes(cap)))
      items.push(['/admin', '作品管理'])
    if (user.caps.includes('accounts')) items.push(['/account/accounts', '账号管理'])
    if (user.caps.includes('audit')) items.push(['/admin/audit', '审计记录'])
  }
  return (
    <div className="ac-center">
      {security && (
        <button className="ac-link" onClick={() => navigate('/account')}>
          <ArrowLeft size={15} />
          账号中心
        </button>
      )}
      <h1>{security ? '账号安全' : '账号中心'}</h1>
      <div className="ac-summary">
        <strong>{user.name}</strong>
        <span>{user.email}</span>
        {user.role === 'admin' && <small>{capNames(user.caps)}</small>}
      </div>
      {!security ? (
        <>
          <form
            className="ac-profile"
            onSubmit={(e) => {
              e.preventDefault()
              void change('account/profile', { name: new FormData(e.currentTarget).get('name') })
            }}
          >
            <label>
              昵称
              <input name="name" required defaultValue={user.name} maxLength={48} />
            </label>
            <Submit busy={busy}>保存昵称</Submit>
          </form>
          <nav className="ac-menu" aria-label="个人账号">
            {items.map(([target, label]) => (
              <button key={target} onClick={() => navigate(target)}>
                {label}
                <ChevronRight size={17} />
              </button>
            ))}
          </nav>
          <button className="ac-btn" disabled={busy} onClick={() => change('logout')}>
            退出登录
          </button>
        </>
      ) : (
        <>
          <nav className="ac-menu" aria-label="安全设置">
            <button onClick={() => navigate('/account/reset')}>
              重置密码
              <ArrowUpRight size={16} />
            </button>
            <button onClick={() => navigate('/account/reauth?next=/account/security')}>
              重新验证身份
              <ArrowUpRight size={16} />
            </button>
            <button onClick={() => change('account/logout-all')} disabled={busy}>
              退出所有设备
            </button>
          </nav>
          {user.role === 'admin' ? (
            <p>管理员已启用动态口令。如需注销，请先通过双人复核卸任。</p>
          ) : !deleting ? (
            <button className="ac-link ac-error" onClick={() => setDeleting(true)}>
              注销账号
            </button>
          ) : (
            <form
              className="ac-form"
              onSubmit={(e) => {
                e.preventDefault()
                void change('account/delete', { confirm: new FormData(e.currentTarget).get('confirm') })
              }}
            >
              <p>注销将立即移除账号资料及全部云端收藏，无法恢复。</p>
              <label>
                请输入“注销账号”确认
                <input name="confirm" required autoComplete="off" pattern="注销账号" />
              </label>
              <div className="ac-actions">
                <button type="button" className="ac-btn" onClick={() => setDeleting(false)}>
                  取消
                </button>
                <Submit busy={busy} danger>
                  确认注销
                </Submit>
              </div>
            </form>
          )}
        </>
      )}
      <Notice error={error} note={note} />
    </div>
  )
}

type Person = Pick<User, 'name' | 'role' | 'id' | 'caps' | 'email'> & {
  status: 'active' | 'disabled' | 'pending' | 'invited'
}
type Grant = {
  id: string
  role: User['role']
  initiator: string
  target: string
  targetName: string
  proposerName: string
  caps: Capability[]
  reason: string
  state: 'pending' | 'enrolling'
}
type People = { users: Person[]; total: number; page: number; limit: number; requests: Grant[] }
const operation = {
  disable: '停用账号',
  enable: '启用账号',
  revoke: '撤销会话',
  verify: '激活账号',
  propose: '申请权限变更',
  approve: '批准申请',
  reject: '退回申请',
}
type Action =
  | { name: 'disable' | 'enable' | 'revoke' | 'verify' | 'propose'; person: Person }
  | { name: 'approve' | 'reject'; grant: Grant }
const states = { active: '正常', disabled: '已停用', pending: '待验证', invited: '待绑定' }

function Confirmation({
  action,
  close,
  onSaved,
  navigate,
}: {
  action: Action
  close: () => void
  onSaved: (note: string) => void
  navigate: Props['navigate']
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [role, setRole] = useState('person' in action ? action.person.role : 'user')
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const reason = data.get('reason')
    setBusy(true)
    setError('')
    try {
      if ('grant' in action) {
        const result = await post<{ state: string }>('account/admin/decide', {
          id: action.grant.id,
          approve: action.name === 'approve',
          reason,
        })
        onSaved(
          result.state === 'enrolling'
            ? '已生成绑定邀请。对方完成动态口令验证后权限生效。'
            : '复核结果已记录',
        )
      } else if (action.name === 'propose') {
        await post('account/admin/propose', {
          targetId: action.person.id,
          role,
          caps: role === 'user' ? [] : data.getAll('caps'),
          reason,
        })
        onSaved('已提交给另一位账号管理员复核')
      } else {
        await post('account/admin/status', { targetId: action.person.id, action: action.name, reason })
        onSaved(
          action.name === 'verify'
            ? '账号已激活，用户现在可以直接登录'
            : '账号状态已更新，旧会话已撤销',
        )
      }
    } catch (e) {
      if ((e as ApiError).code === 'REAUTH') navigate('/account/reauth?next=/account/accounts')
      else setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={ref}
      className="ac-dialog"
      aria-labelledby="ac-operation"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form className="ac-form" onSubmit={submit}>
        <div className="ac-row">
          <h2 id="ac-operation">{operation[action.name]}</h2>
          <button type="button" aria-label="关闭" onClick={close} disabled={busy}>
            <X size={20} />
          </button>
        </div>
        {'person' in action ? (
          <p>
            {action.person.name} · {action.person.email}
          </p>
        ) : (
          <p>
            {action.grant.targetName} → {capNames(action.grant.caps)}
            <br />
            {action.grant.reason}
          </p>
        )}
        {action.name === 'propose' && (
          <>
            <label>
              变更后的角色
              <select value={role} onChange={(e) => setRole(e.target.value as User['role'])}>
                <option value="user">普通用户</option>
                <option value="admin">管理员</option>
              </select>
            </label>
            {role === 'admin' && (
              <fieldset className="ac-caps">
                <legend>管理员职责</legend>
                {capList.map((cap) => (
                  <label key={cap}>
                    <input
                      name="caps"
                      type="checkbox"
                      value={cap}
                      defaultChecked={action.person.caps.includes(cap)}
                    />
                    {names[cap]}
                  </label>
                ))}
              </fieldset>
            )}
            <p>提交后须由另一名账号管理员复核。申请人和目标账号都不能复核。</p>
          </>
        )}
        <label>
          操作理由
          <textarea name="reason" required rows={3} maxLength={300} />
        </label>
        <Notice error={error} />
        <div className="ac-actions">
          <button className="ac-btn" type="button" disabled={busy} onClick={close}>
            取消
          </button>
          <Submit busy={busy} danger={action.name === 'disable'}>
            {operation[action.name]}
          </Submit>
        </div>
      </form>
    </dialog>
  )
}

function PeopleAdmin({ session, navigate }: Props) {
  const [page, setPage] = useState(1)
  const [q, setQuery] = useState('')
  const [data, setData] = useState<People>()
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [action, setAction] = useState<Action | null>(null)
  const [refresh, setRefresh] = useState(0)
  const me = session.user!
  useEffect(() => {
    const controller = new AbortController()
    api<People>('/api/account/admin/users?' + new URLSearchParams({ page: String(page), q, limit: '20' }), {
      signal: controller.signal,
    })
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result)
          setError('')
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setData(undefined)
          setError(message(e))
        }
      })
    return () => controller.abort()
  }, [q, page, refresh])
  return (
    <div className="ac-people">
      <button className="ac-link" onClick={() => navigate('/account')}>
        <ArrowLeft size={15} />
        账号中心
      </button>
      <h1>账号管理</h1>
      <Notice error={error} note={note} />
      {data && data.requests.length > 0 && (
        <div className="ac-requests">
          <h2>权限申请</h2>
          {data.requests.map((grant) => (
            <article key={grant.id} className="ac-person">
              <div>
                <strong>
                  {grant.targetName} → {capNames(grant.caps)}
                </strong>
                <p>
                  {grant.proposerName} 提交 · {grant.reason}
                </p>
              </div>
              {grant.state === 'enrolling' ? (
                <span>等待绑定动态口令</span>
              ) : [grant.target, grant.initiator].includes(me.id) ? (
                <span>等待独立复核</span>
              ) : (
                <div className="ac-actions">
                  <button className="ac-btn" onClick={() => setAction({ name: 'reject', grant })}>
                    退回
                  </button>
                  <button className="ac-btn ac-solid" onClick={() => setAction({ name: 'approve', grant })}>
                    批准
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
      <form
        className="ac-search"
        onSubmit={(e) => {
          e.preventDefault()
          setPage(1)
          setQuery(String(new FormData(e.currentTarget).get('q') || '').trim())
          setNote('')
        }}
      >
        <input
          type="search"
          name="q"
          aria-label="查找账号"
          maxLength={100}
          placeholder="搜索昵称、邮箱或账号 ID"
        />
        <button type="submit" className="ac-btn">
          <Search size={15} />
          查找
        </button>
      </form>
      {!data ? (
        !error && <p role="status">正在读取账号…</p>
      ) : (
        <>
          <p>共 {data.total} 个账号</p>
          {data.users.map((person) => (
            <article key={person.id} className="ac-person">
              <div>
                <strong>
                  {person.name}
                  {person.id === me.id && '（本人）'}
                </strong>
                <p>
                  {person.email} · {states[person.status]} · {capNames(person.caps)}
                </p>
              </div>
              {person.id !== me.id && (
                <div className="ac-actions">
                  {person.role === 'user' && person.status === 'pending' && (
                    <button className="ac-btn ac-solid" onClick={() => setAction({ name: 'verify', person })}>
                      激活账号
                    </button>
                  )}
                  {person.status === 'active' && (
                    <button className="ac-btn" onClick={() => setAction({ name: 'propose', person })}>
                      变更权限
                    </button>
                  )}
                  {person.role === 'user' && person.status === 'active' && (
                    <>
                      <button className="ac-btn" onClick={() => setAction({ name: 'revoke', person })}>
                        撤销会话
                      </button>
                      <button className="ac-btn" onClick={() => setAction({ name: 'disable', person })}>
                        停用
                      </button>
                    </>
                  )}
                  {person.status === 'disabled' && (
                    <button className="ac-btn" onClick={() => setAction({ name: 'enable', person })}>
                      启用
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
          {data.total > data.limit && (
            <div className="ac-row">
              <button className="ac-btn" disabled={page === 1} onClick={() => setPage(page - 1)}>
                上一页
              </button>
              <span>
                {page} / {Math.ceil(data.total / data.limit)}
              </span>
              <button
                className="ac-btn"
                disabled={page * data.limit >= data.total}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
      {action && (
        <Confirmation
          action={action}
          navigate={navigate}
          close={() => setAction(null)}
          onSaved={(value) => {
            setAction(null)
            setNote(value)
            setRefresh((n) => n + 1)
          }}
        />
      )}
    </div>
  )
}

export default function Account(props: Props) {
  const { path, session, navigate } = props
  const mode = path.split('/')[2] || ''
  let content: ReactNode
  if (Object.hasOwn(titles, mode) && (mode !== 'reauth' || session.user))
    content = <Access {...props} mode={mode} key={path} />
  else if (!session.user)
    content = (
      <div className="ac-access">
        <h1>请先登录</h1>
        <button
          className="ac-btn ac-solid"
          onClick={() => navigate('/account/login?next=' + encodeURIComponent(path))}
        >
          登录
        </button>
      </div>
    )
  else if (mode === 'accounts')
    content = session.user.caps.includes('accounts') ? (
      <PeopleAdmin {...props} />
    ) : (
      <p role="alert">此账号没有管理权限。</p>
    )
  else content = <Center key={path} {...props} />
  return <section className="ac-page">{content}</section>
}
