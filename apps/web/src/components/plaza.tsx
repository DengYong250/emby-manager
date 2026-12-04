import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, ApiError, type MovieItem, type RequestEvent, type RequestRow } from '../api'
import { Icon } from './Icon'

export type StatusKey = '' | 'pending' | 'done' | 'dropped'
export type SortKey = 'newest' | 'updated' | 'oldest'

export const STATUS_LABEL: Record<string, string> = {
  pending: '待处理',
  done: '已入库',
  dropped: '已放弃',
}

export const TABS: Array<{ key: StatusKey; label: string }> = [
  { key: '', label: '全部求片' },
  { key: 'pending', label: '待处理' },
  { key: 'done', label: '已入库' },
  { key: 'dropped', label: '已放弃' },
]

export const KINDS: Array<{ key: '' | 'movie' | 'series'; label: string }> = [
  { key: '', label: '全部' },
  { key: 'movie', label: '电影' },
  { key: 'series', label: '剧集' },
]

export const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'newest', label: '最近提交' },
  { key: 'updated', label: '最近更新' },
  { key: 'oldest', label: '最早提交' },
]

export function statusLabel(status: string | null): string {
  return STATUS_LABEL[status || ''] || '待处理'
}

export function kindLabel(kind: string | null): string {
  return kind === 'series' ? '剧集' : '电影'
}

export function timeValue(iso: string | null): number {
  if (!iso) return 0
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z')
  return Number.isNaN(d.getTime()) ? 0 : d.getTime()
}

export function when(iso: string | null, compact = false): string {
  if (!iso) return '—'
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z')
  if (Number.isNaN(d.getTime())) return '—'
  if (compact) return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
  return (
    d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '.') +
    ' ' +
    d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  )
}

export function avatarOf(name: string | null) {
  const n = (name || '匿名').trim() || '匿名'
  let sum = 0
  for (const c of n) sum += c.codePointAt(0) || 0
  return { hue: sum % 4, char: Array.from(n)[0] }
}

export function tmdbOf(key: string | null): { type: 'movie' | 'tv'; id: string } | null {
  if (!key) return null
  const m = key.match(/^(movie|tv):(\d+)$/)
  return m ? { type: m[1] as 'movie' | 'tv', id: m[2] } : null
}

export function tmdbUrl(key: string | null): string | null {
  const m = tmdbOf(key)
  return m ? 'https://www.themoviedb.org/' + m.type + '/' + m.id + '?language=zh-CN' : null
}

export function sortRows(list: RequestRow[], sort: SortKey): RequestRow[] {
  return [...list].sort((a, b) => {
    if (sort === 'oldest') return timeValue(a.createdAt) - timeValue(b.createdAt)
    if (sort === 'updated') return timeValue(b.updatedAt || b.createdAt) - timeValue(a.updatedAt || a.createdAt)
    return timeValue(b.createdAt) - timeValue(a.createdAt)
  })
}

export function filterRows(rows: RequestRow[], status: StatusKey, kind: '' | 'movie' | 'series', q: string): RequestRow[] {
  let list = rows
  if (status) list = list.filter((r) => r.status === status)
  if (kind) list = list.filter((r) => (r.kind === 'series' ? 'series' : 'movie') === kind)
  const kw = q.trim().toLowerCase()
  if (kw) {
    list = list.filter((r) =>
      ((r.title || '') + ' ' + (r.original || '') + ' ' + (r.movieKey || '') + ' ' + (r.requester || ''))
        .toLowerCase()
        .includes(kw),
    )
  }
  return list
}

export function countByStatus(rows: RequestRow[]): Record<string, number> {
  const counts: Record<string, number> = { pending: 0, done: 0, dropped: 0 }
  for (const r of rows) counts[r.status] = (counts[r.status] || 0) + 1
  return counts
}

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={'status-badge ' + (STATUS_LABEL[status] ? status : 'pending')}>
      <i aria-hidden="true" />
      {statusLabel(status)}
    </span>
  )
}

