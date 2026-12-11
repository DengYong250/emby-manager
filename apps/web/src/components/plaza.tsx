import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api, ApiError, type MovieItem, type RequestEvent, type RequestRow } from '../api'
import { Avatar } from './Avatar'
import { Icon } from './Icon'
import { SegmentIcon } from './SegmentIcon'
import { SelectPicker } from './SelectPicker'
import './request-panels.css'

export type StatusKey = '' | 'pending' | 'done' | 'dropped'
export type SortKey = 'newest' | 'updated' | 'oldest' | 'updated-oldest'

export const STATUS_LABEL: Record<string, string> = {
  pending: '待处理',
  done: '已入库',
  dropped: '已放弃',
}

const UPDATE_STATUSES = [
  { value: 'pending', label: STATUS_LABEL.pending },
  { value: 'done', label: STATUS_LABEL.done },
  { value: 'dropped', label: STATUS_LABEL.dropped },
] as const

export const TABS = [
  { key: '', label: '全部求片', icon: 'requests', tone: 'sky' },
  { key: 'pending', label: '待处理', icon: 'clock', tone: 'amber' },
  { key: 'done', label: '已入库', icon: 'check', tone: 'emerald' },
  { key: 'dropped', label: '已放弃', icon: 'circleHelp', tone: 'rose' },
] as const

export const KINDS = [
  { key: '', label: '全部', icon: 'stack', tone: 'sky' },
  { key: 'movie', label: '电影', icon: 'film', tone: 'amber' },
  { key: 'series', label: '剧集', icon: 'tv', tone: 'sky' },
] as const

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
  const field = sort === 'updated' || sort === 'updated-oldest' ? 'updatedAt' : 'createdAt'
  const direction = sort === 'oldest' || sort === 'updated-oldest' ? 1 : -1
  const time = (row: RequestRow) => timeValue(row[field] || row.createdAt)
  return [...list].sort((a, b) => direction * (time(a) - time(b)))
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

const STATUS_ICON = { pending: 'clock', done: 'check', dropped: 'circleHelp' } as const

function statusTone(status: string | null): RequestRow['status'] {
  return status === 'done' || status === 'dropped' ? status : 'pending'
}

export function StatusBadge({ status, withIcon = false }: { status: string; withIcon?: boolean }) {
  const tone = statusTone(status)
  return (
    <span className={'status-badge ' + tone}>
      {withIcon ? <Icon name={STATUS_ICON[tone]} size={13} /> : <i aria-hidden="true" />}
      {statusLabel(tone)}
    </span>
  )
}

export function StatusFilter({
  value,
  onChange,
  counts,
  total,
  compact = false,
}: {
  value: StatusKey
  onChange: (v: StatusKey) => void
  counts: Record<string, number>
  total: number
  compact?: boolean
}) {
  const num = (k: StatusKey) => (k ? counts[k] || 0 : total)
  return (
    <div className="segments status-tabs" role="group" aria-label="按求片状态筛选">
      {TABS.map((t) => (
        <button
          key={t.key || 'all'}
          type="button"
          className={'segment-option status-tab' + (value === t.key ? ' active' : '')}
          data-status={t.key || 'all'}
          aria-pressed={value === t.key}
          onClick={() => onChange(t.key)}
        >
          <SegmentIcon name={t.icon} tone={t.tone} />
          {compact && !t.key ? '全部' : t.label}
          {!compact && <span className="tab-count num">{num(t.key)}</span>}
        </button>
      ))}
    </div>
  )
}

type KindFilterProps = {
  kind: '' | 'movie' | 'series'
  onKind: (v: '' | 'movie' | 'series') => void
}

type KindSortProps = KindFilterProps & {
  sort: SortKey
  onSort: (v: SortKey) => void
}

function KindFilter({ kind, onKind }: KindFilterProps) {
  return (
    <div className="segments kind-group" role="group" aria-label="按影视类型筛选">
      {KINDS.map((k) => (
        <button
          key={k.key || 'all'}
          type="button"
          className="segment-option"
          aria-pressed={kind === k.key}
          onClick={() => onKind(k.key)}
        >
          <SegmentIcon name={k.icon} tone={k.tone} />
          {k.label}
        </button>
      ))}
    </div>
  )
}

