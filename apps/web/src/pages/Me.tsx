import { usePageData, usePageDataCache, usePlaybackChanges } from '../pageData'
import { HistoryActions, useHistoryActions } from '../components/HistoryActions'
import { HistoryCard, HistoryView, historyTime, useHistoryFilters, type HistoryItem } from '../components/PlaybackHistory'

interface PlayResp {
  items: HistoryItem[]
  total: number
  hours: number
}

const ENDPOINT = '/api/me/plays'

export default function Me() {
  const cache = usePageDataCache()
  const { data, error, fetching, loading, refresh } = usePageData<PlayResp>(ENDPOINT, 0, 60_000)
  usePlaybackChanges(ENDPOINT)
  const actions = useHistoryActions(ENDPOINT + '/action', () => cache.invalidate(ENDPOINT))
  const view = useHistoryFilters(data?.items)
  const refreshing = loading || fetching
  const busy = refreshing || actions.pending !== null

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
      onRefresh={() => { actions.clearFeedback(); refresh() }} error={actions.error || error} notice={actions.notice}
      emptyHint="在 Emby 播放后，记录会显示在这里。">
      {view.rows.map((item) => <HistoryCard key={item.key} item={item} action={
        <HistoryActions item={item} busy={busy} pending={actions.pending === item.recordId} onAction={actions.run} />
      } />)}
    </HistoryView>
  )
}
