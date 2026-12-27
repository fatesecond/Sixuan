import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Bookmark, ChevronLeft, ChevronRight, ImageOff, Pause, Play, X } from 'lucide-react'
import { gradeOf, grades, type Work } from './catalog'
import { mediaUrl, publicLink, workPath } from './navigation'

export function Brand() {
  return (
    <span className="brand">
      <svg aria-hidden="true" width="38" height="34" viewBox="0 0 40 34" fill="currentColor">
        <path d="M0 32 10 2h7L7 32zm10.8 0 10-30h7l-10 30zm10.8 0 10-30h7l-10 30z" />
      </svg>
      私选
    </span>
  )
}

export function Modal({
  children,
  label,
  close,
  kind = '',
}: {
  children: ReactNode
  label: string
  close: () => void
  kind?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={'modal ' + kind}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="dialog-inner">
        <button type="button" className="icon close-dialog" onClick={close} aria-label="关闭">
          <X size={20} />
        </button>
        {children}
      </div>
    </dialog>
  )
}

export function Cover({
  work,
  priority = false,
  full = false,
}: {
  work: Work
  priority?: boolean
  full?: boolean
}) {
  const [failed, setFailed] = useState<string[]>([])
  const art = work.coverArt
  const files = full ? [work.cover, art?.thumb] : [art?.thumb, work.cover]
  const src = files.map(mediaUrl).find((f) => f && !failed.includes(f))
  if (!src)
    return (
      <span className="no-image">
        <ImageOff size={24} />
        {work.title}
      </span>
    )
  return (
    <img
      className="cover"
      src={src}
      referrerPolicy="no-referrer"
      alt={work.title + '封面'}
      loading={priority ? 'eager' : 'lazy'}
      onError={() => setFailed((old) => [...old, src])}
    />
  )
}

export type Actions = {
  open: (w: Work) => void
  saved: string[]
  save: (w: Work) => void
  blocked?: boolean
}

function SaveButton({
  work,
  saved,
  save,
  blocked,
  full = false,
}: { work: Work; full?: boolean } & Omit<Actions, 'open'>) {
  const checked = saved.includes(work.id)
  const action = checked ? '取消收藏' : '收藏'
  return (
    <button
      aria-label={action}
      aria-pressed={checked}
      disabled={blocked}
      title={action}
      onClick={() => save(work)}
      className={full ? 'primary save-full' : 'icon bookmark'}
    >
      <Bookmark size={full ? 17 : 20} fill={checked ? 'currentColor' : 'none'} strokeWidth={1.8} />
      {full && (checked ? '已收藏' : '收藏')}
    </button>
  )
}

function two(value: number) {
  return String(value).padStart(2, '0')
}

