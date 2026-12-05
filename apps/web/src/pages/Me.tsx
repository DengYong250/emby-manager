import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import { HistoryCard, HistoryToolbar, historyTime, type HistoryItem } from '../components/PlaybackHistory'

interface PlayResp {
  items: HistoryItem[]
  total: number
  hours: number
}

const TABS = ['all', 'watching', 'done'] as const
type Kind = 'all' | 'series' | 'movie'

function isMovie(item: HistoryItem): boolean {
  return !item.episode && (!item.type || item.type === 'Movie' || item.type === 'Film')
}

export default function Me() {
  const nav = useNavigate()
  const [data, setData] = useState<PlayResp | null>(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<typeof TABS[number]>('all')
  const [kind, setKind] = useState<Kind>('all')
  const [query, setQuery] = useState('')
  const [refreshing, setRefreshing] = useState(true)
  const [revision, setRevision] = useState(0)
  const [marking, setMarking] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setRefreshing(true)
    setError('')
    async function load() {
      try {
        const me = await api<{ loggedIn: boolean; role?: string }>('/api/me', { signal })
        if (signal.aborted) return
        if (!me.loggedIn) return nav('/login', { replace: true })
        if (me.role === 'admin') return nav('/admin', { replace: true })
        const next = await api<PlayResp>('/api/me/plays', { signal })
        if (!signal.aborted) setData(next)
      } catch (e) {
        if (signal.aborted) return
        if (e instanceof ApiError && e.status === 401) return nav('/login', { replace: true })
        setError(e instanceof ApiError ? e.message : '加载失败，请刷新重试。')
      } finally {
        if (!signal.aborted) setRefreshing(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [nav, revision])

  async function mark(item: HistoryItem) {
    if (marking !== null || refreshing) return
    const status = item.status === 'done' ? 'watching' : 'done'
    setMarking(item.key)
    setError('')
    try {
      await api('/api/me/plays/mark', {
        method: 'POST',
        body: JSON.stringify({ key: item.key, status }),
      })
      setData((current) => current && {
        ...current,
        items: current.items.map((r) => r.key === item.key ? { ...r, status } : r),
      })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '保存失败，请重试。')
    } finally {
      setMarking(null)
    }
  }

  const lastAt = data?.items[0]?.lastAt
  const items = (data?.items ?? []).filter((r) => kind === 'all' || (kind === 'movie' ? isMovie(r) : Boolean(r.episode) || r.type === 'Episode' || r.type === 'Series'))
  const done = items.filter((r) => r.status === 'done').length
  const counts = { all: items.length, watching: items.length - done, done }
  const keyword = query.trim().toLowerCase()
  const rows = items.filter((r) => (tab === 'all' || r.status === tab) && (!keyword || [r.title, r.name, r.episode].join(' ').toLowerCase().includes(keyword)))
  const filtered = Boolean(keyword) || tab !== 'all' || kind !== 'all'

  return (
    <div className="page plaza-page">
      <div className="page-head"><h1>观影记录</h1></div>
      <div className="stat-band cols-3">
        <div className="stat stat-ico">
          <div className="stat-ico-tile"><Icon name="plays" /></div>
          <div>
            <div className="stat-k">累计播放</div>
            <div className="stat-v num">{data?.total ?? '—'}<span className="stat-u">次</span></div>
          </div>
        </div>
        <div className="stat stat-ico">
          <div className="stat-ico-tile"><Icon name="clock" /></div>
          <div>
            <div className="stat-k">累计时长</div>
            <div className="stat-v num">{data?.hours ?? '—'}<span className="stat-u">小时</span></div>
          </div>
        </div>
        <div className="stat stat-ico">
          <div className="stat-ico-tile"><Icon name="calendar" /></div>
          <div>
            <div className="stat-k">最近一次</div>
            <div className="stat-v num history-last">{lastAt ? historyTime(lastAt) : '—'}</div>
          </div>
        </div>
      </div>

      <HistoryToolbar tabs={TABS} tab={tab} counts={counts} onTab={setTab} query={query} onQuery={setQuery}
        placeholder="搜索片名或集名" refreshing={refreshing} refreshDisabled={marking !== null} onRefresh={() => setRevision((n) => n + 1)}>
        <label className="history-kind-select">
          <span className="sr-only">按影片类型筛选</span>
          <select value={kind} onChange={(e) => setKind(e.currentTarget.value as Kind)}>
            <option value="all">全部类型</option>
            <option value="series">电视剧</option>
            <option value="movie">电影</option>
          </select>
        </label>
      </HistoryToolbar>

      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {!data ? (
        refreshing && <div className="empty" role="status">正在读取记录…</div>
      ) : rows.length === 0 ? (
        <EmptyState icon="plays" title={filtered ? '没有符合条件的记录' : '还没有播放记录'}
          hint={filtered ? '换个关键词，或清除筛选。' : '在 Emby 播放后，记录会显示在这里。'}>
          {filtered && <button className="btn btn-ghost btn-sm" type="button" onClick={() => { setQuery(''); setTab('all'); setKind('all') }}>清除筛选</button>}
        </EmptyState>
      ) : (
        <div className="history-cards">
          {rows.map((item) => (
            <HistoryCard key={item.key} item={item} action={
              <button className="btn btn-ghost btn-sm history-mark" type="button" disabled={marking !== null || refreshing}
                onClick={() => void mark(item)}>
                {marking === item.key ? '保存中…' : item.status === 'done' ? '标记未看完' : '标记已看完'}
              </button>
            } />
          ))}
        </div>
      )}
    </div>
  )
}