export function KindSort({ kind, onKind, sort, onSort }: KindSortProps) {
  const options = SORTS.map((option) => ({ value: option.key, label: option.label }))
  // Keep the existing desktop choices, while representing a selection made on mobile after resizing.
  if (sort === 'updated-oldest') options.push({ value: sort, label: '最早更新' })
  return (
    <div className="filter-controls">
      <KindFilter kind={kind} onKind={onKind} />
      <SelectPicker className="sort-box" label="求片排序" value={sort} onChange={onSort} align="end"
        leading={<Icon name="sort" size={15} />} options={options} />
    </div>
  )
}

const ORDER_FIELDS = [
  { value: 'created', label: '提交日期' },
  { value: 'updated', label: '更新日期' },
] as const

export function MobileKindSort({ kind, onKind, sort, onSort }: KindSortProps) {
  type Field = typeof ORDER_FIELDS[number]['value']
  const ascending = sort === 'oldest' || sort === 'updated-oldest'
  const field: Field = sort === 'updated' || sort === 'updated-oldest' ? 'updated' : 'created'
  const changeOrder = (next: Field, asc: boolean) => onSort(next === 'updated'
    ? (asc ? 'updated-oldest' : 'updated')
    : (asc ? 'oldest' : 'newest'))
  return (
    <div className="request-mobile-order">
      <KindFilter kind={kind} onKind={onKind} />
      <SelectPicker label="求片排序字段" value={field} options={ORDER_FIELDS}
        onChange={(next) => changeOrder(next, ascending)} />
      <button type="button" className="btn btn-ghost request-sort-direction"
        aria-label={ascending ? '当前升序，切换为降序' : '当前降序，切换为升序'}
        onClick={() => changeOrder(field, !ascending)}>
        <Icon name="sort" size={14} />{ascending ? '升序' : '降序'}
      </button>
    </div>
  )
}

export function RequestPager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  if (pages <= 1) return null
  return (
    <nav className="pager request-pager" aria-label="求片分页">
      <button type="button" className="btn btn-ghost btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>上一页</button>
      <span className="num" aria-live="polite">{page} / {pages}</span>
      <button type="button" className="btn btn-ghost btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>下一页</button>
    </nav>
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

export function AddRequestButton({ onClick, compact = false, shortcut = true }: {
  onClick: () => void
  compact?: boolean
  shortcut?: boolean
}) {
  return (
    <button
      type="button"
      className="btn add-request"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-keyshortcuts={shortcut ? 'Control+K Meta+K' : undefined}
      title={shortcut ? '在 TMDB 搜片并添加求片（Ctrl + K）' : '在 TMDB 搜片并添加求片'}
    >
      <Icon name="plus" size={17} />
      {compact ? '求片' : '添加求片'}
    </button>
  )
}

function Cover({ row, size }: { row: RequestRow; size?: 'object' }) {
  const cls = size === 'object' ? 'object-cover' : 'card-cover'
  const [failed, setFailed] = useState<string | null>(null)
  if (row.poster && row.poster !== failed) {
    return (
      <img
        className={cls}
        src={row.poster}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(row.poster)}
      />
    )
  }
  return (
    <span className={cls + ' blank'} aria-hidden="true">
      <Icon name={row.kind === 'series' ? 'tv' : 'film'} size={size === 'object' ? 18 : 26} />
    </span>
  )
}

export function TmdbChip({ movieKey, pill = false }: { movieKey: string | null; pill?: boolean }) {
  const id = tmdbOf(movieKey)
  if (!id) return null
  return (
    <a
      className={'catalog-id' + (pill ? ' catalog-pill' : '')}
      href={tmdbUrl(movieKey) || '#'}
      target="_blank"
      rel="noopener noreferrer"
      title={'在 TMDB 打开 ' + movieKey}
      aria-label={'在 TMDB 打开 #' + id.id + '（新窗口）'}
    >
      <span>TMDB</span>
      <span className="catalog-id-num">{pill ? id.id : '#' + id.id}</span>
      <Icon name="external" size={10} />
    </a>
  )
}

function WantCount({ count }: { count: number }) {
  return <span className="want-count" title={count + ' 人想看'}><Icon name="users" size={14} /><strong>{count}</strong> 人想看</span>
}

