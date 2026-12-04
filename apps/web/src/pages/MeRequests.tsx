import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError, type RequestRow } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import {
  AddDialog,
  KindSort,
  RequestCard,
  RequestDialog,
  SearchField,
  StatusFilter,
  TicketButton,
  countByStatus,
  filterRows,
  sortRows,
  type SortKey,
  type StatusKey,
} from '../components/plaza'

const PAGE = 9

export default function MeRequests() {
  const nav = useNavigate()
  const [rows, setRows] = useState<RequestRow[] | null>(null)
  const [statusQ, setStatusQ] = useState<StatusKey>('')
  const [kindQ, setKindQ] = useState<'' | 'movie' | 'series'>('')
  const [sort, setSort] = useState<SortKey>('newest')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<RequestRow | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [flash, setFlash] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [configured, setConfigured] = useState(true)

  const load = useCallback(() => {
    api<{ rows: RequestRow[] }>('/api/requests')
      .then((r) => setRows(r.rows))
      .catch((e) => setFlash({ tone: 'error', text: e instanceof ApiError ? e.message : '加载失败' }))
  }, [])

  useEffect(() => {
    let alive = true
    api<{ loggedIn: boolean; role?: string }>('/api/me')
      .then((r) => {
        if (!alive) return
        if (!r.loggedIn) return nav('/login', { replace: true })
        if (r.role === 'admin') return nav('/admin/requests', { replace: true })
      })
      .catch(() => nav('/login', { replace: true }))
    api<{ configured: boolean }>('/api/tmdb/status')
      .then((r) => {
        if (alive) setConfigured(r.configured)
      })
      .catch(() => null)
    load()
    return () => {
      alive = false
    }
  }, [nav, load])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.altKey && !e.isComposing) {
        e.preventDefault()
        setAddOpen(true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    setPage(1)
  }, [statusQ, kindQ, q, sort])

  useEffect(() => {
    if (!flash) return
    const t = setTimeout(() => setFlash(null), 4600)
    return () => clearTimeout(t)
  }, [flash])

  const counts = useMemo(() => countByStatus(rows || []), [rows])
  const total = rows ? rows.length : 0
  const filtered = useMemo(() => sortRows(filterRows(rows || [], statusQ, kindQ, q), sort), [rows, statusQ, kindQ, q, sort])
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE))
  const current = Math.min(page, pages)
  const pageRows = filtered.slice((current - 1) * PAGE, current * PAGE)
  const filteredActive = Boolean(statusQ || kindQ || q.trim())
  const nudged = filtered.reduce((n, r) => (r.nudges > 0 ? n + 1 : n), 0)

  async function support(row: RequestRow) {
    setBusy('s' + row.id)
    try {
      const res = await api<{ added: boolean }>('/api/requests/' + row.id + '/support', { method: 'POST' })
      setFlash({ tone: 'ok', text: res.added ? '记上了，又多一个人想看。' : '你已经在同求名单里了。' })
      load()
    } catch (e) {
      setFlash({ tone: 'error', text: e instanceof ApiError ? e.message : '操作失败' })
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="plaza-page">
      <header className="plaza-head">
        <div className="plaza-heading">
          <span className="plaza-eyebrow">Requests</span>
          <h1 className="plaza-title">求片广场</h1>
          <p className="plaza-lede">
            {rows ? '共 ' + total + ' 条求片 · ' + counts.pending + ' 条待处理。' : '正在读取求片…'}
          </p>
        </div>
        <div className="plaza-tools">
          <SearchField
            value={q}
            onChange={setQ}
            placeholder="搜片名、成员或 TMDB"
            label="搜索已有求片"
          />
          <TicketButton onClick={() => setAddOpen(true)} />
        </div>
      </header>

      <section className="plaza-filters" aria-label="求片筛选与排序">
        <StatusFilter value={statusQ} onChange={setStatusQ} counts={counts} total={total} />
        <span className="board-aside">
          <Icon name="ticket" size={15} />
          自己求的片，一定要看完哦。
        </span>
        <KindSort kind={kindQ} onKind={setKindQ} sort={sort} onSort={setSort} />
      </section>

      {!configured && <div className="alert alert-error">服务端没有配置 TMDB 凭据，搜片和添加求片暂时不可用。</div>}

      {flash && (
        <div className={'alert ' + (flash.tone === 'ok' ? 'alert-ok' : 'alert-error')} role="status">
          {flash.text}
        </div>
      )}

      {rows === null ? (
        <div className="plaza-loading" role="status">
          <span className="spinner" aria-hidden="true" />
          正在读取求片…
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon="inbox"
          title={filteredActive ? '没有符合条件的求片' : '还没有人求片'}
          hint={
            q.trim()
              ? '换个片名试试，或点「添加求片」用当前片名去 TMDB 搜。'
              : filteredActive
                ? '试试其他筛选，或清除当前条件。'
                : '点右上角「添加求片」，从 TMDB 选择你想看的电影或剧集。'
          }
        >
          {filteredActive ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setStatusQ('')
                setKindQ('')
                setQ('')
              }}
            >
              清除筛选
            </button>
          ) : (
            <button type="button" className="btn btn-accent" onClick={() => setAddOpen(true)}>
              <Icon name="plus" size={15} />
              添加求片
            </button>
          )}
        </EmptyState>
      ) : (
        <div className="movie-grid">
          {pageRows.map((row) => (
            <RequestCard
              key={row.id}
              row={row}
              admin={false}
              busy={busy === 's' + row.id}
              onOpen={() => setDetail(row)}
              onSupport={support}
            />
          ))}
        </div>
      )}

      {rows && filtered.length > 0 && (
        <div className="board-end">
          <div className="page-info">
            <span role="status">共 {filtered.length} 条求片</span>
            {nudged > 0 && <span>· {nudged} 条被催过</span>}
          </div>
          {pages > 1 && (
            <nav className="pager" aria-label="求片分页">
              <button type="button" className="btn btn-ghost btn-sm" disabled={current <= 1} onClick={() => setPage(current - 1)}>
                上一页
              </button>
              <span className="num">
                {current} / {pages}
              </span>
              <button type="button" className="btn btn-ghost btn-sm" disabled={current >= pages} onClick={() => setPage(current + 1)}>
                下一页
              </button>
            </nav>
          )}
        </div>
      )}

      {detail && (
        <RequestDialog row={detail} admin={false} onClose={() => setDetail(null)} onChanged={load} />
      )}

      {addOpen && (
        <AddDialog
          initialQuery={q}
          onClose={() => setAddOpen(false)}
          onAdded={() => {
            load()
          }}
        />
      )}
    </div>
  )
}
