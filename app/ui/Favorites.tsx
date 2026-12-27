import { useEffect, useRef, useState } from 'react'
import { api, type Session } from './api'
import type { Work } from './catalog'
import { useResource, validId } from './navigation'
import { Modal } from './Parts'

const key = 'sixuan-bookmarks'
const maxIds = 2000
type Summary = { added: number; duplicate: number; invalid: number }
type Snapshot = { owner: string; ids: string[]; works: Work[] }
function localIds() {
  try {
    const ids = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(ids)) return [...new Set(ids.filter(validId))] as string[]
  } catch {
    /* Storage can be disabled by the browser. */
  }
  return []
}

export function useFavorites(viewer: Session | undefined, showing: boolean) {
  const [guest, setGuest] = useState(localIds)
  const [pending, lock] = useState(false)
  const [notice, say] = useState('')
  const owner = viewer?.user?.id
  const account = useResource<Snapshot>(owner ? '/api/favorites' : '', owner)
  const visible = useResource<{ works: Work[] }>(
    showing && viewer && !owner && guest.length ? '/api/works/resolve' : '',
    '',
    JSON.stringify({ ids: guest }),
  )
  const identity = useRef(owner)
  const mismatch = !!account.data && account.data.owner !== owner
  const current = mismatch ? undefined : account.data
  const ids = !viewer ? [] : owner ? (current?.ids ?? []) : guest
  const works = owner ? current?.works : guest.length ? visible.data?.works : []
  const resource = owner ? account : visible
  const blocked = !viewer || pending || (!!owner && !current)
  useEffect(() => {
    if (mismatch) window.dispatchEvent(new Event('sixuan:changed'))
  }, [mismatch])
  useEffect(() => {
    identity.current = owner
    lock(false)
    say('')
    function changed(event: StorageEvent) {
      if (event.key === key || event.key === null) setGuest(localIds())
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [owner])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => say(''), 5000)
    return () => clearTimeout(timer)
  }, [notice])

  function store(next: string[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      say('浏览器无法保存，收藏仅在当前页面有效')
    }
    setGuest(next)
  }
  async function toggle(id: string) {
    if (blocked || !validId(id)) return
    const remove = ids.includes(id)
    if (!owner) {
      if (!remove && guest.length >= maxIds) return say('本机收藏已满，请先移除部分作品')
      store(remove ? guest.filter((old) => old !== id) : [id, ...guest])
      return
    }
    lock(true)
    try {
      await api('/api/favorites/' + encodeURIComponent(id), { method: remove ? 'DELETE' : 'PUT' })
      if (identity.current === owner) account.retry()
    } catch (error) {
      if (identity.current === owner) say(error instanceof Error ? error.message : '收藏操作失败，请重试')
    } finally {
      if (identity.current === owner) lock(false)
    }
  }
  return {
    owner,
    ids,
    guest,
    works,
    blocked,
    toggle,
    notice,
    store,
    retry: resource.retry,
    error: resource.error,
  }
}

type Favorites = ReturnType<typeof useFavorites>

// Only IDs from an explicitly chosen file are accepted. No cookies, history,
// account information or complete storage dump is ever forwarded for import.
async function readFile(file: File): Promise<string[]> {
  if (file.size > 512 * 1024) throw Error('文件过大，请选择收藏导出的 JSON 文件')
  let value
  try {
    value = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
  } catch {
    throw Error('无法读取文件，请选择收藏导出的 JSON 文件')
  }
  const ids = Array.isArray(value) ? value : value?.ids
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))
    throw Error('文件中没有有效的作品编号清单')
  return ids
}

function summaryText(report: Summary) {
  return '新增 ' + report.added + ' 部，重复 ' + report.duplicate + ' 部，无效 ' + report.invalid + ' 部'
}

export function BookmarkTools({ favorites, login }: { favorites: Favorites; login: () => void }) {
  const [report, show] = useState<{ ids: string[]; summary: Summary; discarded: number }>()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const { owner, guest } = favorites
  async function preview(input: string[] | File) {
    setBusy(true)
    setNote('')
    try {
      const incoming = Array.isArray(input) ? input : await readFile(input)
      if (!incoming.length) throw Error('收藏清单为空')
      if (incoming.length > maxIds) throw Error('单次最多导入 ' + maxIds + ' 个作品编号')
      const ids = incoming.filter(validId)
      if (!ids.length) throw Error('无效作品编号 ' + incoming.length + ' 个，没有可导入的收藏')
      let summary: Summary
      let selection = ids
      if (owner) {
        summary = await api<Summary>('/api/favorites/preview', {
          method: 'POST',
          body: JSON.stringify({ ids }),
        })
      } else {
        const unique = [...new Set(ids)]
        const data = await api<{ works: Work[] }>('/api/works/resolve', {
          method: 'POST',
          body: JSON.stringify({ ids: unique }),
        })
        const live = new Set(data.works.map((work) => work.id))
        selection = unique.filter((id) => live.has(id) && !guest.includes(id))
        const invalid = unique.filter((id) => !live.has(id)).length
        summary = { added: selection.length, duplicate: ids.length - invalid - selection.length, invalid }
        if (guest.length + selection.length > maxIds) throw Error('导入后将超过本机收藏上限')
      }
      const discarded = incoming.length - ids.length
      show({ ids: selection, summary: { ...summary, invalid: summary.invalid + discarded }, discarded })
    } catch (error) {
      setNote(error instanceof Error ? error.message : '检查失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  async function merge() {
    if (!report || busy) return
    setBusy(true)
    try {
      let summary = report.summary
      if (owner) {
        const result = await api<Summary>('/api/favorites/import', {
          method: 'POST',
          body: JSON.stringify({ ids: report.ids }),
        })
        summary = { ...result, invalid: result.invalid + report.discarded }
        favorites.retry()
      } else {
        favorites.store([...new Set([...report.ids, ...guest])])
      }
      setNote('导入完成，' + summaryText(summary))
      show(undefined)
    } catch (error) {
      setNote(error instanceof Error ? error.message : '导入失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="bookmark-tools">
        {!owner && <button onClick={login}>登录后跨设备同步</button>}
        {owner && guest.length > 0 && (
          <button disabled={busy} onClick={() => preview(guest)}>
            合并本机收藏（{guest.length}）
          </button>
        )}
        <input
          type="file"
          accept="application/json,.json"
          hidden
          ref={file}
          aria-label="选择收藏文件"
          onChange={(e) => {
            const selected = e.target.files?.[0]
            e.target.value = ''
            if (selected) void preview(selected)
          }}
        />
        <button disabled={busy} onClick={() => file.current?.click()}>
          导入收藏文件
        </button>
        {busy && !report && <span role="status">正在核对收藏…</span>}
      </div>
      {!report && note && (
        <p role="status" className="bookmark-note">
          {note}
        </p>
      )}
      {report && (
        <Modal
          label="导入收藏"
          close={() => {
            if (!busy) show(undefined)
          }}
        >
          <h2>导入收藏</h2>
          <p className="import-count">{summaryText(report.summary)}</p>
          <p>仅将新增的公开作品加入{owner ? '当前账号' : '本机'}，已有收藏会保留。</p>
          {note && <p role="alert">{note}</p>}
          <div className="filter-buttons">
            <button className="secondary" disabled={busy} onClick={() => show(undefined)}>
              取消
            </button>
            <button className="primary" disabled={busy || !report.summary.added} onClick={merge}>
              确认导入
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
