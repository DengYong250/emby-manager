import { useEffect, useMemo, useState } from 'react'
import { useOutletContext } from 'react-router-dom'
import { api, ApiError, type ProfileAvatar, type RequestRow } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import {
  AddDialog,
  AddRequestButton,
  KindSort,
  MobileKindSort,
  RequestCard,
  RequestDialog,
  RequestPager,
  SearchField,
  StatusFilter,
  countByStatus,
  filterRows,
  sortRows,
  type SortKey,
  type StatusKey,
} from '../components/plaza'
import { usePageData, usePageDataCache } from '../pageData'
import './request-board.css'

export default function Requests({ admin = false }: { admin?: boolean }) {
  const cache = usePageDataCache()
  const endpoint = admin ? '/api/admin/requests' : '/api/requests'
  const { data, error, fetching, loading, refresh } = usePageData<{ rows: RequestRow[] }>(endpoint)
  const rows = data?.rows
  const avatar = useOutletContext<ProfileAvatar | null | undefined>()
  const pageSize = admin ? 12 : 9
  const [statusQ, setStatusQ] = useState<StatusKey>('')
  const [kindQ, setKindQ] = useState<'' | 'movie' | 'series'>('')
  const [sort, setSort] = useState<SortKey>('newest')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<RequestRow | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [busy, setBusy] = useState<number | null>(null)
  const [flash, setFlash] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [configured, setConfigured] = useState(true)

  const onChanged = () => cache.invalidate(endpoint)

  useEffect(() => {
    if (admin) return
    const controller = new AbortController()
    const { signal } = controller
    api<{ configured: boolean }>('/api/tmdb/status', { signal })
      .then((r) => { if (!signal.aborted) setConfigured(r.configured) })
      .catch(() => undefined)

    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.altKey && !event.isComposing) {
        event.preventDefault()
        setAddOpen(true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      controller.abort()
      document.removeEventListener('keydown', onKey)
    }
  }, [admin])

  useEffect(() => { setPage(1) }, [statusQ, kindQ, q, sort])

  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(() => setFlash(null), 4600)
    return () => clearTimeout(timer)
  }, [flash])

  const counts = useMemo(() => countByStatus(rows || []), [rows])
  const filtered = useMemo(() => sortRows(filterRows(rows || [], statusQ, kindQ, q), sort), [rows, statusQ, kindQ, q, sort])
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const current = Math.min(page, pages)
  const pageRows = filtered.slice((current - 1) * pageSize, current * pageSize)
  const filteredActive = Boolean(statusQ || kindQ || q.trim())

  async function support(row: RequestRow) {
    setBusy(row.id)
    try {
      const res = await api<{ added: boolean }>('/api/requests/' + row.id + '/support', { method: 'POST' })
      setFlash({ tone: 'ok', text: res.added ? '记上了，又多一个人想看。' : '你已经在同求名单里了。' })
      onChanged()
    } catch (e) {
      setFlash({ tone: 'error', text: e instanceof ApiError ? e.message : '操作失败' })
    } finally {
      setBusy(null)
    }
  }

  const emptyHint = admin
    ? filteredActive ? '换个关键词，或清除筛选看全部。' : '成员提交求片后，会显示在这里。'
    : q.trim() ? '换个片名试试，或点「添加求片」用当前片名去 TMDB 搜。'
    : filteredActive ? '试试其他筛选，或清除当前条件。' : '点右上角「添加求片」，从 TMDB 选择你想看的电影或剧集。'

  const statusFilter = { value: statusQ, onChange: setStatusQ, counts, total: rows?.length ?? 0 }
  const kindSort = { kind: kindQ, onKind: setKindQ, sort, onSort: setSort }
  const searchLabel = admin ? '搜索求片' : '搜索已有求片'

  return (
    <div className="plaza-page finder-board">
      <header className="plaza-head">
        <div className="plaza-heading">
          <h1 className="plaza-title">{admin ? '求片管理' : '求片广场'}</h1>
        </div>
        <div className="plaza-tools request-desktop-tools">
          <SearchField value={q} onChange={setQ} placeholder="搜片名、成员或 TMDB" label={searchLabel} />
          {!admin && <AddRequestButton onClick={() => setAddOpen(true)} />}
        </div>
      </header>
      <section className="plaza-filters request-desktop-filters" aria-label="求片筛选与排序">
        <StatusFilter {...statusFilter} />
        {!admin && <span className="board-aside"><Icon name="ticket" size={15} />自己求的片，一定要看完哦。</span>}
        <KindSort {...kindSort} />
      </section>
      <section className="plaza-filters request-mobile-controls" aria-label="求片筛选与排序">
        <StatusFilter {...statusFilter} compact />
        <div className="plaza-tools">
          <SearchField value={q} onChange={setQ} placeholder="按影视标题搜索求片…" label={searchLabel} />
          <AddRequestButton compact shortcut={!admin} onClick={() => setAddOpen(true)} />
        </div>
        <MobileKindSort {...kindSort} />
      </section>

      {!admin && !configured && <div className="alert alert-error">服务端没有配置 TMDB 凭据，搜片和添加求片暂时不可用。</div>}
      {flash && <div className={'alert ' + (flash.tone === 'ok' ? 'alert-ok' : 'alert-error')} role="status">{flash.text}</div>}

      {error && <div className="alert alert-error" role="alert">
        {error} <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>重试</button>
      </div>}
      {loading ? <RequestSkeleton /> : !rows ? null : filtered.length === 0 ? (
        <EmptyState icon="inbox" title={filteredActive ? '没有符合条件的求片' : '还没有人求片'} hint={emptyHint}>
          {filteredActive ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setStatusQ(''); setKindQ(''); setQ('') }}>清除筛选</button>
          ) : !admin && (
            <button type="button" className="btn btn-accent" onClick={() => setAddOpen(true)}><Icon name="plus" size={15} />添加求片</button>
          )}
        </EmptyState>
      ) : (
        <div className="movie-grid" aria-busy={fetching}>
          {pageRows.map((row) => <RequestCard key={row.id} admin={admin}
            row={row.mine && avatar !== undefined ? { ...row, requesterAvatar: avatar } : row}
            busy={busy === row.id} onOpen={() => setDetail(row)} onSupport={admin ? undefined : support} />)}
        </div>
      )}

      <RequestPager page={current} pages={pages} onPage={setPage} />
      {detail && <RequestDialog row={detail} admin={admin} onClose={() => setDetail(null)} onChanged={onChanged} />}
      {addOpen && <AddDialog initialQuery={q} onClose={() => setAddOpen(false)} onAdded={onChanged} />}
    </div>
  )
}

function RequestSkeleton() {
  return <>
    <span className="sr-only" role="status">正在加载求片</span>
    <div className="movie-grid request-skeleton" aria-hidden="true">
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div className="movie-card" key={i}>
          <div className="card-main">
            <div className="card-art card-cover skeleton" />
            <div className="card-copy">
              <span className="skeleton skeleton-line request-placeholder-title" />
              <div className="card-chips">
                <span className="skeleton skeleton-line request-placeholder-chip" />
                <span className="skeleton skeleton-line request-placeholder-chip" />
              </div>
              <div className="card-tools">
                <span className="skeleton skeleton-line request-placeholder-date" />
                <span className="skeleton request-placeholder-actions" />
              </div>
            </div>
          </div>
          <div className="card-footer">
            <div className="requester">
              <span className="skeleton request-placeholder-avatar" />
              <span className="skeleton skeleton-line request-placeholder-name" />
              <span className="skeleton skeleton-line request-placeholder-date" />
            </div>
          </div>
        </div>
      ))}
    </div>
  </>
}