const requestCardDate = new Intl.DateTimeFormat('sv-SE', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function cardTime(iso: string): string {
  const time = timeValue(iso)
  return time ? requestCardDate.format(time) : '—'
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
  const pending = row.status === 'pending'
  const at = row.updatedAt || row.createdAt
  const updated = cardTime(at)
  const submitted = cardTime(row.createdAt)
  const status = statusLabel(row.status)
  return (
    <article className="movie-card">
      <div className="card-main">
        <button type="button" className="card-art" onClick={onOpen} aria-haspopup="dialog"
          aria-label={'查看《' + row.title + '》详情，' + kindLabel(row.kind) + '，' + status}>
          <Cover row={row} />
          <span className="card-tags" aria-hidden="true">
            <span className="card-status" data-status={row.status}>{status}</span>
            <span className="card-kind">{row.kind === 'series' ? 'TV' : 'MOVIE'}</span>
          </span>
        </button>
        <div className="card-copy">
          <h2>
            <button type="button" className="title-button" title={row.title} onClick={onOpen} aria-haspopup="dialog">
              {row.title}
            </button>
            {row.year && <span className="card-year">({row.year})</span>}
          </h2>
          <div className="card-chips">
            <WantCount count={row.supporters} />
            <TmdbChip movieKey={row.movieKey} pill />
            {admin && row.nudges > 0 && <span className="card-nudges"><Icon name="bell" size={13} />{row.nudges} 人催促</span>}
          </div>
          <div className="card-tools">
            <time dateTime={at} data-duplicate={updated === submitted || undefined}
              title={(row.updatedAt ? '最近更新：' : '提交时间：') + when(at)}>{updated}</time>
            <div className="card-actions" role="group" aria-label="求片操作">
              {!admin && onSupport && <button type="button" className={'btn support-btn' + (row.mineSupport ? ' sent' : '')}
                disabled={!pending || row.mineSupport || busy} aria-busy={busy || undefined}
                title={!pending ? '这条求片已经结束了' : row.mineSupport ? '你已经在同求名单里' : '把我计入想看人数'}
                onClick={() => onSupport(row)}>
                {row.mineSupport ? '已同求' : '同求'}
              </button>}
              <button type="button" className="btn progress-btn" onClick={onOpen} aria-haspopup="dialog"
                aria-label={admin ? '处理《' + row.title + '》' : '查看《' + row.title + '》的处理进度'}>
                {admin ? '处理' : '进度'}
              </button>
            </div>
          </div>
        </div>
      </div>
      <footer className="card-footer">
        <div className="requester">
          <Avatar name={row.requester} avatar={row.requesterAvatar} fallback="匿名" />
          <span className="requester-name" title={row.requester || ''}>{row.requester || '匿名'}</span>
          <time dateTime={row.createdAt} title={when(row.createdAt)}>{submitted}</time>
        </div>
      </footer>
    </article>
  )
}

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide,
  variant,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
  variant?: 'progress'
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
      <div className={'modal plaza-dialog' + (wide ? ' wide' : '') + (variant === 'progress' ? ' request-progress' : '')} role="dialog" aria-modal="true" aria-label={title}>
        <header className="dialog-head">
          <h3>
            {variant === 'progress' && <span className="request-progress-icon"><Icon name="clock" size={17} /></span>}
            {title}
          </h3>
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

function RequestHistory({ status, events, loading, failed, replyEventId }: {
  status: RequestRow['status']; events: RequestEvent[]; loading: boolean; failed: boolean; replyEventId?: number
}) {
  return (
    <section className="request-panel request-history" aria-label="处理记录">
      <header className="request-panel-head">
        <h4><Icon name="navHistory" size={15} />处理记录</h4>
        {events.length > 0 && <span className="history-count num">{events.length} 条</span>}
      </header>
      {loading && events.length === 0 ? (
        <>
          <span className="sr-only" role="status">正在加载处理记录</span>
          <ol className="history-list history-placeholder" aria-hidden="true">
            {[0, 1].map((index) => (
              <li className="request-event" key={index}>
                <span className="request-event-icon skeleton" />
                <div className="request-event-copy event-row">
                  <span className="skeleton skeleton-line sk-event-title" />
                  <span className="skeleton skeleton-line sk-event-date" />
                </div>
              </li>
            ))}
          </ol>
        </>
      ) : events.length === 0 ? (
        <p className="history-empty" role="status">
          {failed ? '暂时无法读取处理记录。' : '还没有处理记录。'}
        </p>
      ) : (
        <ol className="history-list" role="list">
          {events.map((event, i) => {
            const tone = statusTone(event.status || status)
            const created = event.kind === 'create'
            const nudged = event.kind === 'nudge'
            const title = created ? '已提交求片' : nudged ? '催了一下' : '更新为「' + statusLabel(tone) + '」'
            return (
              <li key={event.id} className="request-event" data-latest={i === 0 || undefined} data-tone={created ? 'created' : nudged ? 'pending' : tone}>
                <span className="request-event-icon"><Icon name={created ? 'ticket' : nudged ? 'bell' : STATUS_ICON[tone]} size={14} /></span>
                <div className="request-event-copy">
                  <div className="event-row">
                    <strong>{title}</strong>
                    <time dateTime={event.created_at}>{when(event.created_at)}</time>
                  </div>
                  {event.kind === 'status' && event.message && event.id !== replyEventId && <p dir="auto">{event.message}</p>}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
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
  const reply = !admin ? row.adminNote : null
  const latestUpdate = reply ? events.find((event) => event.kind === 'status') : undefined
  const replyEventId = latestUpdate?.message === reply ? latestUpdate?.id : undefined
  const updatedAt = row.updatedAt || row.createdAt

  return (
    <Dialog
      title={admin ? '处理求片' : '求片进度'}
      variant="progress"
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
      {loadError && <div className="alert alert-error" role="alert">{loadError}</div>}
      <section className="request-panel request-summary" aria-label="求片信息">
        <div className="detail-head">
          <Cover row={row} size="object" />
          <div className="detail-title">
            <h4>{row.title}</h4>
            {row.original && row.original !== row.title && <p className="detail-original" dir="auto">{row.original}</p>}
            <div className="detail-badges">
              <span className="detail-meta">{kindLabel(row.kind)} · {row.year || '年份未知'}</span>
              <StatusBadge status={row.status} withIcon />
            </div>
            <div className="detail-badges">
              <WantCount count={row.supporters} />
              <TmdbChip movieKey={row.movieKey} />
            </div>
          </div>
        </div>
        <dl className="detail-facts">
          <div><dt>求片人</dt><dd>{row.requester || '匿名'}</dd></div>
          <div><dt>提交时间</dt><dd><time dateTime={row.createdAt}>{when(row.createdAt)}</time></dd></div>
          <div><dt>最近更新</dt><dd><time dateTime={updatedAt}>{when(updatedAt)}</time></dd></div>
          <div><dt>催促</dt><dd>{row.nudges} 次</dd></div>
        </dl>
      </section>

      {(row.note || reply) && <section className="request-panel detail-notes" aria-label="求片说明">
        {row.note && <div className="detail-note">
          <h4><Icon name="comment" size={15} />求片备注</h4>
          <p dir="auto">{row.note}</p>
        </div>}
        {reply && <div className="detail-note is-reply">
          <h4><Icon name="shield" size={15} />管理员回复</h4>
          <p dir="auto">{reply}</p>
        </div>}
      </section>}

      {admin && (
        <section className="request-panel plaza-editor" aria-label="更新进度">
          <header className="request-panel-head"><h4><Icon name="settings" size={15} />更新进度</h4></header>
          <div className="plaza-editor-row">
            <div className="field">
              <span>处理状态</span>
              <SelectPicker label="处理状态" value={status} disabled={loading || saving} options={UPDATE_STATUSES} onChange={setStatus} />
            </div>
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

      <RequestHistory status={row.status} events={events} loading={loading} failed={Boolean(loadError)} replyEventId={replyEventId} />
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

      {searching && <span className="sr-only" role="status">正在加载搜索结果</span>}
      <div className="add-results" aria-busy={searching}>
        {searching ? [0, 1, 2].map((index) => (
          <div className="add-row add-placeholder" aria-hidden="true" key={index}>
            <span className="skeleton add-poster" />
            <div className="add-copy">
              <span className="skeleton skeleton-line sk-add-title" />
              <span className="skeleton skeleton-line sk-add-meta" />
            </div>
            <span className="skeleton sk-small-control" />
          </div>
        )) : items === null ? (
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
