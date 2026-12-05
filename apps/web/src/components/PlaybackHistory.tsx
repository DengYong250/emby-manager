import { useState, type ReactNode } from 'react'
import { Icon } from './Icon'
import { SearchField } from './plaza'

export interface HistoryItem {
  key: string
  title: string
  episode: string | null
  name: string | null
  type: string | null
  poster: string | null
  plays: number
  lastAt: string
  positionSec: number
  runtimeSec: number | null
  percent: number | null
  status: 'done' | 'watching'
  player: string | null
}

type HistoryTab = 'all' | 'playing' | HistoryItem['status']

const TAB_LABELS: Record<HistoryTab, string> = {
  all: '全部记录', playing: '正在播放', watching: '未看完', done: '已看完',
}

function playbackDate(iso: string): Date {
  return new Date(iso.includes('T') || iso.endsWith('Z') ? iso : iso.replace(' ', 'T') + 'Z')
}

export function historyTime(iso: string, relative = false): string {
  const d = playbackDate(iso)
  if (Number.isNaN(d.getTime())) return '—'
  if (relative) {
    const diff = Date.now() - d.getTime()
    if (diff < 60_000) return '刚刚'
    if (diff < 3600_000) return Math.floor(diff / 60_000) + ' 分钟前'
    if (diff < 86400_000) return Math.floor(diff / 3600_000) + ' 小时前'
  }
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function clock(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds || 0))
  const h = Math.floor(t / 3600)
  const m = Math.floor(t / 60) % 60
  const s = String(t % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export function HistoryCard({ item, playing, viewer, viewerCount, action }: {
  item: HistoryItem
  playing?: boolean
  viewer?: string
  viewerCount?: number
  action?: ReactNode
}) {
  const [failedPoster, setFailedPoster] = useState<string | null>(null)
  const title = item.title + (item.episode ? ' · ' + item.episode : '')
  const subtitle = [item.name !== item.title && item.name, viewer, item.player || '未知播放器'].filter(Boolean).join(' · ')
  const percent = item.percent === null ? null : Math.max(0, Math.min(100, item.percent))
  const status = playing ? '播放中' : TAB_LABELS[item.status]
  const tagClass = playing ? 'tag tag-ok' : item.status === 'done' ? 'tag' : 'tag tag-warn'
  const date = playbackDate(item.lastAt)

  return (
    <article className="history-card">
      {item.poster && item.poster !== failedPoster ? (
        <img className="history-poster" src={item.poster} alt="" loading="lazy" decoding="async" onError={() => setFailedPoster(item.poster)} />
      ) : (
        <div className="history-poster blank" aria-hidden="true"><Icon name="film" size={18} /></div>
      )}
      <div className="history-main">
        <div className="history-title" title={title}>
          {item.title}{item.episode && <span className="history-ep"> · {item.episode}</span>}
        </div>
        <div className="history-sub" title={subtitle}>{subtitle}</div>
        {percent !== null && (
          <div className="watch-bar history-bar" role="progressbar" aria-label="播放进度" aria-valuenow={percent}>
            <i style={{ width: `${percent}%` }} />
          </div>
        )}
        <div className="history-progress num">
          {item.runtimeSec ? `${clock(item.positionSec)} / ${clock(item.runtimeSec)}` : `看到 ${clock(item.positionSec)}`}
        </div>
      </div>
      <div className="history-side">
        <div className="play-side-meta">
          <span className={tagClass}>{status}</span>
          <time className="tiny muted" dateTime={Number.isNaN(date.getTime()) ? undefined : date.toISOString()} title={historyTime(item.lastAt)}>{historyTime(item.lastAt, true)}</time>
          <span className="tiny muted">看过 {item.plays} 次{viewerCount && viewerCount > 1 ? ` · ${viewerCount} 人` : ''}</span>
        </div>
        {action}
      </div>
    </article>
  )
}

export function HistoryToolbar<T extends HistoryTab>({ tabs, tab, counts, onTab, query, onQuery, placeholder, onRefresh, refreshing, refreshDisabled, children }: {
  tabs: readonly T[]
  tab: T
  counts: Record<T, number>
  onTab: (tab: T) => void
  query: string
  onQuery: (query: string) => void
  placeholder: string
  onRefresh: () => void
  refreshing: boolean
  refreshDisabled?: boolean
  children?: ReactNode
}) {
  return (
    <div className="board-tools plaza-filters" role="group" aria-label="播放记录筛选">
      <div className="status-tabs" role="group" aria-label="按播放状态筛选">
        {tabs.map((key) => (
          <button key={key} type="button" className={'status-tab' + (tab === key ? ' active' : '')} data-status={key}
            aria-pressed={tab === key} onClick={() => onTab(key)}>
            {key !== 'all' && <i aria-hidden="true" />}
            {TAB_LABELS[key]}
            <span className="tab-count num">{counts[key]}</span>
          </button>
        ))}
      </div>
      <label className="select-fallback plaza-status-select">
        <span className="sr-only">按播放状态筛选</span>
        <select value={tab} onChange={(e) => { const next = tabs.find((key) => key === e.currentTarget.value); if (next) onTab(next) }}>
          {tabs.map((key) => <option key={key} value={key}>{TAB_LABELS[key]}（{counts[key]}）</option>)}
        </select>
      </label>
      {children}
      <div className="plaza-filters-search">
        <SearchField value={query} onChange={onQuery} placeholder={placeholder} label="搜索播放记录" />
        <button className="btn btn-ghost btn-sm" type="button" onClick={onRefresh} disabled={refreshing || refreshDisabled}>
          {refreshing ? '读取中…' : '刷新'}
        </button>
      </div>
    </div>
  )
}