export function StatusFilter({
  value,
  onChange,
  counts,
  total,
}: {
  value: StatusKey
  onChange: (v: StatusKey) => void
  counts: Record<string, number>
  total: number
}) {
  const num = (k: StatusKey) => (k ? counts[k] || 0 : total)
  return (
    <>
      <div className="status-tabs" role="group" aria-label="按求片状态筛选">
        {TABS.map((t) => (
          <button
            key={t.key || 'all'}
            type="button"
            className={'status-tab' + (value === t.key ? ' active' : '')}
            data-status={t.key || 'all'}
            aria-pressed={value === t.key}
            onClick={() => onChange(t.key)}
          >
            {t.key && <i aria-hidden="true" />}
            {t.label}
            <span className="tab-count num">{num(t.key)}</span>
          </button>
        ))}
      </div>
      <label className="select-fallback plaza-status-select">
        <span className="sr-only">按求片状态筛选</span>
        <select
          value={value}
          aria-label="按求片状态筛选"
          onChange={(e) => onChange(e.target.value as StatusKey)}
        >
          {TABS.map((t) => (
            <option key={t.key || 'all'} value={t.key}>
              {t.label}（{num(t.key)}）
            </option>
          ))}
        </select>
      </label>
    </>
  )
}

export function KindSort({
  kind,
  onKind,
  sort,
  onSort,
}: {
  kind: '' | 'movie' | 'series'
  onKind: (v: '' | 'movie' | 'series') => void
  sort: SortKey
  onSort: (v: SortKey) => void
}) {
  return (
    <div className="filter-controls">
      <div className="kind-group" role="group" aria-label="按影视类型筛选">
        {KINDS.map((k) => (
          <button
            key={k.key || 'all'}
            type="button"
            aria-pressed={kind === k.key}
            onClick={() => onKind(k.key)}
          >
            {k.label}
          </button>
        ))}
      </div>
      <label className="select-fallback kind-select">
        <span className="sr-only">影视类型</span>
        <select
          value={kind}
          aria-label="影视类型"
          onChange={(e) => onKind(e.target.value as '' | 'movie' | 'series')}
        >
          {KINDS.map((k) => (
            <option key={k.key || 'all'} value={k.key}>
              {k.key ? k.label : '全部类型'}
            </option>
          ))}
        </select>
      </label>
      <label className="sort-box">
        <Icon name="sort" size={15} />
        <select value={sort} aria-label="求片排序" onChange={(e) => onSort(e.target.value as SortKey)}>
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

export function SearchField({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  label: string
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <div className="plaza-search">
      <Icon name="search" size={17} />
      <input
        ref={ref}
        type="search"
        value={value}
        maxLength={120}
        autoComplete="off"
        placeholder={placeholder}
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
      />
      {value && (
        <button
          type="button"
          className="plaza-search-clear"
          aria-label="清除搜索"
          onClick={() => {
            onChange('')
            ref.current?.focus()
          }}
        >
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  )
}

export function TicketButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="add-request"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K"
      title="在 TMDB 搜片并添加求片（Ctrl + K）"
    >
      <span className="ticket-stub" aria-hidden="true">
        <Icon name="plus" size={18} />
      </span>
      <span className="ticket-label">添加求片</span>
    </button>
  )
}

function Cover({ row, size }: { row: RequestRow; size?: 'card' | 'object' | 'thumb' }) {
  const cls = size === 'object' ? 'object-cover' : size === 'thumb' ? 'thumb-cover' : 'card-cover'
  const [broken, setBroken] = useState(false)
  if (row.poster && !broken) {
    return (
      <img
        className={cls}
        src={row.poster}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    )
  }
  return (
    <span className={cls + ' blank'} aria-hidden="true">
      <Icon name={row.kind === 'series' ? 'tv' : 'film'} size={size === 'object' ? 18 : size === 'thumb' ? 15 : 26} />
    </span>
  )
}

export function TmdbChip({ movieKey }: { movieKey: string | null }) {
  const id = tmdbOf(movieKey)
  if (!id) return null
  return (
    <a
      className="catalog-id"
      href={tmdbUrl(movieKey) || '#'}
      target="_blank"
      rel="noopener noreferrer"
      title={'在 TMDB 打开 ' + movieKey}
      aria-label={'在 TMDB 打开（新窗口）'}
    >
      <span>TMDB</span>
      <span className="catalog-id-num">{id.id}</span>
      <Icon name="external" size={10} />
    </a>
  )
}

export function RequestCard({
  row,
  admin,
  busy,
  onOpen,
  onSupport,
}: {
  row: RequestRow
  admin: boolean
  busy?: boolean
  onOpen: () => void
  onSupport?: (row: RequestRow) => void
}) {
  const a = avatarOf(row.requester)
  const meta = kindLabel(row.kind) + ' · ' + (row.year || '年份未知')
  return (
    <article className="movie-card">
      <div className="card-main">
        <div className="card-visual">
          <button
            type="button"
            className="card-art"
            onClick={onOpen}
            aria-label={'查看《' + row.title + '》的处理进度'}
          >
            <Cover row={row} />
          </button>
          {row.nudges > 0 && (
            <span className="nudge-flag" title={'成员催了 ' + row.nudges + ' 次'}>
              已催促
            </span>
          )}
        </div>
        <div className="card-copy">
          <div className="card-facts">
            <StatusBadge status={row.status} />
            <span className="card-meta" title={meta}>
              {meta}
            </span>
          </div>
          <h3>
            <button type="button" className="title-button" title={row.title} onClick={onOpen}>
              {row.title}
            </button>
          </h3>
          {row.original && row.original !== row.title && (
            <p className="card-original" dir="auto" title={row.original}>
              {row.original}
            </p>
          )}
          {row.note && (
            <p className="card-note" title={row.note}>
              <Icon name="comment" size={14} />
              <span dir="auto">{row.note}</span>
            </p>
          )}
          {row.adminNote && (
            <p className="card-note is-reply" title={row.adminNote}>
              <Icon name="shield" size={14} />
              <span dir="auto">{row.adminNote}</span>
            </p>
          )}
          <div className="card-bottom-meta">
            <span className="want-count" title={row.supporters + ' 人想看'}>
              <strong>{row.supporters}</strong>
              <span>人想看</span>
            </span>
            <TmdbChip movieKey={row.movieKey} />
          </div>
        </div>
      </div>
      <div className="card-footer">
        <div className="requester">
          <span className={'avatar hue-' + a.hue} aria-hidden="true">
            {a.char}
          </span>
          <div>
            <span className="requester-name" title={row.requester || ''}>
              {row.requester || '匿名'}
            </span>
            <time dateTime={row.createdAt} title={when(row.createdAt)}>
              {when(row.createdAt, true)}
            </time>
          </div>
        </div>
        <div className="card-actions">
          {admin ? (
            <button type="button" className="btn progress-btn" onClick={onOpen}>
              <Icon name="clock" size={14} />
              处理
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn progress-btn"
                onClick={onOpen}
                aria-label={'查看《' + row.title + '》的处理进度'}
              >
                <Icon name="clock" size={14} />
                进度
              </button>
              <button
                type="button"
                className={'btn support-btn' + (row.mineSupport ? ' sent' : '')}
                disabled={row.status !== 'pending' || row.mineSupport || busy}
                title={row.status !== 'pending' ? '这条求片已经结束了' : row.mineSupport ? '你已经在同求名单里' : '把我计入想看人数'}
                onClick={() => onSupport?.(row)}
              >
                <Icon name={row.mineSupport ? 'check' : 'plus'} size={14} />
                {row.mineSupport ? '已同求' : '同求'}
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  )
}

export function RequestTable({ rows, onOpen }: { rows: RequestRow[]; onOpen: (row: RequestRow) => void }) {
  return (
    <div className="table-wrap req-table">
      <table>
        <colgroup>
          <col />
          <col className="c-name" />
          <col className="c-status" />
          <col className="c-date" />
          <col className="c-action" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">影片</th>
            <th scope="col" className="table-name">
              求片人
            </th>
            <th scope="col">状态</th>
            <th scope="col" className="table-date">
              最近更新
            </th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const key = tmdbOf(row.movieKey)
            const at = row.updatedAt || row.createdAt
            const meta =
              kindLabel(row.kind) +
              ' · ' +
              (row.year || '年份未知') +
              ' · ' +
              (key ? key.type + ':' + key.id : '旧版求片') +
              (row.nudges > 0 ? ' · ' + row.nudges + ' 人催促' : '')
            return (
              <tr key={row.id}>
                <td className="cell-main" data-label="影片">
                  <div className="req-main">
                    <Cover row={row} size="thumb" />
                    <div className="req-copy">
                      <button type="button" className="title-button" title={row.title} onClick={() => onOpen(row)}>
                        {row.title}
                      </button>
                      <span className="table-meta" title={meta}>
                        {meta}
                      </span>
                    </div>
                  </div>
                </td>
                <td className="table-name" data-label="求片人">
                  {row.requester || '匿名'}
                </td>
                <td data-label="状态">
                  <StatusBadge status={row.status} />
                </td>
                <td className="table-date" data-label="最近更新">
                  <time dateTime={at} title={when(at)}>
                    {when(at)}
                  </time>
                </td>
                <td className="table-action" data-label="操作">
                  <button
                    type="button"
                    className="btn progress-btn"
                    onClick={() => onOpen(row)}
                    aria-label={'处理《' + row.title + '》'}
                  >
                    <Icon name="clock" size={14} />
                    处理
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [onClose])

  return (
    <div
      className="modal-backdrop plaza-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={'modal plaza-dialog' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <header className="dialog-head">
          <h3 id="plaza-dialog-title">{title}</h3>
          <button type="button" className="icon-btn" aria-label="关闭弹窗" onClick={onClose}>
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  )
}

function HistoryList({ row, events }: { row: RequestRow; events: RequestEvent[] }) {
  if (!events.length) return <p className="history-empty">还没有处理记录。</p>
  return (
    <ol className="history-list">
      {events.map((e, i) => {
        const tone = e.kind === 'nudge' ? 'pending' : e.status || row.status
        const title =
          e.kind === 'create' ? '已提交求片' : e.kind === 'nudge' ? '催了一下' : '更新为「' + statusLabel(e.status) + '」'
        return (
          <li key={e.id} className={(i === 0 ? 'latest ' : '') + tone}>
            <div className="event-row">
              <strong>{title}</strong>
              <time dateTime={e.created_at} title={when(e.created_at)}>
                {when(e.created_at)}
              </time>
            </div>
            {e.kind === 'status' && e.message && <p>{e.message}</p>}
          </li>
        )
      })}
    </ol>
  )
}

export function RequestDialog({
  row: initial,
  admin,
  onClose,
  onChanged,
}: {
  row: RequestRow
  admin: boolean
  onClose: () => void
  onChanged?: () => void
}) {
  const [row, setRow] = useState<RequestRow>(initial)
  const [events, setEvents] = useState<RequestEvent[]>(initial.events || [])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [status, setStatus] = useState<'pending' | 'done' | 'dropped'>(initial.status)
  const [note, setNote] = useState(initial.adminNote || '')
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    try {
      const d = await api<{ request: RequestRow; events: RequestEvent[] }>('/api/requests/' + initial.id)
      setRow(d.request)
      setEvents(d.events)
      setStatus(d.request.status)
      setNote((v) => v || d.request.adminNote || '')
      setLoadError('')
    } catch (e) {
      setLoadError(e instanceof ApiError ? e.message : '读取失败')
    } finally {
      setLoading(false)
    }
  }, [initial.id])

  useEffect(() => {
    void load()
  }, [load])

  async function react(kind: 'support' | 'nudge') {
    setBusy(kind)
    setFeedback(null)
    try {
      const res = await api<{ added: boolean }>('/api/requests/' + row.id + '/' + kind, { method: 'POST' })
      setFeedback({
        tone: 'ok',
        text:
          kind === 'support'
            ? res.added
              ? '记上了，又多一个人想看。'
              : '你已经在同求名单里了。'
            : res.added
              ? '替你催了一声，管理员会看到。'
              : '你已经催过了，再等等。',
      })
      await load()
      onChanged?.()
    } catch (e) {
      setFeedback({ tone: 'error', text: e instanceof ApiError ? e.message : '操作失败' })
    } finally {
      setBusy('')
    }
  }

  async function save() {
    setSaving(true)
    setFeedback(null)
    try {
      await api('/api/admin/requests/' + row.id + '/status', {
        method: 'POST',
        body: JSON.stringify({ status, message: note.trim() || undefined, version: row.version }),
      })
      setFeedback({ tone: 'ok', text: '已保存，成员现在能看到最新进度。' })
      await load()
      onChanged?.()
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setFeedback({ tone: 'error', text: '这条求片刚被别处改过，已重新载入。' })
        await load()
      } else {
        setFeedback({ tone: 'error', text: e instanceof ApiError ? e.message : '保存失败' })
      }
    } finally {
      setSaving(false)
    }
  }

  const pending = row.status === 'pending'
  const tmdb = tmdbOf(row.movieKey)

  return (
    <Dialog
      title={admin ? '处理求片' : '求片进度'}
      onClose={onClose}
      footer={
        admin ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              关闭
            </button>
            <button type="button" className="btn btn-accent" onClick={save} disabled={saving || loading}>
              <Icon name="check" size={15} />
              {saving ? '保存中…' : '保存更新'}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              关闭
            </button>
            {pending && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={Boolean(row.nudgedAt) || busy === 'nudge'}
                  onClick={() => react('nudge')}
                >
                  <Icon name="bell" size={14} />
                  {row.nudgedAt ? '已催过' : '催一下'}
                </button>
                <button
                  type="button"
                  className="btn btn-accent"
                  disabled={row.mineSupport || busy === 'support'}
                  onClick={() => react('support')}
                >
                  <Icon name={row.mineSupport ? 'check' : 'plus'} size={14} />
                  {row.mineSupport ? '已同求' : '同求'}
                </button>
              </>
            )}
          </>
        )
      }
    >
      {loadError && <div className="alert alert-error">{loadError}</div>}
      <div className="detail-head">
        <Cover row={row} size="object" />
        <div className="detail-title">
          <span className="detail-meta">
            {kindLabel(row.kind)} · {row.year || '年份未知'}
          </span>
          <h3>{row.title}</h3>
          {row.original && row.original !== row.title && (
            <p className="detail-original" dir="auto">
              {row.original}
            </p>
          )}
          <div className="detail-badges">
            <StatusBadge status={row.status} />
            <span className="want-count">
              <strong>{row.supporters}</strong>
              <span>人想看</span>
            </span>
            <TmdbChip movieKey={row.movieKey} />
          </div>
        </div>
      </div>

      <dl className="detail-facts">
        <div>
          <dt>求片人</dt>
          <dd>{row.requester || '匿名'}</dd>
        </div>
        <div>
          <dt>提交时间</dt>
          <dd className="num">{when(row.createdAt)}</dd>
        </div>
        <div>
          <dt>最近更新</dt>
          <dd className="num">{when(row.updatedAt || row.createdAt)}</dd>
        </div>
        <div>
          <dt>催促</dt>
          <dd className="num">{row.nudges} 次</dd>
        </div>
      </dl>

      {row.note && <p className="detail-note">{row.note}</p>}
      {row.adminNote && !admin && (
        <p className="detail-note admin">
          <span className="detail-note-label">管理员回复</span>
          {row.adminNote}
        </p>
      )}

      {admin && (
        <section className="plaza-editor" aria-label="更新进度">
          <h4>更新进度</h4>
          <div className="plaza-editor-row">
            <label className="field">
              <span>处理状态</span>
              <select value={status} onChange={(e) => setStatus(e.target.value as 'pending' | 'done' | 'dropped')}>
                <option value="pending">待处理</option>
                <option value="done">已入库</option>
                <option value="dropped">已放弃</option>
              </select>
            </label>
            <label className="field">
              <span>
                处理说明 <em>选填 · 对成员公开</em>
              </span>
              <textarea
                value={note}
                rows={2}
                maxLength={300}
                placeholder="例如：已加入电影库，今晚可看。"
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
          </div>
        </section>
      )}

      {feedback && (
        <div className={'plaza-feedback ' + feedback.tone} role="status">
          <Icon name={feedback.tone === 'ok' ? 'check' : 'info'} size={15} />
          {feedback.text}
        </div>
      )}

      <section className="history" aria-label="处理记录">
        <div className="history-head">
          <h4>处理记录</h4>
          <span className="history-count num">{events.length} 条</span>
        </div>
        {loading && !events.length ? <p className="history-empty">正在读取处理记录…</p> : <HistoryList row={row} events={events} />}
      </section>

      {tmdb && !admin && (
        <p className="detail-source">
          片源信息来自 TMDB
          <a href={tmdbUrl(row.movieKey) || '#'} target="_blank" rel="noopener noreferrer">
            #{tmdb.id}
            <Icon name="external" size={11} />
          </a>
        </p>
      )}
    </Dialog>
  )
}

