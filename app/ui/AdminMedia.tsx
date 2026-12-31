import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Crop as CropIcon, ImagePlus, Images, LoaderCircle, Maximize2, RotateCcw, RotateCw, Search, Upload, X } from 'lucide-react'
import { api } from './api'
import { searchWorks, type Match } from './discovery'
import { decode, type Picture } from './pictures'
import { useGallery } from './useGallery'
import './picker.css'
import {
  base,
  center,
  Dialog,
  ErrorBox,
  Loading,
  Pager,
  Photo,
  post,
  SafeLink,
  useRecord,
  type Asset,
  type Crop,
  type Draft,
  type Rights,
} from './adminCommon'

export type MediaList = { media: Asset[] }
type Slot = 'cover' | 'backdrop'

const defaults: Rights = {
  holder: '',
  credit: '',
  sourceUrl: '',
  evidence: '',
  region: '',
  expiresAt: '',
  display: false,
  copy: false,
  crop: false,
  cache: false,
}
const permissions = {
  display: '公开展示',
  copy: '复制及存储',
  crop: '裁剪与缩放',
  cache: '缓存分发',
} as const
const permissionKeys = Object.keys(permissions) as (keyof typeof permissions)[]

function status(item: Asset) {
  const expiry = item.rights?.expiresAt
  const time = expiry && expiry !== 'permanent' ? Date.parse(expiry + 'T23:59:59Z') - Date.now() : Infinity
  if (time < 0) return '已过期'
  if (!item.ready) return '待核验'
  if (time <= 7 * 86400000) return '7 天内到期'
  if (time <= 30 * 86400000) return '30 天内到期'
  return '已登记'
}

export function RightsSummary({ asset }: { asset: Asset }) {
  const r = asset.rights
  return (
    <div className="am-rights-summary">
      <div className="am-row">
        <strong>{status(asset)}</strong>
        <span>
          {asset.width} × {asset.height}
        </span>
      </div>
      <dl className="am-defs">
        <dt>权利人</dt>
        <dd>{r?.holder || '待填写'}</dd>
        <dt>授权范围</dt>
        <dd>
          {permissionKeys
            .filter((k) => r?.[k])
            .map((k) => permissions[k])
            .join('、') || '无'}
        </dd>
        <dt>地域</dt>
        <dd>{r?.region || '—'}</dd>
        <dt>有效期</dt>
        <dd>{r?.expiresAt === 'permanent' ? '永久' : r?.expiresAt || '待填写'}</dd>
        <dt>署名</dt>
        <dd>{r?.credit || '—'}</dd>
        <dt>授权凭据</dt>
        <dd>{r?.evidence || '未提供'}</dd>
        {r?.sourceUrl && (
          <>
            <dt>来源</dt>
            <dd>
              <SafeLink url={r.sourceUrl} />
            </dd>
          </>
        )}
      </dl>
    </div>
  )
}

