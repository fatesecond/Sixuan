import { useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, Check, ChevronRight, Eye, FilePenLine, RotateCw } from 'lucide-react'
import { media } from './catalog'
import type { Match } from './discovery'
import { MediaInputs, RightsSummary, type MediaList } from './AdminMedia'
import { TitleSearch } from './TitleSearch'
import {
  actions,
  Badge,
  base,
  center,
  Dialog,
  ErrorBox,
  eventName,
  formatDate,
  hasCover,
  Loading,
  Photo,
  post,
  Preview,
  stage,
  useRecord,
  workAPI,
  workPath,
  type Action,
  type Catalog,
  type Context,
  type Detail,
  type Draft,
  type Entry,
  type Version,
} from './adminCommon'

const blank: Draft = {
  title: '',
  originalTitle: '',
  category: media[0],
  creator: '',
  year: null,
  score: null,
  tags: [],
  review: '',
  website: '',
  sourceUrl: '',
  sourceNote: '',
  coverId: '',
  credit: '',
  cover: '',
  backdropId: '',
  backdropCredit: '',
  backdrop: '',
  featured: false,
  featureOrder: 0,
  coverArt: center,
  editorialConfirmed: false,
}

function display(data: Draft) {
  const art = data.coverArt || center
  return {
    名称: data.title,
    原名: data.originalTitle,
    类型: data.category,
    发行年份: data.year,
    创作者: data.creator,
    站方评分: data.score,
    简评: data.review,
    标签: data.tags?.join('、'),
    作品链接: data.website,
    资料来源: data.sourceUrl,
    资料说明: data.sourceNote,
    评价复核: data.editorialConfirmed ? '已确认' : '未确认',
    精选: data.featured ? '是' : '否',
    精选顺序: data.featured ? data.featureOrder : null,
    封面署名: data.credit,
    横幅署名: data.backdropCredit,
    封面构图: [art.x, art.y, art.zoom].map((n) => Math.round(n * 100) + '%').join(' / '),
  }
}

