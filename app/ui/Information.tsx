import { useState, type FormEvent } from 'react'
import { api } from './api'
import { validId } from './navigation'

function Complaint({ workId }: { workId: string }) {
  const [ticket, setTicket] = useState('')
  const [error, setError] = useState('')
  const [busy, wait] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const fields = new FormData(event.currentTarget)
    const contact = String(fields.get('contact') ?? '').trim()
    const message = String(fields.get('message') ?? '').trim()
    if (contact.length < 3 || message.length < 5) {
      setError('请填写有效联系方式和至少 5 个字的问题说明')
      return
    }
    wait(true)
    setError('')
    try {
      const result = await api<{ id: string }>('/api/complaints', {
        method: 'POST',
        body: JSON.stringify({ contact, message, workId: validId(workId) ? workId : undefined }),
      })
      setTicket(result.id)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '提交失败，请稍后重试')
    } finally {
      wait(false)
    }
  }
  return (
    <article className="reading-page">
      <h1>投诉与反馈</h1>
      {ticket ? (
        <div role="status">
          <h2>已收到反馈</h2>
          <p>请保留受理编号 {ticket}，以便后续核对。</p>
          <a href="/">返回作品库</a>
        </div>
      ) : (
        <>
          <p>如需更正作品资料、反映版权问题或提出隐私请求，请留下联系方式和具体说明。</p>
          {workId && <p>相关作品编号　{workId}</p>}
          <form className="complaint-form" onSubmit={submit}>
            <label>
              联系方式
              <input
                name="contact"
                autoComplete="email"
                placeholder="邮箱或其他可回复的联系方式"
                required
                minLength={3}
                maxLength={180}
              />
            </label>
            <label>
              问题说明
              <textarea
                name="message"
                rows={6}
                required
                minLength={5}
                maxLength={3000}
                placeholder="可附作品地址、需更正的内容或权利依据链接，请勿填写口令或证件号码。"
              />
            </label>
            <p>
              联系方式和说明用于受理、核查与回复。详见
              <a href="/privacy" target="_blank" rel="noreferrer">
                隐私政策
              </a>
              。
            </p>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy} type="submit">
              {busy ? '正在提交…' : '提交反馈'}
            </button>
          </form>
        </>
      )}
    </article>
  )
}

export function Information({ path, params }: { path: string; params: URLSearchParams }) {
  const id = params.get('work') ?? ''
  if (path === '/complaints') return <Complaint workId={validId(id) ? id : ''} />
  if (path === '/about')
    return (
      <article className="reading-page">
        <h1>关于与版权</h1>
        <p>
          私选是一份跨媒介的作品目录。编辑团队挑选游戏、书籍、影视、音乐等作品，给出评分和简评。读者可以按兴趣检索，也可以收藏留待日后阅读。
        </p>
        <h2>编辑与评分</h2>
        <p>
          每条简评代表编辑的独立看法。排行榜按编辑评分排序，不统计用户投票。详见
          <a href="/scores">评分标准</a>。
        </p>
        <h2>图片与资料</h2>
        <p>
          作品及其图像的权利归各自权利人所有。可公开的署名和来源随作品详情展示。请在转载或另作使用前向权利人确认许可范围。
        </p>
        <p>
          如有内容错误或权利争议，请通过<a href="/complaints">投诉与反馈</a>提供作品链接及相关说明。
        </p>
      </article>
    )
  if (path === '/privacy')
    return (
      <article className="reading-page">
        <h1>隐私政策</h1>
        <p className="policy-version">版本 1.0</p>
        <h2>浏览和收藏</h2>
        <p>
          公开作品无需登录即可浏览。站点使用浏览器本地存储记住外观、视图和游客收藏的作品编号。打开本机收藏时，站点用这些编号查询仍然公开的作品。清除站点数据会移除本机收藏和偏好。
        </p>
        <p>
          登录后，账号收藏由服务器保存，用于跨设备同步。将本机或文件中的收藏合并到账号前需要确认。导入只处理作品编号清单。
        </p>
        <h2>身份和安全</h2>
        <p>
          邮箱和昵称用于注册、登录、身份核验及账号找回。站点使用会话 Cookie
          维持登录，并记录必要的会话和安全操作信息，用于保护账号与处理异常。
        </p>
        <h2>管理个人信息</h2>
        <p>
          可在<a href="/account">账号中心</a>管理资料和设备或申请注销，在<a href="/saved">我的收藏</a>
          中移除作品。投诉中提交的联系方式与说明供有权限的人员核查和回复。
        </p>
        <p>
          如需查询、更正或删除个人信息，可通过<a href="/complaints">投诉与反馈</a>
          提出请求。请勿提交密码、验证码等敏感凭据。
        </p>
      </article>
    )
  return (
    <article className="reading-page">
      <h1>用户协议</h1>
      <p className="policy-version">版本 1.0</p>
      <h2>使用范围</h2>
      <p>
        私选提供作品目录、编辑推荐、检索与个人收藏。评分和简评供欣赏作品时参考。收藏不会影响作品评分或榜单顺序。
      </p>
      <h2>账号与内容</h2>
      <p>
        注册时请提供本人可使用的邮箱，并妥善保管登录凭据。不得冒用他人身份、越权访问非公开资料或干扰服务。发现账号异常时，请及时退出其他设备并重设密码。
      </p>
      <p>作品可能因编辑调整或授权变化停止展示。此时收藏中只保留可移除的不可用记录。</p>
      <h2>版权和反馈</h2>
      <p>
        站点展示作品信息不代表授予复制或再发布许可。请尊重作品权利并遵守<a href="/about">版权说明</a>
        。涉及个人信息的处理见<a href="/privacy">隐私政策</a>，如有问题可提交<a href="/complaints">反馈</a>
        。
      </p>
    </article>
  )
}