function RightsForm({
  item,
  done,
  close,
}: {
  item: Asset
  done: (asset: Asset) => void
  close: () => void
}) {
  const original = { ...defaults, ...item.rights }
  const [r, set] = useState(original)
  const [pending, busy] = useState(false)
  const [error, fail] = useState<unknown>()
  const dirty = JSON.stringify(original) !== JSON.stringify(r)
  function cancel() {
    if (!dirty || window.confirm('放弃本次授权修改？')) close()
  }
  async function save(ev: FormEvent) {
    ev.preventDefault()
    if (pending) return
    busy(true)
    fail(null)
    try {
      const { media } = await post<{ media: Asset }>(
        base + '/media/' + encodeURIComponent(item.id) + '/rights',
        { revision: item.revision, rights: r },
      )
      done(media)
    } catch (e) {
      fail(e)
    } finally {
      busy(false)
    }
  }
  return (
    <Dialog title="登记图片授权" close={cancel} locked={pending} wide>
      <form onSubmit={save} data-unsaved={dirty}>
        <div className="am-dialog-body am-permissions">
          <div>
            <div className="am-photo am-original">
              <Photo url={item.url} alt={item.name} />
            </div>
            <p className="am-sub">
              {item.name} · {item.width} × {item.height}
            </p>
          </div>
          <fieldset className="am-stack" disabled={pending}>
            <div className="am-pair">
              <label>
                权利人
                <input
                  required
                  maxLength={180}
                  value={r.holder}
                  onChange={(e) => set({ ...r, holder: e.target.value })}
                />
              </label>
              <label>
                图片署名
                <input
                  required
                  maxLength={240}
                  value={r.credit}
                  onChange={(e) => set({ ...r, credit: e.target.value })}
                />
              </label>
            </div>
            <label>
              图片来源链接
              <input
                type="url"
                pattern="https://.+"
                placeholder="https://"
                value={r.sourceUrl}
                onChange={(e) => set({ ...r, sourceUrl: e.target.value })}
              />
            </label>
            <label>
              授权凭据 <small>内部文件编号或凭据引用，仅后台可见</small>
              <textarea
                required
                rows={2}
                maxLength={1000}
                value={r.evidence}
                onChange={(e) => set({ ...r, evidence: e.target.value })}
              />
            </label>
            <div className="am-pair">
              <label>
                授权地域
                <input
                  required
                  maxLength={120}
                  value={r.region}
                  onChange={(e) => set({ ...r, region: e.target.value })}
                />
              </label>
              <label>
                有效期至
                <input
                  type="date"
                  required
                  disabled={r.expiresAt === 'permanent'}
                  value={r.expiresAt === 'permanent' ? '' : r.expiresAt}
                  onChange={(e) => set({ ...r, expiresAt: e.target.value })}
                />
              </label>
            </div>
            <label className="am-check">
              <input
                type="checkbox"
                checked={r.expiresAt === 'permanent'}
                onChange={(e) => set({ ...r, expiresAt: e.target.checked ? 'permanent' : '' })}
              />
              凭据明确授予永久使用权
            </label>
            <fieldset className="am-stack am-border">
              <legend>逐项核对授权</legend>
              <div className="am-pair">
                {permissionKeys.map((k) => (
                  <label key={k} className="am-check">
                    <input
                      type="checkbox"
                      checked={!!r[k]}
                      onChange={(e) => set({ ...r, [k]: e.target.checked })}
                    />
                    {permissions[k]}
                  </label>
                ))}
              </div>
            </fieldset>
            <p className="am-sub">已送审的素材会保留原授权记录。若生成新副本，请在草稿中重新选用。</p>
            <ErrorBox error={error} />
          </fieldset>
        </div>
        <footer className="am-dialog-actions">
          <button type="button" className="am-btn" disabled={pending} onClick={cancel}>
            取消
          </button>
          <button className="am-btn am-solid" disabled={pending}>
            {pending ? '保存中…' : '保存授权'}
          </button>
        </footer>
      </form>
    </Dialog>
  )
}

function Adjust({
  src,
  ratio,
  start,
  done,
  close,
}: {
  src: string
  ratio: number
  start: Crop
  done: (c: Crop) => void
  close: () => void
}) {
  const [crop, set] = useState(start)
  const drag = useRef<{ left: number; top: number; start: Crop } | null>(null)
  return (
    <Dialog title="调整封面" close={close}>
      <div className="am-dialog-body am-stack">
        <div
          className="am-photo am-crop"
          style={{ aspectRatio: ratio }}
          onPointerDown={(event) => {
            drag.current = { left: event.clientX, top: event.clientY, start: crop }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const p = drag.current
            const img = event.currentTarget.querySelector('img')
            if (!p || !img?.naturalWidth) return
            const { width, height } = event.currentTarget.getBoundingClientRect()
            const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight) * p.start.zoom
            const dx = img.naturalWidth * scale - width,
              dy = img.naturalHeight * scale - height
            const clamp = (n: number) => Math.max(0, Math.min(1, n))
            set({
              ...p.start,
              x: dx > 1 ? clamp(p.start.x - (event.clientX - p.left) / dx) : p.start.x,
              y: dy > 1 ? clamp(p.start.y - (event.clientY - p.top) / dy) : p.start.y,
            })
          }}
          onLostPointerCapture={() => (drag.current = null)}
          onPointerUp={() => (drag.current = null)}
        >
          <Photo url={src} crop={crop} alt="拖动调整画面或使用下方滑块" />
        </div>
        {(['zoom', 'x', 'y'] as const).map((k, i) => (
          <label key={k} className="am-range">
            {['缩放', '水平', '垂直'][i]}
            <input
              type="range"
              min={i === 0 ? 1 : 0}
              max={i === 0 ? 3 : 1}
              step=".01"
              value={crop[k]}
              onChange={(e) => set({ ...crop, [k]: Number(e.target.value) })}
            />
            <span>{Math.round(crop[k] * 100)}%</span>
          </label>
        ))}
      </div>
      <footer className="am-dialog-actions">
        <button type="button" className="am-btn" onClick={() => set(center)}>
          <RotateCcw size={14} />
          居中重置
        </button>
        <button type="button" className="am-btn am-solid" onClick={() => done(crop)}>
          应用裁剪
        </button>
      </footer>
    </Dialog>
  )
}