export function AddDialog({
  initialQuery = '',
  onClose,
  onAdded,
}: {
  initialQuery?: string
  onClose: () => void
  onAdded?: () => void
}) {
  const [q, setQ] = useState(initialQuery)
  const [items, setItems] = useState<MovieItem[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState('')
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const t = setTimeout(() => input.current?.focus(), 80)
    return () => clearTimeout(t)
  }, [])

  async function search(e?: React.FormEvent, term?: string) {
    e?.preventDefault()
    const text = (term ?? q).trim()
    if (!text || searching) return
    setSearching(true)
    setFeedback(null)
    try {
      const r = await api<{ items: MovieItem[] }>('/api/tmdb/search?q=' + encodeURIComponent(text))
      setItems(r.items)
    } catch (e) {
      setItems([])
      setFeedback({ tone: 'error', text: e instanceof ApiError ? e.message : '搜索失败' })
    } finally {
      setSearching(false)
    }
  }

  useEffect(() => {
    if (initialQuery.trim()) void search(undefined, initialQuery)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function submit(m: MovieItem) {
    setBusy(m.movieKey)
    setFeedback(null)
    try {
      const r = await api<{ exists: boolean }>('/api/requests', {
        method: 'POST',
        body: JSON.stringify({ movieKey: m.movieKey }),
      })
      setFeedback({
        tone: 'ok',
        text: r.exists ? '这部片已经有人在等了，已经把你算进同求。' : '收到，已经交到管理员手上。',
      })
      onAdded?.()
    } catch (e) {
      setFeedback({ tone: 'error', text: e instanceof ApiError ? e.message : '提交失败' })
    } finally {
      setBusy('')
    }
  }

  return (
    <Dialog title="添加求片" onClose={onClose}>
      <p className="dialog-lede">从 TMDB 搜片，选中后交给管理员；已经有人求过的会自动算成同求。</p>
      <form className="plaza-lookup" onSubmit={search} role="search">
        <Icon name="search" size={17} />
        <input
          ref={input}
          value={q}
          maxLength={120}
          autoComplete="off"
          placeholder="片名，或 TMDB 链接"
          aria-label="搜索影片"
          onChange={(e) => setQ(e.target.value)}
        />
        <button type="submit" className="btn btn-accent" disabled={searching || !q.trim()}>
          {searching ? '搜索中…' : '搜索'}
        </button>
      </form>

      {feedback && (
        <div className={'plaza-feedback ' + feedback.tone} role="status">
          <Icon name={feedback.tone === 'ok' ? 'check' : 'info'} size={15} />
          {feedback.text}
        </div>
      )}

      <div className="add-results">
        {items === null ? (
          <p className="dialog-hint">输入片名开始搜索。支持中文名、原名和 TMDB 编号。</p>
        ) : items.length === 0 ? (
          <p className="dialog-hint">没搜到，换个片名试试。</p>
        ) : (
          items.map((m) => (
            <div className="add-row" key={m.movieKey}>
              {m.poster ? (
                <img src={m.poster} alt="" loading="lazy" referrerPolicy="no-referrer" />
              ) : (
                <span className="add-poster blank" aria-hidden="true">
                  <Icon name={m.kind === 'series' ? 'tv' : 'film'} size={16} />
                </span>
              )}
              <div className="add-copy">
                <div className="add-title">{m.title}</div>
                <div className="add-meta">
                  {kindLabel(m.kind)}
                  {m.year ? ' · ' + m.year : ''}
                  {m.original && m.original !== m.title ? ' · ' + m.original : ''}
                </div>
              </div>
              <TmdbChip movieKey={m.movieKey} />
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy === m.movieKey}
                onClick={() => submit(m)}
              >
                {busy === m.movieKey ? '提交中…' : '求这部'}
              </button>
            </div>
          ))
        )}
      </div>
    </Dialog>
  )
}
