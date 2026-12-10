import { useEffect, useRef, useState } from 'react'
import { api, type LibraryData, type LibraryItem } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import { LibraryCard } from '../components/LibraryCard'
import { SegmentIcon } from '../components/SegmentIcon'
import { SelectPicker } from '../components/SelectPicker'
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

export default function Library({ base = '/api/admin' }: { base?: string }) {
  const admin = base === '/api/admin'
  const [result, setResult] = useState<{ key: string; data: LibraryData } | null>(null)
  const [kind, setKind] = useState<Kind>('')
  const [lib, setLib] = useState('')
  const [mode, setMode] = useState<SearchMode>('title')
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [start, setStart] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const endOfGrid = useRef<HTMLDivElement>(null)
  const term = q.trim()
  const valid = mode === 'title' || !term || /^[1-9]\d{0,9}$/.test(term)
  const titleQuery = mode === 'title' ? query : ''
  const tmdbQuery = mode === 'tmdb' ? query : ''
  const requestKey = JSON.stringify([base, lib, kind, titleQuery, tmdbQuery])

  // Pausing while typing and pressing Enter use the same Emby-only search.
  useEffect(() => {
    if (!valid || term === query) return
    const timer = setTimeout(() => { setStart(0); setQuery(term) }, 350)
    return () => clearTimeout(timer)
  }, [term, query, valid])

  useEffect(() => {
    const controller = new AbortController()
    setBusy(true)
    setError('')
    const params = new URLSearchParams({ limit: String(PAGE), start: String(start) })
    if (lib) params.set('library', lib)
    if (kind) params.set('kind', kind)
    if (titleQuery) params.set('q', titleQuery)
    if (tmdbQuery) params.set('tmdb', tmdbQuery)
    api<LibraryData>(base + '/library?' + params, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setResult((prev) => ({
          key: requestKey,
          data: start && prev?.key === requestKey && prev.data.posterSource === data.posterSource
            ? { ...data, items: merge(prev.data.items, data.items) }
            : data,
        }))
      })
      .catch((e) => {
        if (controller.signal.aborted) return
        setError(e.message || '加载片库失败')
      })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [base, lib, kind, titleQuery, tmdbQuery, requestKey, start, attempt])

  const data = result?.key === requestKey ? result.data : null
  const libraries = result?.data.libraries ?? []
  const folders = [{ value: '', label: '全部媒体库' }, ...libraries.map((library) => ({ value: library.id, label: library.name }))]
  const items = data?.items ?? []
  const loading = !error && !data
  const nextStart = data?.hasMore ? data.nextStart : 0

  useEffect(() => {
    const target = endOfGrid.current
    if (!target || busy || error || nextStart <= start) return
    let active = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!active || !entry?.isIntersecting || endOfGrid.current !== target) return
      active = false
      observer.disconnect()
      setStart((current) => current === start ? nextStart : current)
    }, { rootMargin: '0px 0px 320px' })
    observer.observe(target)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [busy, error, nextStart, start, requestKey])

  function applySearch(value: string) {
    if (value !== query) {
      setStart(0)
      setQuery(value)
    }
  }

  function clearSearch() {
    setQ('')
    applySearch('')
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
                onClick={() => { if (kind !== filter.value) { setKind(filter.value); setStart(0) } }}>
                <SegmentIcon name={filter.icon} tone={filter.tone} />{filter.label}
              </button>
            ))}
          </div>
          <SelectPicker className="library-folder" label="选择媒体库" value={lib} options={folders} align="end"
            leading={<Icon name="library" size={14} />}
            onChange={(folder) => { setLib(folder); setStart(0) }} />
        </div>

        <form className="library-search" onSubmit={(e) => { e.preventDefault(); if (valid) applySearch(term) }}>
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

      {error && !start && (
        <div className="alert alert-error library-feedback" role="alert">
          {error}
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAttempt((n) => n + 1)}>重试</button>
        </div>
      )}
      {admin && data?.posterSource === 'tmdb' && !data.tmdbConfigured && (
        <p className="library-feedback alert library-notice">请在设置页填写 TMDB 凭据，配置前片库只显示占位图。</p>
      )}
      <div className="library-summary">
        <span role="status">{loading ? '正在读取 Emby 片库…' : error && !items.length ? '暂时无法读取片库' :
          <>{query ? '搜索结果' : '影片'} · {data?.hasMore ? '已显示 ' : ''}{items.length} 部</>}</span>
        {data && <span className="library-source">{data.posterSource === 'tmdb' ? 'TMDB' : 'Emby'} 海报</span>}
      </div>

      {loading ? (
        <div className="library-grid library-loading" aria-hidden="true">
          {Array.from({ length: 12 }, (_, i) => (
            <div className="library-card" key={i}>
              <div className="library-art" />
              <div className="library-copy"><div className="library-line" /><div className="library-line library-line-short" /></div>
            </div>
          ))}
        </div>
      ) : (
        <>
          {items.length > 0 && <div className="library-grid">{items.map((item) => <LibraryCard key={libraryItemKey(item)} item={item} />)}</div>}
          {!items.length && !data?.hasMore && !error && <div className="library-empty">
            <EmptyState icon="film" title={query || lib || kind ? '没有匹配的入库资源' : '暂无入库资源'}
              hint={query || lib || kind ? '换个关键词，或者切换媒体库和类型。' : 'Emby 扫描媒体库后，影片会显示在这里。'} />
          </div>}
          {data?.hasMore && (
            <div className="library-end" ref={endOfGrid}>
              {error ? (
                <div className="library-end-error" role="alert">
                  <span>{error}</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAttempt((n) => n + 1)}>重试</button>
                </div>
              ) : busy ? <span role="status">正在加载影片…</span> : null}
            </div>
          )}
        </>
      )}
    </div>
  )
}