export function Spotlight({ items, actions }: { items: Work[]; actions: Actions }) {
  const [index, setIndex] = useState(0)
  const [failed, setFailed] = useState('')
  const [playing, setPlaying] = useState(
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  const [hover, setHover] = useState(false)
  const start = useRef<number | null>(null)
  useEffect(() => {
    if (!playing || hover || items.length < 2) return
    const timer = window.setInterval(() => {
      if (!document.hidden && !document.querySelector('dialog[open]'))
        setIndex((i) => (i + 1) % items.length)
    }, 9000)
    return () => clearInterval(timer)
  }, [playing, hover, items.length])
  if (!items.length) return null
  const current = index % items.length
  const move = (by: number) => {
    setPlaying(false)
    setIndex((i) => (i + by + items.length) % items.length)
  }
  const item = items[current]
  const banner = mediaUrl(item.backdrop)
  const showBanner = !!banner && failed !== banner
  return (
    <section
      aria-label="本期精选"
      aria-roledescription="轮播"
      className={showBanner ? 'spotlight' : 'spotlight no-banner'}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) setPlaying(false)
      }}
      onTouchStart={(e) => {
        start.current = e.touches[0].clientX
      }}
      onTouchEnd={(e) => {
        if (start.current === null) return
        const offset = e.changedTouches[0].clientX - start.current
        if (Math.abs(offset) > 64) move(offset < 0 ? 1 : -1)
        start.current = null
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') move(-1)
        if (e.key === 'ArrowRight') move(1)
      }}
    >
      <div key={item.id} className="hero-frame" aria-hidden="true">
        {showBanner ? (
          <img
            fetchPriority="high"
            className="hero-photo"
            src={banner}
            alt=""
            onError={() => setFailed(banner)}
          />
        ) : (
          <Cover work={item} priority full />
        )}
      </div>
      <div className="feature-info" aria-live={playing ? 'off' : 'polite'} aria-atomic="true">
        <div className="eyebrow">
          <span>本期精选</span>
          <i />
          FEATURED
        </div>
        <div className="hero-title">
          <h1 className={item.title.length > 12 ? 'long-name' : ''}>
            <a
              href={workPath(item.id)}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
                e.preventDefault()
                actions.open(item)
              }}
            >
              {item.title}
            </a>
          </h1>
          <span className="hero-score" aria-label={'评分 ' + item.score}>
            {item.score}
          </span>
        </div>
        <p className="feature-credits">
          <span>{item.category}</span>
          <span>{item.year}</span>
          <span>{item.creator}</span>
        </p>
        <p className="feature-review">{item.review}</p>
        <div className="hero-actions">
          <button className="more" onClick={() => actions.open(item)}>
            查看详情
          </button>
          <SaveButton work={item} {...actions} />
        </div>
      </div>
      {items.length > 1 && (
        <div className="slides">
          <div className={'counter' + (items.length > 7 ? ' compact' : '')}>
            <b>{two(current + 1)}</b>
            <div className="ticks">
              {items.map((it, i) => (
                <button
                  className={i === current ? 'current' : ''}
                  key={it.id}
                  onClick={() => {
                    setPlaying(false)
                    setIndex(i)
                  }}
                  aria-label={'精选 · ' + it.title}
                  aria-current={i === current}
                />
              ))}
            </div>
            {two(items.length)}
          </div>
          <button
            className="icon"
            aria-label={playing ? '暂停轮播' : '播放轮播'}
            onClick={() => setPlaying(!playing)}
          >
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <button className="icon" aria-label="上一部精选" onClick={() => move(-1)}>
            <ChevronLeft size={21} />
          </button>
          <button className="icon" aria-label="下一部精选" onClick={() => move(1)}>
            <ChevronRight size={21} />
          </button>
        </div>
      )}
    </section>
  )
}

export function Cards({
  works,
  actions,
  list,
  rank,
  offset = 0,
}: {
  works: Work[]
  actions: Actions
  list: boolean
  rank: boolean
  offset?: number
}) {
  const albums = works.every((w) => w.category === '音乐')
  return (
    <div className={list ? 'works list' : albums ? 'works grid albums' : 'works grid'}>
      {works.map((w, i) => (
        <article key={w.id} className="work-card">
          {rank && <span className="rank">{two(offset + i + 1)}</span>}
          <a
            href={workPath(w.id)}
            className="art"
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              actions.open(w)
            }}
            aria-label={'查看《' + w.title + '》详情'}
          >
            <Cover work={w} priority={i < 6} />
            {!list && <span className="score">{w.score}</span>}
            {!list && (
              <span className="preview" aria-hidden>
                <span>{w.review}</span>
              </span>
            )}
          </a>
          <div className="card-body">
            <h3 className="work-title">
              <a
                href={workPath(w.id)}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
                  e.preventDefault()
                  actions.open(w)
                }}
              >
                {w.title}
              </a>
            </h3>
            <div className="card-meta">
              <span>{w.category}</span>
              <span>{w.year}</span>
              {list && <span>{w.creator}</span>}
            </div>
            {list && <p className="card-review">{w.review}</p>}
            {list && (
              <div className="text-tags">
                {w.tags.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
            )}
          </div>
          {list && <span className="score">{w.score}</span>}
          <SaveButton work={w} {...actions} />
        </article>
      ))}
    </div>
  )
}

