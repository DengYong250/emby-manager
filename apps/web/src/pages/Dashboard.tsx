import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, type DashboardData, type WatchRow } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'

function day(iso: string | null | undefined) {
  if (!iso) return '—'
  const t = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : iso.replace(' ', 'T') + 'Z')
  if (Number.isNaN(t.getTime())) return '—'
  return t.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

export default function Dashboard({ base = '/api/admin', member = false }: { base?: string; member?: boolean }) {
  const [data, setData] = useState<DashboardData | null>(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')

  useEffect(() => {
    let alive = true
    function load() {
      api<DashboardData>(base + '/dashboard')
        .then((r) => { if (alive) { setData(r); setError('') } })
        .catch((e) => { if (alive) setError(e.message || '加载失败') })
    }
    load()
    const t = setInterval(load, 20000)
    return () => { alive = false; clearInterval(t) }
  }, [base])

  if (error && !data) return <div className="alert alert-error">{error}</div>
  if (!data) return <p className="muted tiny">正在读取服务器状态…</p>

  const address = data.server?.embyPublicUrl || data.server?.embyUrl || ''

  async function copy(text: string, key: string) {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      setTimeout(() => setCopied(''), 1600)
    } catch {}
  }

  return (
    <>
      <div className="page-head">
        <h1>{data.sessions.watching > 0 ? data.sessions.watching + ' 个人正在看片。' : '现在没有人看片。'}</h1>
      </div>

      <div className="media-strip">
        <div className="media-cell">
          <div className="stat-ico-tile"><Icon name="film" /></div>
          <div>
            <div className="stat-k">电影</div>
            <div className="stat-v num">{data.library.movies}</div>
          </div>
        </div>
        <div className="media-cell">
          <div className="stat-ico-tile"><Icon name="tv" /></div>
          <div>
            <div className="stat-k">节目</div>
            <div className="stat-v num">{data.library.series}</div>
          </div>
        </div>
        <div className="media-cell">
          <div className="stat-ico-tile"><Icon name="stack" /></div>
          <div>
            <div className="stat-k">集数</div>
            <div className="stat-v num">{data.library.episodes}</div>
          </div>
        </div>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>正在观看</h2>
        </div>
        {data.watching.length === 0 ? (
          <EmptyState icon="film" title="暂无播放" hint="有人在 Emby 里开始看片后，这里会亮起来。" />
        ) : (
          <div className="watch">
            {data.watching.map((w) => <Watch key={w.sessionId} w={w} member={member} />)}
          </div>
        )}
      </div>

      <div className="overview-grid one">
        <div className="section">
          <div className="section-head">
            <h2>服务器</h2>
            <span className={'status ' + (data.online ? 'online' : 'offline')}>
              <span className="led" />
              {data.online ? '在线' : '离线'}
            </span>
          </div>
          <div className={'facts facts-2' + (member ? ' facts-solo' : '')}>
            <div className="fact"><div className="k">名称</div><div className="v">{data.server?.name || '—'}</div></div>
            {!member && (
              <>
                <div className="fact"><div className="k">版本</div><div className="v num">{data.server?.version || '—'}</div></div>
                <div className="fact"><div className="k">系统</div><div className="v">{data.server?.os || '—'}</div></div>
                <div className="fact"><div className="k">接口延迟</div><div className="v num">{data.latencyMs} ms</div></div>
              </>
            )}
            {!member && (
              <>
                <div className="fact"><div className="k">面板成员</div><div className="v num">{data.panel.members} 人</div></div>
                <div className="fact"><div className="k">转码会话</div><div className="v num">{data.sessions.transcoding} 个</div></div>
              </>
            )}
          </div>
          <div className="server-line">
            <span className="mono">{address || '—'}</span>
            <button className="btn btn-ghost btn-sm" onClick={() => copy(address, 'emby')} disabled={!address}>
              {copied === 'emby' ? '已复制' : '复制'}
            </button>
          </div>
          {!member && (
            <div className="server-line">
              <span className="mono">{data.server?.panelUrl || '—'}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => copy(data.server?.panelUrl || '', 'panel')}>
                {copied === 'panel' ? '已复制' : '复制'}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

function Watch({ w, member }: { w: WatchRow; member?: boolean }) {
  const name = w.series
    ? w.series + (w.season ? ' S' + w.season : '') + (w.episode ? 'E' + w.episode : '')
    : w.title
  function clock(sec: number): string {
    const total = Math.max(0, Math.round(sec || 0))
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const s = total % 60
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
    return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0')
  }
  return (
    <div className="watch-row">
      {w.itemId ? (
        <img className="watch-poster" src={'/api/img/' + w.itemId + '?h=120'} alt="" loading="lazy" />
      ) : (
        <div className="watch-poster blank" />
      )}
      <div>
        <div className="watch-title">{name}</div>
        <div className="watch-sub">
          {w.user} · {w.client || w.device || '未知播放器'}{!member && w.remote ? ' · ' + w.remote : ''}
        </div>
        <div className="watch-bar">
          <i style={{ width: (w.percent ?? 0) + '%' }} />
        </div>
      </div>
      <div className="watch-meta num">
        {w.runtimeSec
          ? clock(w.positionSec) + ' / ' + clock(w.runtimeSec)
          : w.percent !== null
            ? w.percent + '%'
            : '—'}
      </div>
      <div className="watch-tags">
        {w.paused && <span className="tag tag-warn">暂停</span>}
        {w.mode !== '直连' && <span className="tag tag-warn">{w.mode}</span>}
      </div>
    </div>
  )
}