function Changes({
  before,
  after,
  headings = ['线上版本', '当前版本'],
}: {
  before: Draft
  after: Draft
  headings?: string[]
}) {
  const a = display(before),
    b = display(after)
  const keys = (Object.keys(a) as Array<keyof typeof a>).filter((k) => a[k] !== b[k])
  const pictures = (['cover', 'backdrop'] as const).filter((k) =>
    k === 'cover' ? before.coverId !== after.coverId : before.backdropId !== after.backdropId,
  )
  if (!keys.length && !pictures.length) return <p className="am-sub">作品字段与图片均无差异。</p>
  const label = (s: unknown) => (s === null || s === undefined || s === '' ? '—' : String(s))
  return (
    <table className="am-diff">
      <thead>
        <tr>
          <th>字段</th>
          <th>{headings[0]}</th>
          <th>{headings[1]}</th>
        </tr>
      </thead>
      <tbody>
        {pictures.map((k) => (
          <tr key={k}>
            <th>{k === 'cover' ? '封面' : '横幅'}</th>
            {[before, after].map((d, i) => (
              <td key={i}>
                {d[k] ? (
                  <div className="am-photo am-original">
                    <Photo url={d[k]} />
                  </div>
                ) : (
                  '—'
                )}
              </td>
            ))}
          </tr>
        ))}
        {keys.map((k) => (
          <tr key={k}>
            <th>{k}</th>
            <td>{label(a[k])}</td>
            <td>{label(b[k])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Conflict({ id, mine, reset }: { id: string; mine: Draft; reset: () => void }) {
  const latest = useRecord<Detail>(workAPI(id))
  return (
    <section className="am-stack am-border">
      <h3>服务器已有更新</h3>
      {latest.data ? (
        <Changes before={latest.data.entry.version.data} after={mine} headings={['最新版本', '我的输入']} />
      ) : (
        <Loading error={latest.error} retry={latest.reload} />
      )}
      <p className="am-sub">你的输入尚未保存。请先复制需要保留的内容，再载入最新版本。</p>
      <button
        className="am-btn"
        type="button"
        onClick={() => {
          if (confirm('放弃本次输入，载入最新版本？')) reset()
        }}
      >
        载入最新版本
      </button>
    </section>
  )
}

function tagsOf(raw: string) {
  const out: string[] = []
  const known = new Set<string>()
  for (const part of raw.split(/[，,、;；\n]/)) {
    const tag = part.normalize('NFKC').trim().replace(/\s+/g, ' ')
    const key = tag.toLowerCase()
    if (tag && !known.has(key)) {
      out.push(tag)
      known.add(key)
    }
  }
  return out
}

export function Editor({
  entry,
  ctx,
  finish,
  close,
}: {
  entry?: Entry
  ctx: Context
  finish: (entry: Entry) => void
  close: () => void
}) {
  const catalog = useRecord<Catalog>(base + '/works?limit=1')
  const categories = Array.from(new Set([...media, ...(catalog.data?.categories || [])]))
  const initial = { ...blank, ...entry?.version.data }
  const [data, set] = useState(initial)
  const [tags, setTags] = useState(initial.tags.join('、'))
  const [match, setMatch] = useState<Match>()
  const draft = { ...data, tags: tagsOf(tags) }
  const [preview, show] = useState(false)
  const [uploading, block] = useState(false)
  const [pending, busy] = useState(false)
  const [error, fail] = useState<unknown>()
  const [conflict, conflicted] = useState(false)
  const key = useRef({ body: '', key: '' })
  const ref = useRef<HTMLFormElement>(null)
  const dirty =
    JSON.stringify(initial) !== JSON.stringify(draft) || tags !== initial.tags.join('、') || uploading
  const edit = (patch: Partial<Draft>) => set((d) => ({ ...d, ...patch }))
  function applyMatch(item: Match) {
    setMatch(item)
    const note = [item.source, item.license].filter(Boolean).join(' · ')
    set((d) => ({
      ...d,
      title: item.title || d.title,
      originalTitle: item.originalTitle || d.originalTitle,
      creator: item.creator || d.creator,
      year: item.year ?? d.year,
      sourceUrl: item.sourceUrl || d.sourceUrl,
      sourceNote: note || d.sourceNote,
    }))
    if (item.tags.length && !tags.trim()) setTags(item.tags.join('、'))
  }
  const bind = (
    name:
      | 'title'
      | 'originalTitle'
      | 'category'
      | 'creator'
      | 'website'
      | 'sourceUrl'
      | 'sourceNote'
      | 'review',
  ) => ({
    name,
    value: data[name] || '',
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      edit({ [name]: e.target.value, ...(name === 'review' ? { editorialConfirmed: false } : {}) }),
  })
  function leave() {
    if (pending || uploading) return
    if (dirty && !window.confirm('放弃未保存的修改？')) return
    ref.current?.removeAttribute('data-unsaved')
    close()
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (pending || uploading || conflict) return
    fail(null)
    busy(true)
    try {
      if (!data.title.trim()) throw Error('请输入作品名称。')
      if (draft.tags.length > 20 || draft.tags.some((tag) => tag.length > 32))
        throw Error('最多 20 个标签，每个最多 32 个字符。')
      const normalized = data.category.normalize('NFKC').trim().replace(/\s+/g, ' ')
      const category =
        categories.find((c) => c.normalize('NFKC').toLowerCase() === normalized.toLowerCase()) || normalized
      const clean = {
        title: data.title,
        originalTitle: data.originalTitle,
        creator: data.creator,
        category,
        score: data.score,
        year: data.year,
        tags: draft.tags,
        review: data.review,
        website: data.website,
        sourceUrl: data.sourceUrl,
        sourceNote: data.sourceNote,
        featured: data.featured,
        featureOrder: data.featureOrder,
        coverId: data.coverId,
        backdropId: data.backdropId,
        coverArt: data.coverArt || center,
        editorialConfirmed: data.editorialConfirmed,
      }
      const body = JSON.stringify(clean)
      if (key.current.body !== body) key.current = { body, key: crypto.randomUUID() }
      const result = await post<{ entry: Entry }>(entry ? workAPI(entry.id) + '/save' : base + '/works', {
        ...(entry ? { revision: entry.revision, versionId: entry.version.id } : {}),
        data: clean,
        key: key.current.key,
      })
      ref.current?.removeAttribute('data-unsaved')
      ctx.notice('草稿已保存。预览并核对全部授权后，可提交审核。')
      finish(result.entry)
    } catch (err) {
      fail(err)
      if ((err as { status?: number }).status === 409 && entry) conflicted(true)
    } finally {
      busy(false)
    }
  }
  return (
    <form ref={ref} data-unsaved={dirty} onSubmit={save} className="am-stack am-editor">
      <div className="am-spread">
        <button className="am-link" type="button" disabled={pending || uploading} onClick={leave}>
          <ArrowLeft size={16} />
          取消编辑
        </button>
        <span className="am-sub">{dirty ? '未保存' : entry ? '已保存草稿' : '新增草稿'}</span>
      </div>
      <div className="am-save">
        <div className="am-spread">
          <h1>{entry ? '编辑草稿' : '新增作品'}</h1>
          <div className="am-row">
            <button
              type="button"
              className="am-btn"
              disabled={uploading || pending}
              onClick={() => show(true)}
            >
              <Eye size={16} />
              预览
            </button>
            <button type="submit" className="am-btn am-solid" disabled={uploading || pending || conflict}>
              {pending ? '保存中…' : '保存草稿'}
            </button>
          </div>
        </div>
        <ErrorBox error={error} />
      </div>
      {conflict && entry && <Conflict id={entry.id} mine={draft} reset={() => finish(entry)} />}
      <fieldset className="am-layout" disabled={pending || uploading}>
        <section className="am-stack">
          <h2>作品资料</h2>
          <TitleSearch
            title={data.title}
            category={data.category}
            initialCategory={initial.category}
            onText={(value) => edit({ title: value })}
            onPick={applyMatch}
            onBest={(item) => setMatch((current) => current ?? item)}
          />
          <label>
            原名
            <input maxLength={240} {...bind('originalTitle')} />
          </label>
          <div className="am-pair">
            <label>
              类型
              <input
                list="am-categories"
                maxLength={32}
                {...bind('category')}
                placeholder="选择或输入类型"
              />
              <datalist id="am-categories">
                {categories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
            <label>
              发行年份
              <input
                name="year"
                type="number"
                min="1"
                max="9999"
                inputMode="numeric"
                value={data.year ?? ''}
                onChange={(e) => edit({ year: e.target.value ? Number(e.target.value) : null })}
              />
            </label>
          </div>
          <label>
            创作者
            <input maxLength={240} {...bind('creator')} />
          </label>
          <label>
            标签
            <input
              value={tags}
              name="tags"
              onChange={(e) => setTags(e.target.value)}
              placeholder="用顿号或逗号分隔，最多 20 个"
            />
          </label>
          <label>
            作品链接
            <input
              type="url"
              maxLength={2048}
              pattern="https://.+"
              placeholder="https://"
              {...bind('website')}
            />
          </label>
          <label>
            资料来源链接
            <input
              type="url"
              maxLength={2048}
              pattern="https://.+"
              placeholder="https://"
              {...bind('sourceUrl')}
            />
          </label>
          <label>
            资料来源说明
            <textarea rows={2} maxLength={2000} {...bind('sourceNote')} />
          </label>
          <h2 className="am-section">站方评价</h2>
          <label>
            评分
            <input
              name="score"
              type="number"
              min={0}
              max={100}
              value={data.score ?? ''}
              inputMode="numeric"
              placeholder="0–100"
              onChange={(e) =>
                edit({ score: e.target.value ? Number(e.target.value) : null, editorialConfirmed: false })
              }
            />
          </label>
          <label>
            简评
            <textarea rows={5} maxLength={4000} {...bind('review')} />
          </label>
          <label className="am-check">
            <input
              name="editorialConfirmed"
              type="checkbox"
              checked={!!data.editorialConfirmed}
              onChange={(e) => edit({ editorialConfirmed: e.target.checked })}
            />
            已逐项复核评分和简评，可作为站方意见送审
          </label>
        </section>
        <aside className="am-stack">
          <h2>展示图片</h2>
          <MediaInputs draft={draft} match={match} change={edit} block={block} />
          <h2 className="am-section">首页精选</h2>
          <label className="am-check">
            <input
              type="checkbox"
              name="featured"
              checked={!!data.featured}
              onChange={(e) => edit({ featured: e.target.checked })}
            />
            在首页精选中展示
          </label>
          {data.featured && (
            <>
              <label>
                精选顺序
                <input
                  type="number"
                  name="featureOrder"
                  min={0}
                  max={999999}
                  defaultValue={data.featureOrder || 0}
                  onChange={(e) => edit({ featureOrder: Number(e.target.value) })}
                />
              </label>
              <p className="am-sub">数字较小的作品排在前面。未设置横幅时使用获准封面。</p>
            </>
          )}
        </aside>
      </fieldset>
      {preview && (
        <Dialog title="草稿预览" wide close={() => show(false)}>
          <div className="am-dialog-body">
            <Preview draft={draft} />
          </div>
        </Dialog>
      )}
    </form>
  )
}

const explanations: Record<Action, string> = {
  save: '',
  submit: '送审后该版本将被冻结。需由未参与编辑的审核人复核，当前线上内容不会改变。',
  approve: '请核对事实、评分、来源、链接及图片授权。通过后进入待发布队列。',
  return: '退回意见将显示在编辑的工作台。修改后需再次送审。',
  withdraw: '确认撤回本次送审？重新编辑时需创建修订。',
  publish: '将此版本同步到作品库、详情、排行榜、专题、收藏和分享图，替代当前生效版本。',
  offline:
    '将停止公开展示，包括首页、搜索、详情、榜单、专题、收藏、分享图和站点地图。重新上线需要重新审核。',
  archive: '归档后默认从管理列表隐藏，作品版本与操作记录会保留。',
  revise: '复制所选版本到新草稿，保留作品 ID。重新核对资料与授权、完成审核后才可发布。',
}
function ActDialog({
  action,
  entry,
  version,
  done,
  close,
}: {
  action: Action
  entry: Entry
  version: Version
  done: () => void
  close: () => void
}) {
  const [reason, edit] = useState('')
  const [key] = useState(() => crypto.randomUUID())
  const [pending, busy] = useState(false)
  const [error, fail] = useState<unknown>()
  const required = ['submit', 'return', 'offline', 'archive'].includes(action)
  const label = actions[action]
  const confirm = ['publish', 'submit', 'approve', 'offline', 'archive'].includes(action)
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (pending) return
    if (required && !reason.trim())
      return fail(Error('请输入' + (action === 'submit' ? '变更说明' : '操作原因')))
    busy(true)
    fail(null)
    try {
      await post(workAPI(entry.id) + '/' + action, {
        key,
        revision: entry.revision,
        versionId: version.id,
        reason: reason.trim(),
      })
      done()
    } catch (e) {
      fail(e)
      busy(false)
    }
  }
  function cancel() {
    if (!reason.trim() || window.confirm('放弃本次输入？')) close()
  }
  return (
    <Dialog title={label} close={cancel} locked={pending}>
      <form onSubmit={submit} data-unsaved={Boolean(reason.trim())}>
        <div className="am-dialog-body am-stack">
          <strong>
            《{version.data.title}》 · 第 {version.number} 版
          </strong>
          <p>{explanations[action]}</p>
          <label>
            {action === 'submit' ? '变更说明' : action === 'return' ? '退回意见' : '操作原因'}
            {!required && '（选填）'}
            <textarea
              required={required}
              maxLength={500}
              rows={3}
              value={reason}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          {confirm && (
            <label className="am-check">
              <input type="checkbox" required />
              {action === 'offline' || action === 'archive'
                ? '已确认影响范围'
                : action === 'submit'
                  ? '已预览作品并核对资料和授权'
                  : '已核对版本、审批材料与展示授权'}
            </label>
          )}
          <ErrorBox error={error} />
        </div>
        <footer className="am-dialog-actions">
          <button className="am-btn" type="button" disabled={pending} onClick={cancel}>
            取消
          </button>
          <button
            className={'am-btn ' + (['offline', 'archive'].includes(action) ? 'am-danger' : 'am-solid')}
            disabled={pending}
          >
            {pending ? '处理中…' : '确认' + label}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}

function RightsPanel({ data }: { data: Draft }) {
  const needsAssets = Boolean(data.coverId || data.backdropId)
  const list = useRecord<MediaList>(needsAssets ? base + '/media' : '')
  if (!needsAssets) return null
  if (!list.data) return <Loading error={list.error} retry={list.reload} />
  const { media } = list.data
  return (
    <div className="am-stack">
      {(
        [
          ['封面', data.coverId],
          ['横幅', data.backdropId],
        ] as const
      ).map(([name, id]) => {
        if (!id) return null
        const a = media.find((asset) => asset.id === id)
        return (
          <div className="am-stack" key={id + name}>
            <h3>{name}授权</h3>
            {a ? <RightsSummary asset={a} /> : <p className="am-sub">暂时无法读取该图片的授权信息</p>}
          </div>
        )
      })}
    </div>
  )
}

export function WorkDesk({ id, ctx }: { id: string; ctx: Context }) {
  const query = useRecord<Detail>(workAPI(id))
  const [versionId, select] = useState('')
  const [action, act] = useState<{ name: Action; version: Version }>()
  const [editing, edit] = useState(false)
  const [preview, show] = useState(false)
  if (!query.data) return <Loading error={query.error} retry={query.reload} />
  const { entry, versions, events } = query.data
  const head = entry.version
  const live = versions.find((v) => v.id === entry.liveId)
  const item = versions.find((v) => v.id === versionId) || head
  const d = item.data
  const missingCover = !hasCover(d)
  const pendingFiles = [
    ['cover', '封面'],
    ['thumb', '缩略图'],
    ['hd', '高清图'],
  ]
    .filter(([key]) => d.missingMedia?.includes(key))
    .map(([, label]) => label)
  const current = item.id === head.id
  const canEdit = ctx.user.caps.includes('edit')
  const canPublish = ctx.user.caps.includes('publish')
  const change = (name: Action, target = item) => act({ name, version: target })
  function refresh() {
    act(undefined)
    select('')
    edit(false)
    query.reload()
    window.scrollTo(0, 0)
  }
  if (editing) return <Editor entry={entry} ctx={ctx} finish={refresh} close={() => edit(false)} />
  return (
    <div className="am-stack">
      <div className="am-spread">
        <button className="am-link" onClick={() => ctx.go('/admin')}>
          <ArrowLeft size={16} />
          管理列表
        </button>
        <button className="am-link" onClick={refresh}>
          <RotateCw size={14} />
          刷新
        </button>
      </div>
      <div className="am-spread">
        <h1>{d.title || '未命名作品'}</h1>
        <div className="am-row">
          <button className="am-btn" onClick={() => show(true)}>
            <Eye size={16} />
            预览
          </button>
          {current && item.canEdit && canEdit && (
            <>
              <button className="am-btn" onClick={() => edit(true)}>
                <FilePenLine size={15} />
                编辑草稿
              </button>
              <button
                className="am-btn am-solid"
                disabled={missingCover}
                aria-describedby={missingCover ? 'am-submit-blocked' : undefined}
                onClick={() => change('submit')}
              >
                提交审核
              </button>
            </>
          )}
          {current && item.status === 'submitted' && canEdit && item.submittedBy === ctx.user.id && (
            <button className="am-btn" onClick={() => change('withdraw')}>
              撤回审核
            </button>
          )}
          {current && (item.canReturn ?? item.canReview) && ctx.user.caps.includes('review') && (
            <button className="am-btn" onClick={() => change('return')}>
              退回修改
            </button>
          )}
          {current && item.canReview && ctx.user.caps.includes('review') && (
            <button className="am-btn am-solid" onClick={() => change('approve')}>
              <Check size={16} />
              审核通过
            </button>
          )}
          {current && item.canPublish && canPublish && (
            <button className="am-btn am-solid" onClick={() => change('publish')}>
              发布
            </button>
          )}
          {entry.canRevise && canEdit && (
            <button className="am-btn am-solid" onClick={() => change('revise')}>
              {current ? '新建修订' : '从此版修订'}
            </button>
          )}
        </div>
      </div>
      <div className="am-row">
        <Badge name={entry.state} />
        <span>第 {item.number} 版</span>
        <Badge name={item.status} />
        <span className="am-sub">
          {item.editorName || '待认领'} · {formatDate(item.updatedAt)}
        </span>
        {live && entry.state === 'online' && !current && (
          <span className="am-sub">当前线上为第 {live.number} 版</span>
        )}
      </div>
      {missingCover && item.status === 'draft' && (
        <div className="am-note am-blocked" id="am-submit-blocked" role="note">
          <strong>封面待补，暂不能送审</strong>
          <span>请在草稿中选择已获授权的封面，登记使用权限。系统会在送审时生成展示图。</span>
        </div>
      )}
      {item.note && (
        <p className="am-note">
          {item.status === 'returned' ? '退回意见' : '版本说明'}　{item.note}
        </p>
      )}
      {current && item.status === 'submitted' && !item.canReview && (
        <p className="am-note">等待独立审核人复核。参与本版编辑或送审的人员不能自审。</p>
      )}
      <div className="am-layout">
        <section className="am-stack">
          <Preview draft={d} />
          <div className="am-stack am-section">
            <h2>送审资料</h2>
            <p>
              {d.editorialConfirmed ? '站方评价已复核' : '站方评价尚未复核'} ·{' '}
              {d.featured ? '精选顺序 ' + d.featureOrder : '非精选'}
            </p>
            {d.sourceNote && <p className="am-copy">{d.sourceNote}</p>}
            {missingCover && pendingFiles.length > 0 && (
              <p className="am-sub">待补文件 · {pendingFiles.join('、')}</p>
            )}
            <RightsPanel data={d} />
          </div>
          {live && live.id !== item.id && (
            <section className="am-stack am-section">
              <h2>与生效版本对照</h2>
              <Changes
                before={live.data}
                after={d}
                headings={['第 ' + live.number + ' 版', '第 ' + item.number + ' 版']}
              />
            </section>
          )}
        </section>
        <aside className="am-stack">
          <h2>历史版本</h2>
          <div>
            {versions.map((v) => (
              <button
                key={v.id}
                className="am-version"
                aria-pressed={v.id === item.id}
                onClick={() => select(v.id)}
              >
                <span>
                  <strong>
                    第 {v.number} 版 · {stage[v.status]}
                  </strong>
                  <small>
                    {v.editorName || '待认领'} · {formatDate(v.updatedAt)}
                  </small>
                </span>
                {entry.state === 'online' && v.id === entry.liveId && <span>线上</span>}
                <ChevronRight size={14} />
              </button>
            ))}
          </div>
          <h2 className="am-section">发布与操作记录</h2>
          {entry.firstPublishedAt && (
            <p className="am-sub">首次发布 · {formatDate(entry.firstPublishedAt)}</p>
          )}
          {events.length ? (
            <ol className="am-events">
              {events.map((v, i) => (
                <li key={i}>
                  <strong>{eventName(v.action)}</strong>
                  <p className="am-sub">
                    <span title={v.actor}>
                      {v.actor === ctx.user.id
                        ? ctx.user.name
                        : versions.find((version) => version.editorId === v.actor)?.editorName || v.actor}
                    </span>{' '}
                    · {formatDate(v.at)}
                  </p>
                  {v.reason && <p className="am-copy">{v.reason}</p>}
                </li>
              ))}
            </ol>
          ) : (
            <p className="am-sub">尚无操作记录</p>
          )}
          {canPublish && entry.state === 'online' && live && (
            <button className="am-btn" onClick={() => change('offline', live)}>
              下线当前作品
            </button>
          )}
          {canPublish &&
            !['online', 'archived'].includes(entry.state) &&
            !['submitted', 'approved'].includes(head.status) && (
              <button className="am-btn" onClick={() => change('archive', head)}>
                归档作品
              </button>
            )}
        </aside>
      </div>
      {preview && (
        <Dialog title="作品预览" close={() => show(false)} wide>
          <div className="am-dialog-body">
            <Preview draft={d} />
          </div>
        </Dialog>
      )}
      {action && (
        <ActDialog
          entry={entry}
          version={action.version}
          action={action.name}
          close={() => act(undefined)}
          done={() => {
            ctx.notice('已完成' + actions[action.name] + '。')
            refresh()
          }}
        />
      )}
    </div>
  )
}