function Assets({ items, pick, canEdit }: { items: Asset[]; pick: (a: Asset) => void; canEdit: boolean }) {
  const [q, query] = useState('')
  const [filter, select] = useState('')
  const [page, to] = useState(1)
  const filtered = items.filter(
    (a) =>
      (!filter || status(a) === filter) &&
      [a.name, a.id, a.rights?.holder, a.rights?.credit]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  )
  const limit = 18
  return (
    <>
      <div className="am-tools">
        <div className="am-search">
          <Search size={16} />
          <input
            type="search"
            aria-label="搜索媒体"
            placeholder="文件名、权利人或署名"
            value={q}
            onChange={(e) => {
              query(e.target.value)
              to(1)
            }}
          />
        </div>
        <select
          aria-label="筛选授权状态"
          value={filter}
          onChange={(e) => {
            select(e.target.value)
            to(1)
          }}
        >
          <option value="">全部授权状态</option>
          {['待核验', '已登记', '30 天内到期', '7 天内到期', '已过期'].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <span className="am-sub">共 {filtered.length} 张</span>
      </div>
      {!filtered.length && <p className="am-empty">没有符合条件的图片</p>}
      <div className="am-grid">
        {filtered.slice((page - 1) * limit, page * limit).map((a) => (
          <button key={a.id} type="button" className="am-asset" onClick={() => pick(a)}>
            <div className="am-photo">
              <Photo url={a.thumb || a.url} alt={a.name} />
            </div>
            <strong>{a.name || a.id}</strong>
            <span>
              {status(a)} · {a.width} × {a.height}
            </span>
            {canEdit && <small>{a.rights?.holder || '未登记权利人'}</small>}
          </button>
        ))}
      </div>
      <Pager total={filtered.length} limit={limit} page={page} onChange={to} />
    </>
  )
}

export function MediaDesk({ canEdit }: { canEdit: boolean }) {
  const query = useRecord<MediaList>(base + '/media')
  const [item, pick] = useState<Asset>()
  const [edit, show] = useState(false)
  const [notice, note] = useState('')
  if (!query.data) return <Loading error={query.error} retry={query.reload} />
  return (
    <>
      {notice && (
        <p className="am-status" role="status">
          {notice}
        </p>
      )}
      <Assets
        items={query.data.media}
        pick={(a) => {
          pick(a)
          show(false)
        }}
        canEdit={canEdit}
      />
      {item &&
        (!edit ? (
          <Dialog title="图片授权" close={() => pick(undefined)}>
            <div className="am-dialog-body am-stack">
              <div className="am-photo am-original">
                <Photo url={item.url} alt={item.name} />
              </div>
              <strong>{item.name}</strong>
              <RightsSummary asset={item} />
            </div>
            {canEdit && item.canEdit !== false && (
              <footer className="am-dialog-actions">
                <button className="am-btn am-solid" onClick={() => show(true)}>
                  编辑授权
                </button>
              </footer>
            )}
          </Dialog>
        ) : (
          <RightsForm
            item={item}
            close={() => show(false)}
            done={(a) => {
              note(a.id === item.id ? '授权信息已更新。' : '已另存为新素材，请在草稿中重新选用。')
              pick(undefined)
              query.reload()
            }}
          />
        ))}
    </>
  )
}

async function toUploadFile(picture: Picture): Promise<File> {
  const allowed = ['image/jpeg', 'image/png', 'image/webp']
  let blob = picture.blob
  if (!allowed.includes(blob.type)) {
    const bitmap = await decode(blob)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw Error('浏览器无法转换图片格式')
      ctx.drawImage(bitmap, 0, 0)
      blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (out) => (out ? resolve(out) : reject(Error('转换图片格式失败'))),
          'image/webp',
          0.92,
        ),
      )
    } finally {
      bitmap.close()
    }
  }
  const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
  const baseName = decodeURIComponent(new URL(picture.url).pathname.split('/').pop() || 'remote-cover')
    .replace(/\.[^.]+$/, '')
    .slice(0, 80)
  return new File([blob], `${baseName || 'remote-cover'}.${ext}`, { type: blob.type })
}

