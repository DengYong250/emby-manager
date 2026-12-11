import { useEffect, useState, type ReactNode } from 'react'
import { copyText } from '../clipboard'
import { Icon } from './Icon'
import { SearchField } from './plaza'
import { SegmentIcon, type SegmentTone } from './SegmentIcon'
import './playback-history.css'

export interface HistoryItem {
  key: string
  recordId: number
  title: string
  episode: string | null
  name: string | null
  type: string | null
  season: number | null
  canGroupSeries: boolean
  user?: string | null
  poster: string | null
  tmdbId: string | null
  lastAt: string
  positionSec: number
  runtimeSec: number | null
  percent: number | null
  status: 'done' | 'watching'
  player: string | null
}

type HistoryFilter = { label: string; icon: string; tone: SegmentTone; pressed: boolean; onClick: () => void; title?: string }

const recordDate = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

export function isSeries(item: HistoryItem): boolean {
  return Boolean(item.episode) || item.type === 'Episode' || item.type === 'Series'
}

export function isMovie(item: HistoryItem): boolean {
  return !item.episode && (!item.type || item.type === 'Movie' || item.type === 'Film')
}

export function useHistoryFilters<T extends HistoryItem>(items: readonly T[] | undefined) {
  const [status, setStatus] = useState<'all' | HistoryItem['status']>('all')
  const [kind, setKind] = useState<'all' | 'series' | 'movie'>('all')
  const [query, setQuery] = useState('')
  const keyword = query.trim().toLowerCase()
  const rows = (items ?? []).filter((item) =>
    (kind === 'all' || (kind === 'movie' ? isMovie(item) : isSeries(item))) &&
    (status === 'all' || item.status === status) &&
    (!keyword || [item.user, item.title, item.name, item.episode, item.tmdbId].join(' ').toLowerCase().includes(keyword)),
  )
  function resetTabs() { setKind('all'); setStatus('all') }
  const filters: HistoryFilter[] = [
    { label: '全部', icon: 'stack', tone: 'sky', pressed: kind === 'all' && status === 'all', onClick: resetTabs },
    { label: '电视剧', icon: 'tv', tone: 'sky', pressed: kind === 'series', onClick: () => setKind((v) => v === 'series' ? 'all' : 'series') },
    { label: '电影', icon: 'film', tone: 'amber', pressed: kind === 'movie', onClick: () => setKind((v) => v === 'movie' ? 'all' : 'movie') },
    { label: '播放中', icon: 'circlePlay', tone: 'amber', pressed: status === 'watching', title: '未播完的记录', onClick: () => setStatus((v) => v === 'watching' ? 'all' : 'watching') },
    { label: '已播完', icon: 'check', tone: 'emerald', pressed: status === 'done', onClick: () => setStatus((v) => v === 'done' ? 'all' : 'done') },
  ]
  return {
    rows, filters, query, setQuery, filtered: Boolean(keyword) || status !== 'all' || kind !== 'all',
    reset: () => { setQuery(''); resetTabs() },
  }
}

function playbackDate(iso: string): Date {
  return new Date(iso.includes('T') || iso.endsWith('Z') ? iso : iso.replace(' ', 'T') + 'Z')
}

