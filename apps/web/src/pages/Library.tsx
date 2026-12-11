import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, type LibraryData, type LibraryItem } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import { LibraryCard } from '../components/LibraryCard'
import { SegmentIcon } from '../components/SegmentIcon'
import { SelectPicker } from '../components/SelectPicker'
import { usePageData } from '../pageData'
import './library.css'

const PAGE = 60
const KINDS = [
  { value: '', label: '全部', icon: 'stack', tone: 'sky' },
  { value: 'series', label: '剧集', icon: 'tv', tone: 'sky' },
  { value: 'movie', label: '电影', icon: 'film', tone: 'amber' },
] as const

const SEARCH_MODES = [
  { value: 'title', label: '标题', menuLabel: '按标题搜索' },
  { value: 'tmdb', label: 'TMDB ID', menuLabel: '按 TMDB ID' },
] as const

type Kind = typeof KINDS[number]['value']
type SearchMode = typeof SEARCH_MODES[number]['value']

function libraryItemKey(item: LibraryItem): string {
  return JSON.stringify([item.type, item.name, item.year])
}

function merge(prev: LibraryItem[], next: LibraryItem[]): LibraryItem[] {
  const seen = new Map(prev.map((item) => [libraryItemKey(item), item]))
  for (const item of next) {
    const key = libraryItemKey(item)
    const existing = seen.get(key)
    if (!existing || (!existing.poster && item.poster)) seen.set(key, item)
  }
  return [...seen.values()]
}

// Cache the first page per filter; keep further pages and their cursor local to this visit.
function useLibraryPagination(path: string, first: LibraryData | undefined, blocked: boolean, refresh: () => void) {
  const source = useMemo(() => ({ path, first }), [path, first])
  const [pages, setPages] = useState<{ source: typeof source; data: LibraryData; busy: boolean; error: string } | null>(null)
  const request = useRef<AbortController | null>(null)
  const endOfGrid = useRef<HTMLDivElement>(null)
  const current = pages?.source === source ? pages : null
  const data = current?.data ?? first
  const busy = current?.busy ?? false
  const error = current?.error ?? ''

  useEffect(() => () => {
    request.current?.abort()
    request.current = null
  }, [path, first])

  const loadMore = useCallback(async () => {
    if (!first || !data?.hasMore || data.nextStart <= 0 || blocked || request.current) return
    const start = data.nextStart
    const controller = new AbortController()
    request.current = controller
    setPages({ source, data, busy: true, error: '' })
    try {
      const url = new URL(path, window.location.origin)
      url.searchParams.set('start', String(start))
      const page = await api<LibraryData>(url.pathname + url.search, { signal: controller.signal, cache: 'no-store' })
      if (controller.signal.aborted) return
      if (page.posterSource !== data.posterSource || page.tmdbConfigured !== data.tmdbConfigured) {
        // The poster settings changed between pages. Reload from the start instead of mixing sources.
        refresh()
        setPages({ source, data, busy: false, error: '' })
        return
      }
      setPages({ source, busy: false, error: '', data: {
        ...page, hasMore: page.hasMore && page.nextStart > start, items: merge(data.items, page.items),
      } })
    } catch (e) {
      if (controller.signal.aborted) return
      setPages({ source, data, busy: false, error: e instanceof ApiError ? e.message : '加载片库失败，请重试。' })
    } finally {
      if (request.current === controller) request.current = null
    }
  }, [path, first, source, data, blocked, refresh])

  useEffect(() => {
    const target = endOfGrid.current
    if (!target || blocked || busy || error || !data?.hasMore) return
    let active = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!active || !entry?.isIntersecting || endOfGrid.current !== target) return
      active = false
      observer.disconnect()
      void loadMore()
    }, { rootMargin: '0px 0px 320px' })
    observer.observe(target)
    return () => { active = false; observer.disconnect() }
  }, [blocked, busy, error, data?.hasMore, loadMore])

  return { data, busy, error, endOfGrid, loadMore }
}

function LibrarySkeletonCards({ count }: { count: number }) {
  return Array.from({ length: count }, (_, i) => (
    <div className="library-card library-card-placeholder" aria-hidden="true" key={i}>
      <div className="library-art" />
      <div className="library-copy"><div className="library-line" /><div className="library-line library-line-short" /></div>
    </div>
  ))
}

