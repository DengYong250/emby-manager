import { useEffect, useMemo, useState } from 'react'
import { api, ApiError } from '../api'
import { Icon } from '../components/Icon'
import { EmptyState } from '../components/EmptyState'
import { HistoryCard, HistoryToolbar, type HistoryItem } from '../components/PlaybackHistory'

interface PlayItem extends HistoryItem {
  users: number
  user: string | null
  playing: boolean
}

interface PlaysData {
  items: PlayItem[]
  stats: { plays: number; people: number; hours: number }
}

const TABS = ['all', 'playing', 'watching', 'done'] as const

export default function Plays() {
  const [data, setData] = useState<PlaysData | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<typeof TABS[number]>('all')
  const [refreshing, setRefreshing] = useState(true)

  async function load() {
    setRefreshing(true)
    setError('')
    try {
      setData(await api<PlaysData>('/api/admin/plays?limit=500'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
    } finally {
      setRefreshing(false)
    }
  }

  useEffect(() => { void load() }, [])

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
      <div className="page-head"><h1>播放记录</h1></div>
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

      <HistoryToolbar tabs={TABS} tab={tab} counts={counts} onTab={setTab} query={query} onQuery={setQuery}
        placeholder="搜索成员或片名" refreshing={refreshing} onRefresh={() => void load()} />

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {!data ? (
        refreshing && <div className="empty" role="status">正在读取记录…</div>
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
          {rows.map((r) => <HistoryCard key={r.key} item={r} playing={r.playing} viewer={r.user || '—'} viewerCount={r.users} />)}
        </div>
      )}
    </div>
  )
}