export function historyTime(iso: string): string {
  const date = playbackDate(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) + ' ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function historyClock(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds || 0))
  const h = Math.floor(t / 3600)
  const m = String(Math.floor(t / 60) % 60).padStart(2, '0')
  const s = String(t % 60).padStart(2, '0')
  return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`
}

export function HistoryView({ title, count, total, summary, filters, query, onQuery, placeholder, filtered, onReset,
  refreshing, refreshDisabled, onRefresh, error, notice, tools, emptyHint, children }: {
  title: string
  count: number
  total: number | null
  summary?: Array<{ label: string; value: ReactNode }>
  filters: HistoryFilter[]
  query: string
  onQuery: (value: string) => void
  placeholder: string
  filtered: boolean
  onReset: () => void
  refreshing: boolean
  refreshDisabled?: boolean
  onRefresh: () => void
  error: string
  notice?: string
  tools?: ReactNode
  emptyHint: string
  children: ReactNode
}) {
  const countLabel = total === null ? '—' : !filtered && total > 0 ? `${count} / ${total}` : count
  const badge = <span role="status">{countLabel}<span className="sr-only"> 条记录</span></span>
  const busy = refreshing || refreshDisabled
  const loading = total === null && refreshing

  return (
    <div className="page playback-history">
      <header className="record-heading">
        <span className="record-heading-icon"><Icon name="circlePlay" size={20} /></span>
        <div className="record-heading-title">
          <h1>{title}</h1>
          {summary?.length ? (
            <details className="record-totals">
              <summary className="record-count num" title="查看累计统计">{badge}</summary>
              <dl className="record-summary num">
                {summary.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
              </dl>
            </details>
          ) : <span className="record-count num">{badge}</span>}
        </div>
        <button className="record-button record-refresh" type="button" onClick={onRefresh} disabled={busy} aria-busy={refreshing && !loading}>
          <Icon name="refresh" size={14} />刷新
        </button>
      </header>

      <div className="record-tools">
        <div className="segments record-segments" role="group" aria-label={`筛选${title}`}>
          {filters.map(({ label, icon, tone, pressed, title: hint, onClick }) => (
            <button key={label} className="segment-option" type="button" aria-pressed={pressed} title={hint} onClick={onClick}>
              <SegmentIcon name={icon} tone={tone} />{label}
            </button>
          ))}
        </div>
        <div className="record-tools-right" data-has-extra={tools ? '' : undefined}>
          <SearchField value={query} onChange={onQuery} placeholder={placeholder} label={`搜索${title}`} />
          {tools}
        </div>
      </div>

      {notice && <p className="record-notice" role="status">{notice}</p>}
      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {total === null ? (
        loading && <HistorySkeleton />
      ) : count === 0 ? (
        <section className="record-empty" aria-labelledby="record-empty-title">
          <span className="record-empty-icon"><Icon name="navFilm" size={28} /></span>
          <h2 id="record-empty-title">{filtered ? `未找到符合条件的${title}` : `暂无${title}`}</h2>
          <p>{filtered ? '换个关键词，或重置筛选。' : emptyHint}</p>
          <button className="btn btn-sm" type="button" disabled={busy} onClick={filtered ? onReset : onRefresh}>
            <Icon name={filtered ? 'close' : 'refresh'} size={14} />{filtered ? '重置筛选' : '刷新记录'}
          </button>
        </section>
      ) : <div className="record-list" aria-busy={refreshing}>{children}</div>}
    </div>
  )
}

function HistorySkeleton() {
  return <>
    <span className="sr-only" role="status">正在加载观影记录</span>
    <div className="record-list record-skeleton" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div className="record-card" data-has-action="" key={i}>
          <div className="record-cover skeleton" />
          <div className="record-body">
            <div className="record-card-heading">
              <span className="skeleton skeleton-line record-placeholder-title" />
              <span className="skeleton skeleton-line record-placeholder-chip" />
              <span className="skeleton skeleton-line record-placeholder-chip" />
              <span className="skeleton skeleton-line record-placeholder-date" />
            </div>
            <div className="record-meta">
              {[0, 1, 2, 3].map((j) => <span className="skeleton skeleton-line record-placeholder-chip" key={j} />)}
            </div>
          </div>
          <div className="record-actions">
            <div className="record-action-stack">
              <span className="skeleton record-placeholder-action" />
              <span className="skeleton record-placeholder-action" />
            </div>
          </div>
        </div>
      ))}
    </div>
  </>
}

function HistoryPoster({ poster, tv }: { poster: string | null; tv: boolean }) {
  const [failedPoster, setFailedPoster] = useState<string | null>(null)
  return poster && poster !== failedPoster ? (
    <img className="record-art" src={poster} alt="" loading="lazy" decoding="async" onError={() => setFailedPoster(poster)} />
  ) : (
    <div className="record-art blank" aria-hidden="true"><Icon name={tv ? 'tv' : 'film'} size={24} /></div>
  )
}

function TmdbCopy({ id }: { id: string }) {
  const [feedback, setFeedback] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(null), 2200)
    return () => window.clearTimeout(timer)
  }, [feedback])

  const label = `复制 TMDB 编号 ${id}`
  const message = feedback === 'copied' ? '已复制 TMDB 编号' : feedback === 'failed' ? '复制失败，请手动复制编号' : ''
  return (
    <>
      <button type="button" className="record-chip record-tmdb num" data-copy-state={feedback ?? undefined}
        title={message || label} aria-label={label} onClick={async () => setFeedback(await copyText(id) ? 'copied' : 'failed')}>
        TMDB: <span>{id}</span><Icon name={feedback === 'copied' ? 'check' : feedback === 'failed' ? 'close' : 'copy'} size={12} />
      </button>
      <span className="sr-only" role="status">{message}</span>
    </>
  )
}

export function HistoryCard({ item, viewer, action }: {
  item: HistoryItem
  viewer?: string
  action?: ReactNode
}) {
  const tv = isSeries(item)
  const movie = isMovie(item)
  const done = item.status === 'done'
  const measured = item.runtimeSec && item.runtimeSec > 0 ? item.positionSec / item.runtimeSec * 100 : item.percent
  const percent = measured != null && Number.isFinite(measured) ? Math.max(0, Math.min(100, measured)) : null
  const position = historyClock(item.positionSec)
  const runtime = item.runtimeSec ? historyClock(item.runtimeSec) : null
  const date = playbackDate(item.lastAt)
  const validDate = !Number.isNaN(date.getTime())

  return (
    <article className="record-card" data-status={item.status} data-has-action={action ? '' : undefined}>
      <div className="record-cover">
        <HistoryPoster poster={item.poster} tv={tv} />
        {percent !== null && <span className="record-cover-track" aria-hidden="true"><i style={{ width: `${percent}%` }} /></span>}
      </div>
      <div className="record-body">
        <div className="record-card-heading">
          <h2>{item.title}</h2>
          <span className="record-chip" data-tone={tv ? 'sky' : movie ? 'amber' : undefined}>
            <Icon name={tv ? 'tv' : 'film'} size={12} />{tv ? '电视剧' : movie ? '电影' : '视频'}
          </span>
          {item.episode && <span className="record-chip num">{item.episode}</span>}
          <span className="record-chip" data-tone={done ? 'green' : undefined}>
            <Icon name={done ? 'check' : 'circlePlay'} size={12} />
            {done ? '已播完' : percent === null ? '观看中' : `观看中 (${Math.round(percent)}%)`}
          </span>
          <time className="record-time num" dateTime={validDate ? date.toISOString() : undefined}>
            <Icon name="clock" size={14} /> {validDate ? recordDate.format(date) : '—'}
          </time>
        </div>
        {item.name && item.name !== item.title && <p className="record-episode">{item.name}</p>}
        <div className="record-progress num">
          <div className="record-duration">
            <span>{runtime ? <><b>{position}</b> / {runtime}</> : <>看到 <b>{position}</b></>}</span>
            {percent !== null && <strong>{percent.toFixed(1)}%</strong>}
          </div>
          {percent !== null && <div className="record-track" role="progressbar" aria-label="播放进度" aria-valuenow={percent}>
            <i style={{ width: `${percent}%` }} />
          </div>}
        </div>
        <div className="record-meta">
          {viewer && <span className="record-chip" title={`观看用户：${viewer}`}>
            <Icon name="user" size={12} /><span>{viewer}</span>
          </span>}
          {item.tmdbId && <TmdbCopy key={item.tmdbId} id={item.tmdbId} />}
          <span className="record-chip" title={item.player || undefined}><Icon name="tv" size={12} /><span>{item.player || '未知播放器'}</span></span>
        </div>
      </div>
      {action && <div className="record-actions">{action}</div>}
    </article>
  )
}
