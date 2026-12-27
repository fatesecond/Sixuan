import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import {
  Check,
  Crop as CropIcon,
  ImageIcon,
  Images,
  LoaderCircle,
  Maximize2,
  RotateCw,
  Search,
  Upload,
} from 'lucide-react'
import type { Crop, Work } from './catalog'
import { searchWorks, type Match } from './discovery'
import { center, decode, frameRatio, getPicture, type Picture } from './pictures'
import { storeFile, storePicture, type SavedPicture, type Selection } from './pictureStorage'
import { useGallery } from './useGallery'
import { CropDialog } from './CropDialog'
import './picker.css'

export type CoverHandle = { save: () => Promise<SavedPicture> }
type Preview = { blob: Blob; selection: Selection; adjusting: boolean }

function GalleryQuery({
  initial,
  category,
  select,
}: {
  initial: string
  category: string
  select: (v: Match) => void
}) {
  const [word, setWord] = useState(initial)
  const [options, setOptions] = useState<Match[]>([])
  const [message, setMessage] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  async function run() {
    if (!word.trim() || !category.trim()) return
    active.current?.abort()
    const job = (active.current = new AbortController())
    setMessage('检索中…')
    setOptions([])
    try {
      const { results } = await searchWorks(word.trim(), category, job.signal, true)
      if (!job.signal.aborted) {
        const rows = results.filter(
          (r) => r.images.length || r.keys.some((k) => /^(?:openlibrary|tvmaze|musicbrainz):/.test(k)),
        )
        setOptions(rows)
        setMessage(rows.length ? '请选择图库对应的作品' : '未找到可用封面')
      }
    } catch {
      if (!job.signal.aborted) setMessage('检索失败，可继续使用原图或本地图片')
    }
  }
  return (
    <>
      <div className="gallery-search">
        <input
          className="am-input"
          aria-label="封面关键词"
          value={word}
          placeholder="输入其他名称查找封面"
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
              void run()
            }
          }}
        />
        <button type="button" className="am-btn" onClick={run} disabled={!category.trim() || !word.trim()}>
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
                select(v)
              }}
            >
              {[v.title, v.year, v.creator, v.source].filter(Boolean).join(' · ')}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function chosen(image: Picture, origin: 'auto' | 'selected'): Selection {
  return {
    url: image.url,
    blob: image.blob,
    art: image,
    copy: image.policy === 'cache',
    crop: center,
    origin,
  }
}
function retained(work?: Work): Selection {
  const old = work?.coverArt
  return {
    url: work?.cover || '',
    origin: 'original',
    copy: !!old && old.storage !== 'linked',
    crop: old ? { x: old.x, y: old.y, zoom: old.zoom } : center,
  }
}