export function Details({
  work,
  actions,
  close,
  byTag,
  byCreator,
  explain,
  standalone = false,
  complaint,
  notice,
}: {
  work: Work
  actions: Actions
  close: () => void
  byTag: (s: string) => void
  byCreator: (s: string) => void
  explain: () => void
  standalone?: boolean
  complaint: () => void
  notice?: string
}) {
  const original = work.originalTitle && work.originalTitle !== work.title
  const website = publicLink(work.website)
  const source = publicLink(work.sourceUrl || work.infoSource?.sourceUrl)
  const [copied, copy] = useState(false)
  const [manual, showURL] = useState(false)
  const address = location.origin + workPath(work.id)
  const Heading = standalone ? 'h1' : 'h2'
  const content = (
    <div className="detail-layout">
      <div className="detail-art">
        <Cover key={work.id} work={work} priority full />
        {work.credit && <p className="art-credit">封面 · {work.credit}</p>}
        {work.backdropCredit && <p className="art-credit">横幅 · {work.backdropCredit}</p>}
      </div>
      <div className="detail-body">
        <div className="detail-meta">
          <span>{work.category}</span>
          <span>{work.year}</span>
        </div>
        <Heading>{work.title}</Heading>
        {original && <p className="original">{work.originalTitle}</p>}
        <button className="creator" title="查找同一创作者的作品" onClick={() => byCreator(work.creator)}>
          {work.creator}
        </button>
        <button className="grade" title="查看评分标准" onClick={explain}>
          <span className="score">{work.score}</span>
          <span>
            {gradeOf(work.score).name}
            <small>编辑评分</small>
          </span>
        </button>
        <p className="detail-review">{work.review}</p>
        <div className="tags">
          {work.tags.map((t) => (
            <button key={t} onClick={() => byTag(t)}>
              {t}
            </button>
          ))}
        </div>
        <SaveButton {...actions} full work={work} />
        {website && (
          <a className="work-site" href={website} rel="noreferrer" target="_blank">
            作品链接
          </a>
        )}
        {notice && (
          <p className="art-credit" role="status">
            {notice}
          </p>
        )}
        {source && (
          <p className="art-credit">
            资料 ·{' '}
            <a href={source} target="_blank" rel="noreferrer">
              {work.infoSource?.source || new URL(source).hostname}
            </a>
            　{work.infoSource?.license}
          </p>
        )}
        <div className="work-utilities">
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(address)
                copy(true)
              } catch {
                showURL(true)
              }
            }}
          >
            {copied ? '链接已复制' : '复制分享链接'}
          </button>
          <button type="button" onClick={complaint}>
            版权反馈
          </button>
        </div>
        {manual && (
          <input
            className="manual-link"
            aria-label="分享链接"
            readOnly
            value={address}
            onFocus={(e) => e.target.select()}
          />
        )}
      </div>
    </div>
  )
  if (standalone)
    return (
      <article className="standalone detail">
        <button type="button" className="back-link" onClick={close}>
          <ChevronLeft size={17} />
          返回作品库
        </button>
        {content}
      </article>
    )
  return (
    <Modal kind="detail" close={close} label={work.title}>
      {content}
    </Modal>
  )
}

export function Ratings({ close }: { close?: () => void }) {
  const content = (
    <>
      {close ? <h2>评分标准</h2> : <h1>评分标准</h1>}
      <p>作品采用百分制。评分与简评代表私选编辑的判断，收藏次数不影响分数和排名。</p>
      <div className="grade-rows">
        {grades.map((g) => (
          <div key={g.range}>
            <b>{g.range}</b>
            <div>
              <strong>{g.name}</strong>
              <p>{g.note}</p>
            </div>
          </div>
        ))}
      </div>
      <p className="ranking-note">同分作品按首次发布时间由近到远排列，发布时间相同则按作品编号升序排列。</p>
    </>
  )
  return close ? (
    <Modal kind="ratings" label="评分标准" close={close}>
      {content}
    </Modal>
  ) : (
    <article className="reading-page ratings">{content}</article>
  )
}

export function Empty({ saved, reset }: { saved: boolean; reset: () => void }) {
  return (
    <div className="empty">
      <p>{saved ? '还没有收藏作品' : '没有找到匹配的作品'}</p>
      <button className="secondary" onClick={reset}>
        {saved ? '浏览作品库' : '清除所有条件'}
      </button>
    </div>
  )
}
