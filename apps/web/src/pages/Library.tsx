import { useEffect, useState } from 'react'
import { api, type LibraryData, type LibraryItem } from '../api'
import { EmptyState } from '../components/EmptyState'

const PAGE = 60

function runtimeLabel(min: number | null): string {
  if (!min || min <= 0) return ''
  const h = Math.floor(min / 60)
  const m = min % 60
  return h > 0 ? `${h} 小时${m ? ' ' + m + ' 分' : ''}` : `${m} 分钟`
}

function merge(prev: LibraryItem[], next: LibraryItem[]): LibraryItem[] {
  const seen = new Set(prev.map((it) => it.id))
  return prev.concat(next.filter((it) => !seen.has(it.id)))
}

export default function Library({ base = '/api/admin' }: { base?: string }) {
  const [libraries, setLibraries] = useState<LibraryData['libraries']>([])
  const [items, setItems] = useState<LibraryItem[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [lib, setLib] = useState('')
  const [q, setQ] = useState('')
  const [query, setQuery] = useState('')
  const [start, setStart] = useState(0)
  const [nextStart, setNextStart] = useState(0)
  const [loading, setLoading] = useState(true)
  const [moreLoading, setMoreLoading] = useState(false)
  const [error, setError] = useState('')

  // 输入停顿 350ms 再查，避免每个字符都打一次 Emby
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery((prev) => {
        const next = q.trim()
        if (prev !== next) setStart(0)
        return next
      })
    }, 350)
    return () => clearTimeout(t)
  }, [q])

  useEffect(() => {
    let alive = true
    const first = start === 0
    if (first) setLoading(true)
    else setMoreLoading(true)
    const p = new URLSearchParams()
    if (lib) p.set('library', lib)
    if (query) p.set('q', query)
    if (start) p.set('start', String(start))
    p.set('limit', String(PAGE))
    api<LibraryData>(base + '/library?' + p.toString())
      .then((r) => {
        if (!alive) return
        setLibraries(r.libraries)
        setTotal(r.total)
        setHasMore(r.hasMore)
        setNextStart(r.nextStart)
        setItems((prev) => (first ? r.items : merge(prev, r.items)))
        setError('')
      })
      .catch((e) => {
        if (alive) setError(e.message || '加载失败')
      })
      .finally(() => {
        if (!alive) return
        if (first) setLoading(false)
        else setMoreLoading(false)
      })
    return () => {
      alive = false
    }
  }, [lib, query, start, base])

  const pickLib = (id: string) => {
    setLib(id)
    setStart(0)
  }

  const totalInLibs = libraries.reduce((n, l) => n + (l.count || 0), 0)

  return (
    <>
      <div className="page-head">
        <h1>库里有什么。</h1>
        <p className="lede">
          {query
            ? `「${query}」的搜索结果。`
            : total
              ? `共 ${total} 部电影与剧集，按最近入库排序。`
              : '正在清点片库。'}
        </p>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      <div className="lib-bar">
        <div className="chip-row lib-chips">
          <button className={'chip' + (lib === '' ? ' active' : '')} onClick={() => pickLib('')}>
            全部{libraries.length ? ' · ' + totalInLibs : ''}
          </button>
          {libraries.map((l) => (
            <button
              key={l.id}
              className={'chip' + (lib === l.id ? ' active' : '')}
              onClick={() => pickLib(l.id)}
            >
              {l.name}
              {l.count !== null ? ' · ' + l.count : ''}
            </button>
          ))}
        </div>
        <div className="lib-tools">
          <input
            className="filter-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜片名"
            aria-label="搜索片库"
          />
        </div>
      </div>

      <div className="lib-status">
        <span className="tiny muted">
          {loading
            ? '正在读取片库…'
            : query
              ? `「${query}」匹配 ${total} 部，已显示 ${items.length} 部`
              : `共 ${total} 部，已显示 ${items.length} 部`}
        </span>
        {moreLoading && <span className="tiny muted">正在加载…</span>}
      </div>

      {loading ? (
        <div className="poster-grid" aria-hidden="true">
          {Array.from({ length: 12 }).map((_, i) => (
            <div className="pick" key={i}>
              <div className="pick-blank skeleton" />
              <div className="pick-body">
                <div className="skeleton skeleton-line" />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        query ? (
          <EmptyState icon="film" title={`没搜到「${query}」`} hint="换个片名试试。" />
        ) : (
          <EmptyState icon="film" title="这个库里还没有片子" hint="等 Emby 扫完媒体库再来。" />
        )
      ) : (
        <>
          <div className="poster-grid">
            {items.map((it, i) => (
              <div className="pick" key={it.id} style={{ animationDelay: Math.min(i, 17) * 22 + 'ms' }}>
                <div className="pick-poster">
                  {it.poster ? (
                    <img src={it.poster} alt={it.name} loading="lazy" />
                  ) : (
                    <div className="pick-blank">NO ART</div>
                  )}
                  {it.rating ? <span className="pick-rate">{it.rating.toFixed(1)}</span> : null}
                </div>
                <div className="pick-body">
                  <div className="pick-title" title={it.name}>
                    {it.name}
                  </div>
                  <div className="lib-meta">
                    {it.year || '—'} · {it.type === 'Series' ? '剧集' : '电影'}
                    {runtimeLabel(it.runtimeMin) ? ' · ' + runtimeLabel(it.runtimeMin) : ''}
                  </div>
                </div>
              </div>
            ))}
          </div>

          {hasMore && (
            <div className="load-more">
              <button
                className="btn btn-ghost"
                onClick={() => setStart(nextStart)}
                disabled={moreLoading}
              >
                {moreLoading ? '加载中…' : `加载更多（还有 ${total - items.length} 部）`}
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}