function usePreview(blob: Blob | undefined) {
  const [src, update] = useState('')
  useEffect(() => {
    if (!blob) {
      update('')
      return
    }
    const url = URL.createObjectURL(blob)
    update(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return src
}
export function CoverPicker({
  work,
  match,
  title,
  category,
  handle,
  lock,
}: {
  work?: Work
  match?: Match
  title: string
  category: string
  handle: Ref<CoverHandle>
  lock: (status: string) => void
}) {
  const [alternate, changeItem] = useState<Match>()
  const [expanded, toggle] = useState(false)
  const [requested, requestMore] = useState(false)
  const [selection, set] = useState<Selection>(() => retained(work))
  const [alert, report] = useState('')
  const [view, preview] = useState<Preview>()
  const [bad, setBad] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const item = alternate || match
  const { pictures, running, loading, note, retry } = useGallery(item, expanded || requested)
  const best = pictures[0]
  const photo = usePreview(selection.blob)
  const hasOriginal = !!work?.cover
  const preserved = hasOriginal && selection.origin === 'original'
  const linked = !selection.url.startsWith('/') && !!selection.url
  const cached = selection.art?.policy === 'cache'
  const label = selection.art || (preserved ? work?.coverArt : undefined)
  const src = photo || (!linked || preserved ? selection.url : '')
  const { crop } = selection
  useEffect(() => {
    if (selection.origin !== 'manual' || selection.blob || !selection.url.trim()) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const blob = await getPicture(selection.url.trim(), false, controller.signal)
        const bitmap = await decode(blob)
        bitmap.close()
        if (!controller.signal.aborted) set({ ...selection, blob })
      } catch {
        if (!controller.signal.aborted) report('无法预览，请检查 HTTPS 链接和跨域许可，或改为本地上传。')
      }
    }, 500)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [selection])

  useImperativeHandle(handle, () => ({ save: () => storePicture(selection, category, work) }), [
    selection,
    category,
    work,
  ])
  useEffect(() => {
    changeItem(undefined)
    requestMore(false)
    set((s) => (s.origin === 'auto' ? retained(work) : s))
    report('')
  }, [match, category, work])
  useEffect(() => {
    if (!match || alternate || item !== match || !best || hasOriginal) return
    set((s) =>
      s.origin === 'original' || (s.origin === 'auto' && s.url !== best.url) ? chosen(best, 'auto') : s,
    )
  }, [match, item, alternate, best, hasOriginal])

  function pick(s: Selection) {
    report('')
    setBad('')
    set(s)
  }
  function showMore() {
    toggle(!expanded)
    if (!expanded) requestMore(true)
  }
  async function local(file: File) {
    report('')
    lock('cover')
    try {
      const decoded = await decode(file)
      decoded.close()
      const url = await storeFile(file)
      pick({ url, blob: file, origin: 'manual', crop: center, copy: true })
    } catch (e) {
      report(e instanceof Error ? e.message : '上传失败，请重试')
    } finally {
      lock('')
    }
  }
  async function inspect(s: Selection, adjusting: boolean) {
    report('')
    try {
      const blob =
        s.blob ??
        (await getPicture(
          s.url.trim(),
          !!s.art || !!(preserved && work?.coverArt?.sourceUrl),
          new AbortController().signal,
        ))
      preview({ blob, selection: { ...s, blob }, adjusting })
    } catch {
      report('无法读取图片。请检查链接和跨域许可，或改用本地上传。')
    }
  }
  function changeCrop(value: Crop) {
    if (!view) return
    const s = view.selection
    pick({ ...s, crop: value, origin: s.origin === 'auto' ? 'selected' : s.origin })
    preview(undefined)
  }
  const position = crop.x * 100 + '% ' + crop.y * 100 + '%'
  return (
    <section className="picker" data-album={category === '音乐'} aria-label="封面设置">
      <div className="picker-head">
        <strong>封面</strong>
        {(running || loading) && (
          <span className="pic-loading">
            <LoaderCircle size={13} className="am-spin" /> 正在检查图片
          </span>
        )}
        {hasOriginal && (
          <button type="button" className="am-link" onClick={() => pick(retained(work))}>
            {preserved && <Check size={14} />}保留原封面
          </button>
        )}
        <button type="button" aria-expanded={expanded} onClick={showMore} className="am-link">
          <Images size={15} />
          {expanded ? '收起图库' : '候选图库'}
          {pictures.length > 0 ? ' · ' + pictures.length : ''}
        </button>
      </div>
      <div className="picker-content">
        <button
          type="button"
          className="picked"
          aria-label="封面大图"
          style={{ aspectRatio: String(frameRatio(category)) }}
          disabled={!selection.url}
          onClick={() => inspect(selection, false)}
        >
          {src && bad !== src ? (
            <img
              alt="封面预览"
              src={src}
              referrerPolicy="no-referrer"
              style={{
                objectPosition: position,
                transformOrigin: position,
                transform: 'scale(' + crop.zoom + ')',
              }}
              onError={() => setBad(src)}
            />
          ) : (
            <ImageIcon size={22} />
          )}
        </button>
        <div className="pic-fields">
          <div className="pic-row">
            <input
              type="text"
              name="cover"
              aria-label="封面"
              required
              className="am-input"
              inputMode="url"
              value={selection.url}
              placeholder="粘贴 HTTPS 图片网址或上传"
              maxLength={2048}
              onChange={(e) => pick({ url: e.target.value, origin: 'manual', crop: center, copy: false })}
            />
            <input
              ref={input}
              hidden
              type="file"
              accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
              aria-label="选择封面文件"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void local(file)
              }}
            />
            <button
              type="button"
              className="am-btn"
              aria-label="上传封面"
              onClick={() => input.current?.click()}
            >
              <Upload size={14} />
              上传
            </button>
          </div>
          <div className="pic-tools">
            <button
              className="am-link"
              type="button"
              disabled={!selection.url}
              onClick={() => inspect(selection, false)}
            >
              <Maximize2 size={14} />
              大图
            </button>
            <button
              className="am-link"
              type="button"
              disabled={!selection.url}
              onClick={() => inspect(selection, true)}
            >
              <CropIcon size={14} />
              裁剪
            </button>
            {label?.sourceUrl ? (
              <a href={label.sourceUrl} title={label.license} target="_blank" rel="noreferrer">
                {label.source}
              </a>
            ) : (
              <span>
                {preserved ? '当前封面' : selection.origin === 'manual' && selection.url ? '手动指定' : ''}
              </span>
            )}
          </div>
        </div>
      </div>
      {linked && !cached && (
        <label className="copy-rights">
          <input
            type="checkbox"
            checked={selection.copy}
            onChange={(e) =>
              set({
                ...selection,
                copy: e.target.checked,
                origin: selection.origin === 'auto' ? 'selected' : selection.origin,
              })
            }
          />
          <span>
            我有权保存此图，存入作品库
            <span className="copy-tip">{selection.copy ? ' · 可离线查看' : ' · 未勾选时引用原网址'}</span>
          </span>
        </label>
      )}
      {cached && <p>此图允许缓存，保存作品时将生成本地副本。</p>}
      {item && !expanded && best && best.url !== selection.url && (
        <div className="best-alt">
          <img src={best.preview} alt="推荐封面" />
          <span>推荐封面 · {best.source}</span>
          <button type="button" className="am-link" onClick={() => pick(chosen(best, 'selected'))}>
            使用此图
          </button>
        </div>
      )}
      {expanded && (
        <div className="gallery">
          <GalleryQuery
            initial={title}
            category={category}
            select={(v) => {
              requestMore(true)
              changeItem(v)
            }}
          />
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
                    aria-label={'选择封面 ' + (i + 1)}
                    aria-pressed={im.url === selection.url}
                    title={im.source + ' · ' + im.width + ' × ' + im.height}
                    onClick={() => pick(chosen(im, 'selected'))}
                  >
                    <img src={im.preview} alt={im.source + '封面'} loading="lazy" />
                    {im.url === selection.url && <Check size={15} />}
                  </button>
                  <button
                    type="button"
                    className="pic-expand"
                    aria-label={'预览封面 ' + (i + 1)}
                    onClick={() => inspect(chosen(im, 'selected'), false)}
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
      {alert && (
        <p role="alert" className="am-error">
          {alert}
        </p>
      )}
      {view && (
        <CropDialog
          blob={view.blob}
          value={view.selection.crop}
          category={category}
          close={() => preview(undefined)}
          editing={view.adjusting}
          apply={changeCrop}
        />
      )}
    </section>
  )
}