export default function Library({ base = '/api/admin' }: { base?: string }) {
  const admin = base === '/api/admin'
  const [kind, setKind] = useState<Kind>('')
  const [lib, setLib] = useState('')
  const [mode, setMode] = useState<SearchMode>('title')
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [knownLibraries, setKnownLibraries] = useState<LibraryData['libraries']>([])
  const input = useRef<HTMLInputElement>(null)
  const term = q.trim()
  const valid = mode === 'title' || !term || /^[1-9]\d{0,9}$/.test(term)
  const params = new URLSearchParams({ limit: String(PAGE), start: '0' })
  if (lib) params.set('library', lib)
  if (kind) params.set('kind', kind)
  if (query) params.set(mode === 'title' ? 'q' : 'tmdb', query)
  const path = base + '/library?' + params
  const { data: first, error, loading, fetching, refresh } = usePageData<LibraryData>(path)
  const { data, busy: loadingMore, error: moreError, endOfGrid, loadMore } = useLibraryPagination(path, first, fetching || Boolean(error), refresh)
  const libraries = data?.libraries ?? knownLibraries
  const folders = [{ value: '', label: '全部媒体库' }, ...libraries.map((library) => ({ value: library.id, label: library.name }))]
  const items = data?.items ?? []

  // Pausing while typing and pressing Enter use the same Emby-only search.
  useEffect(() => {
    if (!valid || term === query) return
    const timer = setTimeout(() => setQuery(term), 350)
    return () => clearTimeout(timer)
  }, [term, query, valid])

  useEffect(() => {
    if (data) setKnownLibraries(data.libraries)
  }, [data])

  function clearSearch() {
    setQ('')
    setQuery('')
    input.current?.focus()
  }

  return (
    <div className="library-page">
      <h1 className="sr-only">片库</h1>

      <div className="library-tools">
        <div className="library-controls">
          <div className="segments library-kinds" role="group" aria-label="影视类型">
            {KINDS.map((filter) => (
              <button key={filter.value} className="segment-option" type="button" aria-pressed={kind === filter.value}
                onClick={() => setKind(filter.value)}>
                <SegmentIcon name={filter.icon} tone={filter.tone} />{filter.label}
              </button>
            ))}
          </div>
          <SelectPicker className="library-folder" label="选择媒体库" value={lib} options={folders} align="end"
            leading={<Icon name="library" size={14} />}
            onChange={setLib} />
        </div>

        <form className="library-search" onSubmit={(e) => { e.preventDefault(); if (valid) setQuery(term) }}>
          <SelectPicker className="library-search-mode" label="搜索方式" value={mode} options={SEARCH_MODES} minMenuWidth={144}
            onChange={(nextMode) => { setMode(nextMode); clearSearch() }} />
          <div className="library-search-entry">
            <input ref={input} type="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)}
              placeholder={mode === 'tmdb' ? '输入 TMDB ID…' : '搜索电影 / 剧集名称…'} aria-label="搜索片库"
              inputMode={mode === 'tmdb' ? 'numeric' : undefined} maxLength={mode === 'tmdb' ? 10 : 160}
              aria-invalid={!valid || undefined} aria-describedby={!valid ? 'library-search-error' : undefined} />
            {q && <button className="library-search-clear" type="button" aria-label="清空搜索词" onClick={clearSearch}><Icon name="close" size={14} /></button>}
          </div>
          <button type="submit" className="library-search-submit" disabled={!valid}><Icon name="search" size={14} />搜索</button>
        </form>
        {!valid && <p className="library-form-error" id="library-search-error">TMDB ID 必须是正整数。</p>}
      </div>

      {error && (
        <div className="alert alert-error library-feedback" role="alert">
          {error}
          <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>重试</button>
        </div>
      )}
      {admin && data?.posterSource === 'tmdb' && !data.tmdbConfigured && (
        <p className="library-feedback alert library-notice">请在设置页填写 TMDB 凭据，配置前片库只显示占位图。</p>
      )}
      <div className="library-summary">
        {loading ? <>
          <span className="sr-only" role="status">正在加载片库</span>
          <span className="library-line library-summary-count" aria-hidden="true" />
          <span className="library-line library-summary-source" aria-hidden="true" />
        </> : <>
          <span role="status">{error && !items.length ? '暂时无法读取片库' :
            <>{query ? '搜索结果' : '影片'} · {data?.hasMore ? '已显示 ' : ''}{items.length} 部</>}</span>
          {data && <span className="library-source">{data.posterSource === 'tmdb' ? 'TMDB' : 'Emby'} 海报</span>}
        </>}
      </div>

      {loading ? (
        <div className="library-grid library-loading" aria-hidden="true"><LibrarySkeletonCards count={12} /></div>
      ) : (
        <>
          {(items.length > 0 || loadingMore) && <div className="library-grid" aria-busy={loadingMore}>
            {items.map((item) => <LibraryCard key={libraryItemKey(item)} item={item} />)}
            {loadingMore && <LibrarySkeletonCards count={4} />}
          </div>}
          {!items.length && !data?.hasMore && !error && <div className="library-empty">
            <EmptyState icon="film" title={query || lib || kind ? '没有匹配的入库资源' : '暂无入库资源'}
              hint={query || lib || kind ? '换个关键词，或者切换媒体库和类型。' : 'Emby 扫描媒体库后，影片会显示在这里。'} />
          </div>}
          {data?.hasMore && (
            <div className="library-end" ref={endOfGrid}>
              {moreError ? (
                <div className="library-end-error" role="alert">
                  <span>{moreError}</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={loadMore}>重试</button>
                </div>
              ) : loadingMore ? <span className="sr-only" role="status">正在加载更多影片</span> : null}
            </div>
          )}
        </>
      )}
    </div>
  )
}
