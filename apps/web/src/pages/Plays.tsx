import { useEffect, useMemo, useState } from 'react'
import { api, ApiError } from '../api'
import { Icon } from '../components/Icon'
import { EmptyState } from '../components/EmptyState'
import { SearchField } from '../components/plaza'

interface PlayItem {
  key: string
  itemId: string | null
  title: string
  episode: string | null
  name: string | null
  type: string | null
  poster: string | null
  plays: number
  users: number
  user: string | null
  lastAt: string
  positionSec: number
  runtimeSec: number | null
  percent: number | null
  playing: boolean
  player: string | null
  status: 'done' | 'watching'
}

interface PlaysData {
  items: PlayItem[]
  stats: { plays: number; people: number; hours: number }
}

function when(iso: string): string {
  const d = new Date(iso.includes('Z') || iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z')
  if (Number.isNaN(d.getTime())) return '—'
  const diff = Date.now() - d.getTime()
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return Math.floor(diff / 60_000) + ' 分钟前'
  if (diff < 86400_000) return Math.floor(diff / 3600_000) + ' 小时前'
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function clock(sec: number): string {
  if (!sec || sec <= 0) return '0:00'
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = Math.floor(sec % 60)
  if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0')
  return m + ':' + String(s).padStart(2, '0')
}

const TABS: Array<{ key: 'all' | 'playing' | 'watching' | 'done'; label: string }> = [
  { key: 'all', label: '全部记录' },
  { key: 'playing', label: '正在播放' },
  { key: 'watching', label: '未看完' },
  { key: 'done', label: '已看完' },
]

export default function Plays() {
  const [data, setData] = useState<PlaysData | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<'all' | 'playing' | 'watching' | 'done'>('all')

  async function load() {
    try {
      setData(await api<PlaysData>('/api/admin/plays?limit=500'))
      setError('')
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
    }
  }

  useEffect(() => { load() }, [])

  const items = data?.items || []
  const counts = useMemo(
    () => ({
      all: items.length,
      playing: items.filter((r) => r.playing).length,
      watching: items.filter((r) => !r.playing && r.status !== 'done').length,
      done: items.filter((r) => !r.playing && r.status === 'done').length,
    }),
    [items],
  )

  const rows = items.filter((r) => {
    if (tab === 'playing' && !r.playing) return false
    if (tab === 'watching' && (r.playing || r.status === 'done')) return false
    if (tab === 'done' && (r.playing || r.status !== 'done')) return false
    if (!query) return true
    const q = query.toLowerCase()
    return (
      (r.user || '').toLowerCase().includes(q) ||
      r.title.toLowerCase().includes(q) ||
      (r.name || '').toLowerCase().includes(q)
    )
  })

  return (
    <div className="page plaza-page">
      <div className="stat-band cols-4">
        <div className="stat stat-ico">
          <div className="stat-ico-tile"><Icon name="plays" /></div>
          <div>
            <div className="stat-k">近 7 天播放</div>
            <div className="stat-v num">{data ? data.stats.plays : '—'}<span className="stat-u">次</span></div>
          </div>
        </div>
        <div className="stat stat-ico">
          <div className="stat-ico-tile"><Icon name="users" /></div>
          <div>
            <div className="stat-k">观看人数</div>
            <div className="stat-v num">{data ? data.stats.people : '—'}<span className="stat-u">人</span></div>
          </div>
        </div>
        <div className="stat stat-ico">
          <div className="stat-ico-tile"><Icon name="clock" /></div>
          <div>
            <div className="stat-k">累计时长</div>
            <div className="stat-v num">{data ? data.stats.hours : '—'}<span className="stat-u">小时</span></div>
          </div>
        </div>
        <div className="stat stat-ico">
          <div className="stat-ico-tile"><Icon name="tv" /></div>
          <div>
            <div className="stat-k">正在播放</div>
            <div className="stat-v num">{counts.playing}<span className="stat-u">路</span></div>
          </div>
        </div>
      </div>

      <div className="board-tools plaza-filters" aria-label="播放记录筛选">
        <div className="status-tabs" role="group" aria-label="按播放状态筛选">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={'status-tab' + (tab === t.key ? ' active' : '')}
              aria-pressed={tab === t.key}
              onClick={() => setTab(t.key)}
            >
              {t.key !== 'all' && <i aria-hidden="true" />}
              {t.label}
              <span className="tab-count num">{counts[t.key]}</span>
            </button>
          ))}
        </div>
        <label className="select-fallback plaza-status-select">
          <span className="sr-only">按播放状态筛选</span>
          <select value={tab} aria-label="按播放状态筛选" onChange={(e) => setTab(e.target.value as typeof tab)}>
            {TABS.map((t) => (
              <option key={t.key} value={t.key}>{t.label}（{counts[t.key]}）</option>
            ))}
          </select>
        </label>
        <div className="plaza-filters-search">
          <SearchField value={query} onChange={setQuery} placeholder="搜索成员或片名" label="搜索播放记录" />
          <button className="btn btn-ghost btn-sm" onClick={load}>刷新</button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {!data ? (
        <div className="empty">正在读取记录…</div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon="plays"
          title={query || tab !== 'all' ? '没有符合条件的记录' : '还没有播放记录'}
          hint={query || tab !== 'all' ? '换个关键词，或切回全部记录。' : '有人在 Emby 里开始播放后，这里就会亮起来。'}
        >
          {(query || tab !== 'all') && (
            <button className="btn btn-ghost btn-sm" onClick={() => { setQuery(''); setTab('all') }}>清除筛选</button>
          )}
        </EmptyState>
      ) : (
        <div className="history-cards">
          {rows.map((r) => (
            <article className="history-card" key={r.key}>
              {r.poster ? (
                <img className="history-poster" src={r.poster} alt="" loading="lazy" />
              ) : (
                <div className="history-poster blank" />
              )}
              <div className="history-main">
                <div className="history-title">
                  {r.title}
                  {r.episode && <span className="history-ep"> · {r.episode}</span>}
                </div>
                <div className="history-sub">
                  {r.name && r.name !== r.title ? r.name + ' · ' : ''}
                  {r.user || '—'} · {r.player || '未知播放器'}
                </div>
                {r.percent !== null && (
                  <div className="watch-bar history-bar">
                    <i style={{ width: r.percent + '%' }} />
                  </div>
                )}
                <div className="history-progress num">
                  {r.runtimeSec ? `${clock(r.positionSec)} / ${clock(r.runtimeSec)}` : `看到 ${clock(r.positionSec)}`}
                </div>
              </div>
              <div className="history-side">
                <div className="play-side-meta">
                  {r.playing ? <span className="tag tag-ok">播放中</span> : r.status === 'done' ? <span className="tag">已看完</span> : <span className="tag tag-warn">未看完</span>}
                  <span className="tiny muted">{when(r.lastAt)}</span>
                  <span className="tiny muted">看过 {r.plays} 次{r.users > 1 ? ` · ${r.users} 人` : ''}</span>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}
