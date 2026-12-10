import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError } from '../api'
import { HistoryActions, useHistoryActions } from '../components/HistoryActions'
import { HistoryCard, HistoryView, historyTime, useHistoryFilters, type HistoryItem } from '../components/PlaybackHistory'

interface PlayResp {
  items: HistoryItem[]
  total: number
  hours: number
}

export default function Me() {
  const nav = useNavigate()
  const [data, setData] = useState<PlayResp | null>(null)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(true)
  const [revision, setRevision] = useState(0)

  function reload() { setRefreshing(true); setRevision((n) => n + 1) }
  const actions = useHistoryActions('/api/me/plays/action', reload)
  const view = useHistoryFilters(data?.items)
  const busy = refreshing || actions.pending !== null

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

  const lastAt = data?.items[0]?.lastAt
  const summary = data && (data.total > 0 || lastAt) ? [
    { label: '累计播放', value: `${data.total} 次` },
    { label: '累计时长', value: `${data.hours} 小时` },
    ...(lastAt ? [{ label: '最近一次', value: historyTime(lastAt) }] : []),
  ] : undefined

  return (
    <HistoryView title="观影记录" count={view.rows.length} total={data?.items.length ?? null} summary={summary}
      query={view.query} onQuery={view.setQuery} placeholder="搜索片名 / 集名 / TMDB..." filtered={view.filtered}
      filters={view.filters} onReset={view.reset} refreshing={refreshing} refreshDisabled={actions.pending !== null}
      onRefresh={() => { actions.clearFeedback(); reload() }} error={actions.error || error} notice={actions.notice}
      emptyHint="在 Emby 播放后，记录会显示在这里。">
      {view.rows.map((item) => <HistoryCard key={item.key} item={item} action={
        <HistoryActions item={item} busy={busy} pending={actions.pending === item.recordId} onAction={actions.run} />
      } />)}
    </HistoryView>
  )
}