function RemoteCoverPanel({
  match,
  title,
  category,
  busy,
  onPick,
}: {
  match?: Match
  title: string
  category: string
  busy: boolean
  onPick: (picture: Picture) => void
}) {
  const [alternate, setAlternate] = useState<Match>()
  const [expanded, setExpanded] = useState(false)
  const [requested, setRequested] = useState(false)
  const [word, setWord] = useState(title)
  const [options, setOptions] = useState<Match[]>([])
  const [message, setMessage] = useState('')
  const [inspecting, setInspecting] = useState<{ picture: Picture; url: string }>()
  const active = useRef<AbortController | null>(null)
  const item = alternate || match
  const { pictures, running, loading, note, retry } = useGallery(item, expanded || requested)
  const best = pictures[0]

  useEffect(() => {
    setAlternate(undefined)
    setRequested(false)
  }, [match, category])

  useEffect(() => {
    setWord(title)
  }, [title])

  useEffect(() => () => active.current?.abort(), [])

  useEffect(() => {
    return () => {
      if (inspecting?.url) URL.revokeObjectURL(inspecting.url)
    }
  }, [inspecting])

  async function runSearch() {
    if (!word.trim() || !category.trim()) return
    active.current?.abort()
    const job = (active.current = new AbortController())
    setMessage('检索中…')
    setOptions([])
    try {
      const { results } = await searchWorks(word.trim(), category.trim(), job.signal, true)
      if (!job.signal.aborted) {
        const rows = results.filter(
          (r) => r.images.length || r.keys.some((k) => /^(?:openlibrary|tvmaze|musicbrainz):/.test(k)),
        )
        setOptions(rows)
        setMessage(rows.length ? '请选择图库对应的作品' : '未找到可用封面')
      }
    } catch {
      if (!job.signal.aborted) setMessage('检索失败，可继续手动上传')
    }
  }

  function openPreview(picture: Picture) {
    setInspecting((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url)
      return { picture, url: URL.createObjectURL(picture.blob) }
    })
  }

  return (
    <div className="picker" data-album={category === '音乐'}>
      <div className="picker-head">
        <strong>联网抓图 / 候选封面</strong>
        {(running || loading) && (
          <span className="pic-loading">
            <LoaderCircle size={13} className="am-spin" /> 正在抓取预览
          </span>
        )}
        <button
          type="button"
          className="am-link"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((v) => !v)
            if (!expanded) setRequested(true)
          }}
        >
          <Images size={15} />
          {expanded ? '收起图库' : '候选图库'}
          {pictures.length > 0 ? ' · ' + pictures.length : ''}
        </button>
      </div>
      {item && !expanded && best && (
        <div className="best-alt">
          <img src={best.preview} alt="推荐封面" />
          <span>
            推荐封面 · {best.source} ({best.width} × {best.height})
          </span>
          <button type="button" className="am-link" onClick={() => openPreview(best)}>
            <Maximize2 size={13} />
            预览
          </button>
          <button type="button" className="am-link" disabled={busy} onClick={() => onPick(best)}>
            使用此图
          </button>
        </div>
      )}
      {expanded && (
        <div className="gallery">
          <div className="gallery-search">
            <input
              className="am-input"
              aria-label="封面关键词"
              value={word}
              placeholder="输入作品名称搜索联网封面"
              maxLength={160}
              onChange={(e) => {
                active.current?.abort()
                setMessage('')
                setOptions([])
                setWord(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void runSearch()
                }
              }}
            />
            <button
              type="button"
              className="am-btn"
              onClick={() => void runSearch()}
              disabled={!category.trim() || !word.trim()}
            >
              <Search size={15} />
              搜索封面
            </button>
          </div>
          {message && <p role="status">{message}</p>}
          {options.length > 0 && (
            <div className="alt-works">
              {options.map((v) => (
                <button
                  type="button"
                  key={v.key}
                  onClick={() => {
                    setOptions([])
                    setMessage('')
                    setRequested(true)
                    setAlternate(v)
                  }}
                >
                  {[v.title, v.year, v.creator, v.source].filter(Boolean).join(' · ')}
                </button>
              ))}
            </div>
          )}
          {item && (
            <div className="gallery-sub">
              <span>
                {item.title}
                {item.year ? ' · ' + item.year : ''}
              </span>
              <button type="button" className="am-link" onClick={retry}>
                <RotateCw size={13} />
                刷新图库
              </button>
            </div>
          )}
          {pictures.length > 0 && (
            <div className="pic-grid">
              {pictures.map((im, i) => (
                <div key={im.url} className="pic-option">
                  <button
                    type="button"
                    className="pic-pick"
                    disabled={busy}
                    aria-label={'使用封面 ' + (i + 1)}
                    title={im.source + ' · ' + im.width + ' × ' + im.height + '（点击导入封面）'}
                    onClick={() => onPick(im)}
                  >
                    <img src={im.preview} alt={im.source + '封面'} loading="lazy" />
                  </button>
                  <button
                    type="button"
                    className="pic-expand"
                    aria-label={'预览封面 ' + (i + 1)}
                    onClick={() => openPreview(im)}
                  >
                    <Maximize2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {item && !pictures.length && !running && !loading && !note && <p>暂无符合条件的封面</p>}
        </div>
      )}
      {item && note && !running && !loading && (!pictures.length || expanded) && (
        <p role="status">{note}，可手动上传或重新搜索。</p>
      )}
      {inspecting && (
        <Dialog title="联网封面预览" close={() => setInspecting(undefined)} wide>
          <div className="am-dialog-body am-stack">
            <div className="am-photo am-original">
              <img src={inspecting.url} alt={inspecting.picture.source + '封面预览'} />
            </div>
            <p className="am-sub">
              来源：{inspecting.picture.source} · {inspecting.picture.width} × {inspecting.picture.height} ·{' '}
              {inspecting.picture.license}
            </p>
          </div>
          <footer className="am-dialog-actions">
            <button type="button" className="am-btn" onClick={() => setInspecting(undefined)}>
              关闭
            </button>
            <button
              type="button"
              className="am-btn am-solid"
              disabled={busy}
              onClick={() => {
                const picked = inspecting.picture
                setInspecting(undefined)
                onPick(picked)
              }}
            >
              导入为封面
            </button>
          </footer>
        </Dialog>
      )}
    </div>
  )
}

export function MediaInputs({
  draft,
  match,
  change,
  block,
}: {
  draft: Draft
  match?: Match
  change: (change: Partial<Draft>) => void
  block: (b: boolean) => void
}) {
  const query = useRecord<MediaList>(base + '/media')
  const [additional, add] = useState<Asset[]>([])
  const [busy, setBusy] = useState<Slot>()
  const [error, fail] = useState<unknown>()
  const [editing, setEditing] = useState<{ slot: Slot; item: Asset }>()
  const [gallery, choose] = useState<Slot>()
  const [crop, adjust] = useState(false)
  const files = useRef<Partial<Record<Slot, HTMLInputElement | null>>>({})
  const assets = [...new Map([...(query.data?.media || []), ...additional].map((a) => [a.id, a])).values()]
  function apply(slot: Slot, item?: Asset, keepCrop = false) {
    if (slot === 'cover')
      change({
        coverId: item?.id || '',
        cover: item?.url || '',
        credit: item?.rights?.credit || '',
        coverArt: item && (keepCrop || item.id === draft.coverId) ? draft.coverArt : center,
      })
    else
      change({
        backdropId: item?.id || '',
        backdrop: item?.url || '',
        backdropCredit: item?.rights?.credit || '',
      })
  }
  async function upload(file: File, slot: Slot) {
    if (busy) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
      return fail(new Error('请选择 JPEG、PNG 或 WebP 图片。'))
    if (file.size > 8 * 1024 * 1024) return fail(new Error('图片不能超过 8 MB。'))
    fail(null)
    setBusy(slot)
    block(true)
    try {
      const { media } = await api<{ media: Asset }>(base + '/media', {
        method: 'POST',
        body: file,
        headers: {
          'Content-Type': file.type,
          'X-Filename': encodeURIComponent(file.name),
          'X-Use': slot,
        },
      })
      add((old) => [...old, media])
      apply(slot, media)
    } catch (e) {
      fail(e)
    } finally {
      block(false)
      setBusy(undefined)
    }
  }
  async function importRemote(picture: Picture) {
    if (busy) return
    fail(null)
    try {
      const file = await toUploadFile(picture)
      await upload(file, 'cover')
    } catch (e) {
      fail(e)
    }
  }
  return (
    <div className="am-stack">
      {(['cover', 'backdrop'] as const).map((slot) => {
        const cover = slot === 'cover'
        const mediaId = cover ? draft.coverId : draft.backdropId
        const asset = assets.find((a) => a.id === mediaId)
        const url = asset?.url || draft[slot]
        const label = cover ? '封面' : '横幅'
        return (
          <div className="am-media" key={slot}>
            <div
              className={
                'am-photo ' + (cover ? (draft.category === '音乐' ? 'am-square' : 'am-poster') : 'am-wide')
              }
            >
              <Photo url={url} crop={cover ? draft.coverArt : undefined} alt={label} />
            </div>
            <div className="am-stack">
              <div className="am-row">
                <strong>
                  {label}
                  {!cover && '（选填）'}
                </strong>
                {asset && (
                  <span className="am-sub">
                    {asset.ready && <Check size={14} />} {status(asset)}
                  </span>
                )}
              </div>
              <div className="am-row">
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  hidden
                  aria-label={'选择' + label + '文件'}
                  ref={(node) => {
                    files.current[slot] = node
                  }}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.target.value = ''
                    if (file) void upload(file, slot)
                  }}
                />
                <button
                  className="am-btn"
                  type="button"
                  disabled={!!busy}
                  onClick={() => files.current[slot]?.click()}
                >
                  <Upload size={14} />
                  {busy === slot ? '上传中…' : (url ? '替换' : '上传') + label}
                </button>
                <button
                  type="button"
                  className="am-btn"
                  disabled={!assets.length || !!busy}
                  onClick={() => choose(slot)}
                >
                  <ImagePlus size={15} />
                  媒体库
                </button>
                {mediaId && (
                  <button
                    type="button"
                    className="am-icon"
                    aria-label={'移除' + label}
                    onClick={() => apply(slot)}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
              {asset && (
                <div className="am-row">
                  {asset.canEdit !== false && (
                    <button
                      className="am-link"
                      type="button"
                      onClick={() => setEditing({ slot, item: asset })}
                    >
                      登记{label}授权
                    </button>
                  )}
                  {cover && (
                    <button type="button" className="am-link" onClick={() => adjust(true)}>
                      <CropIcon size={15} />
                      调整裁剪
                    </button>
                  )}
                </div>
              )}
              {asset?.rights?.credit && <p className="am-sub">署名 · {asset.rights.credit}</p>}
            </div>
          </div>
        )
      })}
      <RemoteCoverPanel
        match={match}
        title={draft.title}
        category={draft.category}
        busy={!!busy}
        onPick={(picture) => void importRemote(picture)}
      />
      <p className="am-sub">上传 JPEG、PNG 或 WebP，单张不超过 8 MB。送审前需登记每张图片的授权。</p>
      <ErrorBox error={query.error} retry={query.reload} />
      <ErrorBox error={error} />
      {editing && (
        <RightsForm
          item={editing.item}
          close={() => setEditing(undefined)}
          done={(a) => {
            add((old) => [...old, a])
            apply(editing.slot, a, true)
            setEditing(undefined)
          }}
        />
      )}
      {gallery && (
        <Dialog
          title={'选择' + (gallery === 'cover' ? '封面' : '横幅')}
          wide
          close={() => choose(undefined)}
        >
          <div className="am-dialog-body">
            <Assets
              items={assets}
              canEdit
              pick={(a) => {
                apply(gallery, a)
                choose(undefined)
              }}
            />
          </div>
        </Dialog>
      )}
      {crop && (
        <Adjust
          src={draft.cover}
          ratio={draft.category === '音乐' ? 1 : 0.704}
          start={draft.coverArt || center}
          close={() => adjust(false)}
          done={(c) => {
            change({ coverArt: c })
            adjust(false)
          }}
        />
      )}
    </div>
  )
}
