import { useEffect, useState } from 'react'
import { api, type LibraryData, type LibraryItem } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import { LibraryCard } from '../components/LibraryCard'
import './library.css'

const PAGE = 60

function merge(prev: LibraryItem[], next: LibraryItem[]): LibraryItem[] {
  const seen = new Set(prev.map((it) => it.id))
  return prev.concat(next.filter((it) => !seen.has(it.id)))
}

export default function Library({ base = '/api/admin' }: { base?: string }) {
  const [data, setData] = useState<LibraryData | null>(null)
  const [lib, setLib] = useState('')
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [start, setStart] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  // 输入停顿后再查，不在每个字符上请求 Emby。
  useEffect(() => {
    if (q.trim() === query) return
    const timer = setTimeout(() => { setQuery(q.trim()); setStart(0) }, 350)
    return () => clearTimeout(timer)
  }, [q, query])

  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    setError('')
    const params = new URLSearchParams({ limit: String(PAGE), start: String(start) })
    if (lib) params.set('library', lib)
    if (query) params.set('q', query)
    api<LibraryData>(base + '/library?' + params, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return
        setData((prev) => ({
          ...result,
          items: start && prev?.posterSource === result.posterSource ? merge(prev.items, result.items) : result.items,
        }))
      })
      .catch((e) => {
        if (controller.signal.aborted) return
        setError(e.message || '加载片库失败')
        if (!start) setData((prev) => prev && { ...prev, items: [], total: 0, hasMore: false })
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [lib, query, start, base, attempt])

  const loading = busy && start === 0
  const items = data?.items ?? []
  const libraries = data?.libraries ?? []
  const totalInLibs = libraries.every((l) => l.count !== null) ? libraries.reduce((n, l) => n + (l.count ?? 0), 0) : null

  function pickLibrary(id: string) {
    if (id === lib) return
    setLib(id)
    setStart(0)
  }

  function loadMore() {
    if (busy || !data?.hasMore) return
    if (error) setAttempt((n) => n + 1)
    else if (data.nextStart > start) setStart(data.nextStart)
  }

  return (
    <div className="library-page">
      <div className="page-head">
        <h1>片库</h1>
        <p className="lede">浏览 Emby 中的电影与剧集，默认按最近入库排序。</p>
      </div>

      <div className="library-tools">
        <div className="chip-row library-chips" role="group" aria-label="选择媒体库">
          <button type="button" className="status-tab" aria-pressed={!lib} onClick={() => pickLibrary('')}>
            全部
            {libraries.length > 0 && totalInLibs !== null && <span className="tab-count num">{totalInLibs}</span>}
          </button>
          {libraries.map((l) => (
            <button type="button" key={l.id} className="status-tab" aria-pressed={lib === l.id} onClick={() => pickLibrary(l.id)}>
              <span className="library-tab-name">{l.name}</span>
              {l.count !== null && <span className="tab-count num">{l.count}</span>}
            </button>
          ))}
        </div>
        <label className="library-search">
          <Icon name="search" size={16} />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜片名" aria-label="搜索片库" maxLength={160} />
        </label>
      </div>

      {error && (
        <div className="alert alert-error library-feedback" role="alert">
          {error}
          {!start && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAttempt((n) => n + 1)}>重试</button>}
        </div>
      )}
      {base === '/api/admin' && data?.posterSource === 'tmdb' && !data.tmdbConfigured && (
        <p className="library-feedback alert library-notice">请在设置页填写 TMDB 凭据，配置前片库只显示占位图。</p>
      )}
      <div className="library-summary">
        <span role="status">{loading ? '正在读取片库…' : error && !items.length ? '暂时无法读取片库' : (
          <>{query ? `「${query}」匹配 ` : '共 '}{data?.total ?? 0} 部，已显示 {items.length} 部</>
        )}</span>
        {data && <span className="library-source">{data.posterSource === 'tmdb' ? 'TMDB' : 'Emby'} 海报</span>}
      </div>

      {loading ? (
        <div className="library-grid" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => (
            <div className="library-card" key={i}>
              <div className="library-art skeleton" />
              <div className="library-copy"><div className="library-line skeleton" /></div>
            </div>
          ))}
        </div>
      ) : items.length ? (
        <>
          <div className="library-grid">
            {items.map((item) => <LibraryCard key={item.id} item={item} />)}
          </div>
          {data?.hasMore && (
            <div className="load-more">
              <button type="button" className="btn btn-ghost" onClick={loadMore} disabled={busy}>
                {busy ? '加载中…' : error ? '重试加载更多' : '加载更多'}
              </button>
            </div>
          )}
        </>
      ) : !error && (
        query ? <EmptyState icon="film" title={`没搜到「${query}」`} hint="换个片名试试。" /> :
          <EmptyState icon="film" title="这个库里还没有片子" hint="等 Emby 扫完媒体库再来。" />
      )}
    </div>
  )
}
