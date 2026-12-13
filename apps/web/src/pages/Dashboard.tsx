import { useEffect, useRef, useState } from 'react'
import { api, type DashboardData, type WatchRow } from '../api'
import { Icon } from '../components/Icon'
import { measureEmbyLatency } from '../embyLatency'
import { usePageData, usePageDataCache } from '../pageData'
import './dashboard-playing.css'

const libraryStats = [
  { key: 'movies', label: '电影', icon: 'film' },
  { key: 'series', label: '节目', icon: 'tv' },
  { key: 'episodes', label: '集数', icon: 'stack' },
] as const

function usePlaybackChanges(path: string) {
  const cache = usePageDataCache()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let retry: number | undefined
    let delay = 1000
    let revision: string | undefined

    async function poll() {
      while (!signal.aborted) {
        try {
          const query = revision === undefined ? '' : '?since=' + encodeURIComponent(revision)
          const result = await api<{ revision: string }>('/api/playback/changes' + query, { signal, cache: 'no-store' })
          if (signal.aborted) return
          if (!result?.revision || typeof result.revision !== 'string') throw new Error('无效的播放版本')
          if (revision !== undefined && result.revision !== revision) {
            // Poll from this revision after the reload so changes during it coalesce.
            await cache.invalidate(path)
          }
          revision = result.revision
          delay = 1000
        } catch {
          if (signal.aborted) return
          retry = window.setTimeout(poll, delay)
          delay = Math.min(delay * 2, 20_000)
          return
        }
      }
    }

    void poll()
    return () => {
      controller.abort()
      window.clearTimeout(retry)
    }
  }, [cache, path])
}

export default function Dashboard({ base = '/api/admin', member = false }: { base?: string; member?: boolean }) {
  const path = base + '/dashboard'
  const { data, error, fetching, loading, refresh } = usePageData<DashboardData>(path, 20_000, 20_000)
  usePlaybackChanges(path)
  const [watchOpen, setWatchOpen] = useState(() => window.innerWidth >= 768)
  const watching = data?.watching.length ?? 0
  const watchingUsers = data?.sessions.watching ?? 0
  const address = data?.embyPublicUrl || (member ? '' : data?.server?.embyUrl ?? '')
  const header = (
    <div className="page-head">
      <h1>仪表盘</h1>
      {data ? <p className="lede">{watchingUsers > 0 ? watchingUsers + ' 个人正在看片。' : '现在没有人看片。'}</p>
        : loading && <div className="lede dashboard-lede" aria-hidden="true"><span className="skeleton skeleton-line" /></div>}
    </div>
  )

  if (!data && error) return <>
    {header}
    <div className="alert alert-error" role="alert">
      {error} <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>重试</button>
    </div>
  </>

  return (
    <>
      {header}
      {loading && <span className="sr-only" role="status">正在加载仪表盘</span>}

      <dl className="media-stats" aria-label="影视统计" aria-busy={loading}>
        {libraryStats.map(({ key, label, icon }) => (
          <div className="media-stat" key={key} data-kind={key}>
            <dt className="media-stat-heading">
              <span>{label}</span>
              <span className="media-stat-icon"><Icon name={icon} size={14} /></span>
            </dt>
            <dd className="media-stat-value num">{data ? data.library[key] ?? '—' : <span className="skeleton skeleton-line media-stat-placeholder" aria-hidden="true" />}</dd>
          </div>
        ))}
      </dl>

      <section className="section playing-section" aria-label="正在观看">
        <div className="playing-header">
          <h2>
            <button type="button" className="playing-toggle" aria-expanded={watchOpen}
              aria-controls="dashboard-playing" onClick={() => setWatchOpen((open) => !open)}>
              <span className={'playing-dot' + (watching ? ' online' : '')} aria-hidden="true" />
              <span>正在观看</span>
              {data ? <span className={'playing-count' + (watching ? ' online' : '')}>{watching} 人在线</span>
                : <span className="skeleton playing-count-placeholder" aria-hidden="true" />}
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={watchOpen ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6'} />
              </svg>
            </button>
          </h2>
          <button type="button" className="playing-refresh" aria-label="刷新正在观看" title="刷新正在观看"
            disabled={loading || fetching} onClick={refresh}>
            <svg className={data && fetching ? 'is-refreshing' : ''} viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5" />
            </svg>
            <span>刷新</span>
          </button>
        </div>
        {error && <p className="playing-error" role="status">刷新失败：{error}，请重试。</p>}
        <div id="dashboard-playing" hidden={!watchOpen}>
          {!data ? <PlayingSkeleton /> : watching === 0 ? (
            <p className="playing-empty">当前暂无用户正在观看</p>
          ) : (
            <div className="playing-grid" aria-busy={fetching}>
              <WatchList rows={data.watching} member={member} />
            </div>
          )}
        </div>
      </section>

      <ServerCard key={address} address={address} loading={loading} />
    </>
  )
}

function PlayingSkeleton() {
  return (
    <div className="playing-grid playing-skeleton" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div className="playing-card" key={i}>
          <div className="playing-poster skeleton" />
          <div className="playing-copy">
            <span className="skeleton skeleton-line playing-user-placeholder" />
            <span className="skeleton skeleton-line playing-title-placeholder" />
            <div className="playing-progress"><div className="playing-progress-track skeleton" /></div>
            <div className="playing-card-foot">
              <span className="skeleton skeleton-line playing-mode-placeholder" />
              <span className="skeleton skeleton-line playing-client-placeholder" />
            </div>
          </div>
        </div>
      ))}
    </div>
  )
}

