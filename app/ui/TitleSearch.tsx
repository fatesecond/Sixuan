import { useEffect, useId, useRef, useState } from 'react'
import { Check, Globe, ImageOff, LoaderCircle, RotateCw, X } from 'lucide-react'
import { searchWorks, type Match, type SearchResult } from './discovery'
import { getPicture } from './pictures'
import './search.css'

function ResultThumb({ item }: { item: Match }) {
  const [blobUrl, setBlobUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const cover = item.images[0]
  const src = cover?.thumb || cover?.url
  useEffect(() => {
    setBlobUrl('')
    setFailed(false)
    if (!src) return
    const controller = new AbortController()
    let objectUrl = ''
    getPicture(src, true, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        objectUrl = URL.createObjectURL(blob)
        setBlobUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [src])
  return (
    <span className="find-thumb">
      {!blobUrl || failed ? (
        <ImageOff size={16} />
      ) : (
        <img src={blobUrl} loading="lazy" alt="" onError={() => setFailed(true)} />
      )}
    </span>
  )
}

export function TitleSearch({
  title,
  category,
  onText,
  onPick,
  onBest,
  initialCategory,
}: {
  title: string
  category: string
  initialCategory: string
  onText: (v: string) => void
  onPick: (item: Match) => void
  onBest: (item: Match) => void
}) {
  const [composing, compose] = useState(false)
  const [edited, setEdited] = useState(false)
  const [attempt, retry] = useState(0)
  const [open, show] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [active, select] = useState(-1)
  const [data, setData] = useState<SearchResult>()
  const field = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const sequence = useRef(0)
  const best = useRef(onBest)
  const previous = useRef(initialCategory)
  const id = useId()
  useEffect(() => {
    best.current = onBest
  }, [onBest])
  useEffect(() => {
    if (previous.current !== category) {
      previous.current = category
      if (title.trim()) {
        retry(0)
        setEdited(true)
        show(true)
      }
    }
  }, [category, title])
  useEffect(() => {
    const keyword = title.trim()
    const seq = ++sequence.current
    setData(undefined)
    select(-1)
    setError('')
    setPending(false)
    if (!edited || composing || !keyword || !category.trim()) return
    const controller = new AbortController()
    const timer = setTimeout(
      () => {
        setPending(true)
        searchWorks(keyword, category.trim(), controller.signal, attempt > 0, field.current?.form)
          .then((payload) => {
            if (seq !== sequence.current || controller.signal.aborted) return
            setData(payload)
            if (payload.results[0]?.confident) best.current(payload.results[0])
          })
          .catch((e) => {
            if (!controller.signal.aborted && seq === sequence.current)
              setError(e instanceof Error ? e.message : '网络检索暂不可用')
          })
          .finally(() => {
            if (seq === sequence.current && !controller.signal.aborted) setPending(false)
          })
      },
      attempt ? 0 : 500,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [title, category, edited, attempt, composing])
  useEffect(() => {
    const away = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) show(false)
    }
    document.addEventListener('pointerdown', away)
    document.addEventListener('focusin', away)
    return () => {
      document.removeEventListener('pointerdown', away)
      document.removeEventListener('focusin', away)
    }
  }, [])
  const matches = data?.results ?? []
  const visible = open && !!title.trim() && !!category.trim() && !composing && (pending || error || !!data)
  const again = () => {
    show(true)
    setEdited(true)
    retry((i) => i + 1)
    field.current?.focus()
  }
  const choose = (item: Match) => {
    setEdited(false)
    show(false)
    retry(0)
    onPick(item)
  }
  return (
    <div className="am-field find-field" ref={root}>
      <label htmlFor={id}>作品名称</label>
      <div className="find-input">
        <input
          ref={field}
          id={id}
          className="am-input"
          name="title"
          type="text"
          required
          maxLength={160}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={!!visible}
          aria-controls={visible ? id + '-options' : undefined}
          aria-activedescendant={visible && active >= 0 ? id + '-' + active : undefined}
          value={title}
          placeholder="输入名称自动检索"
          autoComplete="off"
          onChange={(e) => {
            setEdited(true)
            show(true)
            retry(0)
            onText(e.target.value)
          }}
          onFocus={() => {
            if (edited) show(true)
          }}
          onCompositionStart={() => compose(true)}
          onCompositionEnd={() => compose(false)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape' && open) {
              e.preventDefault()
              e.stopPropagation()
              show(false)
              return
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              if (visible && matches[active]) choose(matches[active])
              else if (visible && matches[0]?.confident) choose(matches[0])
              else if (!pending && !visible) again()
            }
            if (matches.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault()
              const next =
                e.key === 'ArrowDown'
                  ? (active + 1) % matches.length
                  : active <= 0
                    ? matches.length - 1
                    : active - 1
              show(true)
              select(next)
              requestAnimationFrame(() =>
                document.getElementById(id + '-' + next)?.scrollIntoView({ block: 'nearest' }),
              )
            }
          }}
        />
        <button
          className="am-icon"
          aria-label="重新检索作品"
          title="重新检索作品"
          type="button"
          disabled={!category.trim() || !title.trim()}
          onClick={again}
        >
          {pending ? <LoaderCircle className="am-spin" size={16} /> : <Globe size={16} />}
        </button>
      </div>
      {visible && (
        <div className="find-menu">
          <div className="find-status" role="status">
            <span>
              {pending
                ? '正在检索…'
                : error
                  ? error + '，可继续手填'
                  : matches.length
                    ? category +
                      ' · ' +
                      matches.length +
                      ' 个匹配' +
                      (data?.partial ? ' · 部分来源不可用' : '')
                    : '未找到匹配，可修改名称或手填'}
            </span>
            {!pending && (
              <button type="button" className="am-icon" aria-label="重试" onClick={again}>
                <RotateCw size={14} />
              </button>
            )}
            <button type="button" className="am-icon" aria-label="关闭匹配列表" onClick={() => show(false)}>
              <X size={16} />
            </button>
          </div>
          <div role="listbox" id={id + '-options'} aria-label="检索结果" className="find-list">
            {matches.map((item, i) => (
              <button
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                key={item.key}
                id={id + '-' + i}
                onPointerMove={() => select(i)}
                onClick={() => choose(item)}
              >
                <ResultThumb item={item} />
                <span className="find-text">
                  <strong>{item.title}</strong>
                  <span>
                    {[item.year, item.creator, item.originalTitle !== item.title && item.originalTitle]
                      .filter(Boolean)
                      .join(' · ') || item.category}
                  </span>
                </span>
                <span className="find-source">
                  {item.confident && <Check size={14} />}
                  {item.source}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
