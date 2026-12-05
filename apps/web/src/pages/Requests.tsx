import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, ApiError, type RequestRow } from '../api'
import { EmptyState } from '../components/EmptyState'
import {
  KindSort,
  RequestDialog,
  RequestTable,
  SearchField,
  StatusFilter,
  countByStatus,
  filterRows,
  sortRows,
  type SortKey,
  type StatusKey,
} from '../components/plaza'

const PAGE = 12

export default function Requests() {
  const [rows, setRows] = useState<RequestRow[] | null>(null)
  const [statusQ, setStatusQ] = useState<StatusKey>('')
  const [kindQ, setKindQ] = useState<'' | 'movie' | 'series'>('')
  const [sort, setSort] = useState<SortKey>('newest')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<RequestRow | null>(null)
  const [flash, setFlash] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)

  const load = useCallback(() => {
    api<{ rows: RequestRow[] }>('/api/admin/requests')
      .then((r) => setRows(r.rows))
      .catch((e) => setFlash({ tone: 'error', text: e instanceof ApiError ? e.message : '加载失败' }))
  }, [])

  useEffect(() => {
    load()
  }, [load])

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

  return (
    <div className="plaza-page">
      <div className="page-head"><h1>求片管理</h1></div>
      <section className="plaza-filters" aria-label="求片筛选与排序">
        <StatusFilter value={statusQ} onChange={setStatusQ} counts={counts} total={total} />
        <div className="plaza-filters-search">
          <SearchField value={q} onChange={setQ} placeholder="搜片名、成员或 TMDB" label="搜索求片" />
        </div>
        <KindSort kind={kindQ} onKind={setKindQ} sort={sort} onSort={setSort} />
      </section>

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
          icon="ticket"
          title={filteredActive ? '没有符合条件的求片' : '还没有人求片'}
          hint={
            filteredActive
              ? '换个关键词，或清除筛选看全部。'
              : '成员在片库里没找到想看的，就会来这里点「添加求片」。'
          }
        >
          {filteredActive && (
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
          )}
        </EmptyState>
      ) : (
        <RequestTable rows={pageRows} onOpen={setDetail} />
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

      {detail && <RequestDialog row={detail} admin onClose={() => setDetail(null)} onChanged={load} />}
    </div>
  )
}