type LatencyTest = { status: 'idle' | 'testing' } | { status: 'ok'; ms: number } | { status: 'error'; message: string; timedOut: boolean }

function ServerCard({ address, loading }: { address: string; loading: boolean }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const [test, setTest] = useState<LatencyTest>({ status: 'idle' })
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => {
    const controller = pending.current
    pending.current = null
    controller?.abort()
  }, [])

  useEffect(() => {
    if (copyState !== 'copied') return
    const timer = window.setTimeout(() => setCopyState('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [copyState])

  async function copy() {
    try {
      await navigator.clipboard.writeText(address)
      setCopyState('copied')
    } catch { setCopyState('failed') }
  }

  async function testLatency() {
    if (!address || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setTest({ status: 'testing' })
    const timer = window.setTimeout(() => controller.abort(), 8000)
    try {
      const ms = await measureEmbyLatency(address, controller.signal)
      if (pending.current === controller) setTest({ status: 'ok', ms })
    } catch (error) {
      if (pending.current !== controller) return
      const timedOut = controller.signal.aborted
      const message = timedOut ? '连接超时，请重试。'
        : error instanceof Error ? error.message : '延迟测试失败，请重试。'
      setTest({ status: 'error', message, timedOut })
    } finally {
      window.clearTimeout(timer)
      if (pending.current === controller) pending.current = null
    }
  }

  const testing = test.status === 'testing'
  const failure = test.status === 'error' ? test : null
  const tone = test.status === 'ok' ? (test.ms < 100 ? 'fast' : test.ms < 300 ? 'fair' : 'slow') : failure ? 'error' : undefined
  const copied = copyState === 'copied'

  return (
    <section className="section server-section" aria-label="服务器" aria-busy={loading}>
      <div className="server-header">
        <h2><Icon name="server" size={16} />服务器</h2>
        <button type="button" className="server-test-button" disabled={!address || testing} aria-busy={testing}
          onClick={testLatency} title={address ? '测量本设备到 Emby 的响应延迟' : '未配置视频地址'}>
          延迟测试
        </button>
      </div>
      <div className="server-address">
        <Icon name="film" size={16} className="server-address-icon" />
        <span className="server-address-label">视频</span>
        <span className="server-address-value" title={address || undefined}>{loading
          ? <span className="skeleton skeleton-line server-address-placeholder" aria-hidden="true" />
          : address ? address.replace(/^https?:\/\//i, '').replace(/\/$/, '') : '暂未配置'}</span>
        <div className="server-address-actions">
          <span className="server-latency num" role="status" data-tone={tone} title={failure?.message}>
            {testing ? <><span aria-hidden="true">...</span><span className="sr-only">正在测试延迟</span></>
              : test.status === 'ok' ? `${test.ms}ms` : failure ? <>
                <span aria-hidden="true">{failure.timedOut ? '超时' : '失败'}</span><span className="sr-only">{failure.message}</span>
              </> : null}
          </span>
          <button type="button" className="server-copy" aria-label={copied ? '视频地址已复制' : '复制视频地址'}
            title={copied ? '已复制' : '复制视频地址'} disabled={!address} onClick={copy}>
            <Icon name={copied ? 'check' : 'copy'} size={12} />
          </button>
        </div>
      </div>
      {copyState === 'failed' && <p className="playing-error" role="status">复制失败，请手动复制地址</p>}
    </section>
  )
}

function WatchList({ rows, member }: { rows: WatchRow[]; member: boolean }) {
  const [tick, setTick] = useState({ rows, seconds: 0 })
  useEffect(() => {
    if (rows.every((w) => w.paused)) return
    const start = performance.now()
    const timer = window.setInterval(() => {
      setTick({ rows, seconds: Math.floor((performance.now() - start) / 1000) })
    }, 1000)
    return () => window.clearInterval(timer)
  }, [rows])

  const elapsed = tick.rows === rows ? tick.seconds : 0
  return rows.map((w) => <Watch key={w.sessionId} w={w} member={member} elapsed={w.paused ? 0 : elapsed} />)
}

function Watch({ w, member, elapsed }: { w: WatchRow; member: boolean; elapsed: number }) {
  const [posterFailed, setPosterFailed] = useState(false)
  useEffect(() => { setPosterFailed(false) }, [w.poster])
  const title = w.series || w.title || '未知影片'
  const episode = w.series && (w.season != null || w.episode != null)
    ? `S${w.season ?? 0}E${w.episode ?? 0}` : ''
  const runtime = w.runtimeSec && w.runtimeSec > 0 ? w.runtimeSec : null
  const position = Math.min(runtime ?? Infinity, Math.max(0, w.positionSec || 0) + elapsed)
  const percent = runtime ? position / runtime * 100
    : w.percent != null && Number.isFinite(w.percent) ? Math.max(0, Math.min(100, w.percent)) : null
  const player = w.client || w.device || '未知播放器'
  const mode = w.mode === '直连' ? null : w.mode
  const tv = Boolean(w.series) || w.type === 'Episode' || w.type === 'Series'

  return (
    <article className="playing-card" aria-label={`${w.user || '未知用户'} 正在观看 ${title}`}>
      <div className="playing-poster">
        {w.poster && !posterFailed ? (
          <img src={w.poster} alt="" loading="lazy" onError={() => setPosterFailed(true)} />
        ) : <Icon name={tv ? 'tv' : 'film'} size={24} />}
      </div>
      <div className="playing-copy">
        <div className="playing-user-row">
          <span className="playing-user" title={w.user}>{w.user || '未知用户'}</span>
          {w.paused && <span className="playing-paused">暂停</span>}
        </div>
        <div className="playing-title-row">
          <h3 title={title}>{title}</h3>
          {episode && <span className="playing-episode num">{episode}</span>}
        </div>
        {w.series && w.title && w.title !== w.series && <p className="playing-episode-title" title={w.title}>{w.title}</p>}
        <div className="playing-progress">
          {percent !== null && <div className="playing-progress-track" role="progressbar" aria-label="播放进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span style={{ width: percent + '%' }} />
          </div>}
          <span className="playing-time num">{runtime ? clock(position) + ' / ' + clock(runtime) : percent !== null ? percent + '%' : clock(position)}</span>
        </div>
        <div className="playing-card-foot">
          <span className="playing-mode" title={mode || undefined}>
            <Icon name={tv ? 'tv' : 'film'} size={12} className="playing-media-icon" />
            {mode && <span>{mode}</span>}
          </span>
          {!member && w.remote && <span className="playing-remote num" title={w.remote}>{w.remote}</span>}
          <span className="playing-client" title={[w.client, w.device].filter(Boolean).join(' / ')}>{player}</span>
        </div>
      </div>
    </article>
  )
}

function clock(sec: number): string {
  const total = Math.max(0, Math.round(sec || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0')
}
