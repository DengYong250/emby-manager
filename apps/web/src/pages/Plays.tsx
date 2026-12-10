import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'
import { HistoryActions, useHistoryActions } from '../components/HistoryActions'
import { Icon } from '../components/Icon'
import { HistoryCard, HistoryView, useHistoryFilters, type HistoryItem } from '../components/PlaybackHistory'
import { SelectPicker } from '../components/SelectPicker'

interface Viewer { id: string; name: string }
interface PlayItem extends HistoryItem {
  userId: string
  user: string | null
  playing: boolean
}

interface PlaysData {
  items: PlayItem[]
  viewers: Viewer[]
  stats: { plays: number; people: number; hours: number }
}

export default function Plays() {
  const [result, setResult] = useState<{ userId: string; data: PlaysData } | null>(null)
  const [viewers, setViewers] = useState<Viewer[]>([])
  const [userId, setUserId] = useState('')
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(true)
  const [revision, setRevision] = useState(0)
  const data = result?.userId === userId ? result.data : null

  function reload() { setRefreshing(true); setRevision((n) => n + 1) }
  const actions = useHistoryActions('/api/admin/plays/action', reload)
  const view = useHistoryFilters(data?.items)
  const busy = refreshing || actions.pending !== null

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setRefreshing(true)
    setError('')
    const query = new URLSearchParams({ limit: '500' })
    if (userId) query.set('user', userId)
    api<PlaysData>('/api/admin/plays?' + query, { signal })
      .then((data) => {
        if (signal.aborted) return
        setResult({ userId, data })
        setViewers((previous) => {
          const selected = previous.find((viewer) => viewer.id === userId)
          return selected && !data.viewers.some((viewer) => viewer.id === userId) ? [...data.viewers, selected] : data.viewers
        })
      })
      .catch((e) => { if (!signal.aborted) setError(e instanceof ApiError ? e.message : '加载失败，请刷新重试。') })
      .finally(() => { if (!signal.aborted) setRefreshing(false) })
    return () => controller.abort()
  }, [revision, userId])

  function selectUser(id: string) {
    if (id === userId || actions.pending !== null) return
    actions.clearFeedback()
    setError('')
    setResult(null)
    setRefreshing(true)
    setUserId(id)
  }

  const summary = data ? [
    { label: '近 7 天播放', value: `${data.stats.plays} 次` },
    { label: '观看人数', value: `${data.stats.people} 人` },
    { label: '累计时长', value: `${data.stats.hours} 小时` },
    { label: '正在播放', value: `${data.items.filter((row) => row.playing).length} 路` },
  ] : undefined

  return (
    <HistoryView title="观影记录" count={view.rows.length} total={data?.items.length ?? null} summary={summary}
      filters={view.filters} query={view.query} onQuery={view.setQuery} placeholder="搜索片名 / 集名 / TMDB..."
      filtered={view.filtered || Boolean(userId)} onReset={() => { view.reset(); selectUser('') }}
      refreshing={refreshing} refreshDisabled={actions.pending !== null} onRefresh={() => { actions.clearFeedback(); reload() }}
      error={actions.error || error} notice={actions.notice} emptyHint="成员在 Emby 播放后，记录会显示在这里。" tools={
        <SelectPicker className="record-person" label="选择用户" value={userId} onChange={selectUser} align="end"
          disabled={actions.pending !== null} leading={<Icon name="user" size={14} />}
          options={[{ value: '', label: '全部用户' }, ...viewers.map((viewer) => ({ value: viewer.id, label: viewer.name }))]} />
      }>
      {view.rows.map((item) => <HistoryCard key={item.key} item={item} viewer={userId ? undefined : item.user || '未知用户'} action={
        <HistoryActions item={item} busy={busy} pending={actions.pending === item.recordId} onAction={actions.run} />
      } />)}
    </HistoryView>
  )
}
