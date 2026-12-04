import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError } from '../api'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'

interface PlayItem {
  key: string
  itemId: string | null
  title: string
  episode: string | null
  name: string | null
  type: string | null
  poster: string | null
  plays: number
  lastAt: string
  positionSec: number
  runtimeSec: number | null
  percent: number | null
  status: 'done' | 'watching'
  player: string | null
}

interface PlayResp {
  items: PlayItem[]
  total: number
  hours: number
}

function day(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

function clock(sec: number): string {
  const t = Math.max(0, Math.round(sec))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = t % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0')
}

type Kind = 'all' | 'series' | 'movie' | 'playing' | 'done'

const KINDS: Array<{ id: Kind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'series', label: '电视剧' },
  { id: 'movie', label: '电影' },
  { id: 'playing', label: '观看中' },
  { id: 'done', label: '已看完' },
]

export default function Me() {
  const nav = useNavigate()
  const [name, setName] = useState('')
  const [data, setData] = useState<PlayResp | null>(null)
  const [error, setError] = useState('')
  const [kind, setKind] = useState<Kind>('all')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState('')

  const items = useMemo(() => {
    const all = data?.items || []
    const kw = q.trim().toLowerCase()
    return all.filter((r) => {
      if (kind === 'series' && !r.episode) return false
      if (kind === 'movie' && (r.episode || (r.type && r.type !== 'Movie' && r.type !== 'Film'))) return false
      if (kind === 'playing' && r.status !== 'watching') return false
      if (kind === 'done' && r.status !== 'done') return false
      if (kw) {
        const hay = (r.title || '') + ' ' + (r.name || '')
        if (!hay.toLowerCase().includes(kw)) return false
      }
      return true
    })
  }, [data, kind, q])

  useEffect(() => {
    let alive = true
    api<{ loggedIn: boolean; role?: string; name?: string }>('/api/me')
      .then((r) => {
        if (!alive) return
        if (!r.loggedIn) return nav('/login', { replace: true })
        if (r.role === 'admin') return nav('/admin', { replace: true })
        setName(r.name || '')
      })
      .catch(() => nav('/login', { replace: true }))
    api<PlayResp>('/api/me/plays')
      .then((r) => { if (alive) setData(r) })
      .catch((e) => { if (alive) setError(e instanceof ApiError ? e.message : '加载失败') })
    return () => { alive = false }
  }, [nav])

  async function mark(it: PlayItem) {
    const next = it.status === 'done' ? 'watching' : 'done'
    setBusy(it.key)
    setError('')
    try {
      await api('/api/me/plays/mark', {
        method: 'POST',
        body: JSON.stringify({ key: it.key, status: next }),
      })
      setData((d) =>
        d ? { ...d, items: d.items.map((x) => (x.key === it.key ? { ...x, status: next } : x)) } : d,
      )
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="page">
      <div className="page-head">
          <h1>{name ? name + '，这是你的观影记录。' : '这是你的观影记录。'}</h1>
          <p className="lede">
            {data ? `一共播放 ${data.total} 次，累计 ${data.hours} 小时；观看中的条目会保留进度。` : '正在读取你的播放记录。'}
          </p>
        </div>

        <div className="stat-band cols-3">
          <div className="stat stat-ico">
            <div className="stat-ico-tile"><Icon name="plays" /></div>
            <div>
              <div className="stat-k">累计播放</div>
              <div className="stat-v num">{data ? data.total : '—'}<span className="stat-u">次</span></div>
            </div>
          </div>
          <div className="stat stat-ico">
            <div className="stat-ico-tile"><Icon name="clock" /></div>
            <div>
              <div className="stat-k">累计时长</div>
              <div className="stat-v num">{data ? data.hours : '—'}<span className="stat-u">小时</span></div>
            </div>
          </div>
          <div className="stat stat-ico">
            <div className="stat-ico-tile"><Icon name="calendar" /></div>
            <div>
              <div className="stat-k">最近一次</div>
              <div className="stat-v num" style={{ fontSize: 22 }}>
                {data && data.items[0] ? day(data.items[0].lastAt) : '—'}
              </div>
            </div>
          </div>
        </div>

        <div className="lib-bar">
          <div className="chip-row lib-chips">
            {KINDS.map((k) => (
              <button
                key={k.id}
                className={'chip' + (kind === k.id ? ' active' : '')}
                onClick={() => setKind(k.id)}
              >
                {k.label}
              </button>
            ))}
          </div>
          <div className="lib-tools">
            <input
              className="filter-input"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索片名 / 集名…"
              aria-label="搜索观影记录"
            />
          </div>
        </div>

        <div className="section">
          <div className="section-head">
            <h2>最近看过</h2>
            <span className="sub num">{data ? items.length : '—'} 部</span>
          </div>
          {error && <div className="alert alert-error">{error}</div>}
          {!data ? (
            <div className="empty">正在读取…</div>
          ) : items.length === 0 ? (
            <EmptyState icon="plays" title={q ? '没有匹配的记录' : '暂无观影记录'} hint={q ? '换个关键词试试。' : '开始看片后，这里会自己长出记录。'} />
          ) : (
            <div className="history-cards">
              {items.map((r) => (
                <div className="history-card" key={r.key}>
                  {r.poster ? (
                    <img className="history-poster" src={r.poster} alt="" loading="lazy" />
                  ) : (
                    <div className="history-poster blank" />
                  )}
                  <div className="history-main">
                    <div className="history-title" title={r.title}>
                      {r.title}
                      {r.episode && <span className="history-ep"> {r.episode}</span>}
                    </div>
                    <div className="history-sub">
                      {r.name || (r.type === 'Movie' || r.type === 'Film' ? '电影' : '剧集')}
                      {' · '}
                      {r.player || '未知播放器'}
                    </div>
                    <div className="history-when num">
                      {day(r.lastAt)}
                      {r.plays > 1 ? ` · 看过 ${r.plays} 次` : ''}
                    </div>
                    {r.status === 'watching' && (
                      <>
                        {r.percent !== null && (
                          <div className="watch-bar history-bar">
                            <i style={{ width: r.percent + '%' }} />
                          </div>
                        )}
                        <div className="history-progress num">
                          {r.runtimeSec ? `${clock(r.positionSec)} / ${clock(r.runtimeSec)}` : `看到 ${clock(r.positionSec)}`}
                        </div>
                      </>
                    )}
                  </div>
                  <div className="history-side">
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => mark(r)}
                      disabled={busy === r.key}
                    >
                      {busy === r.key ? '保存中…' : r.status === 'done' ? '标记观看中' : '标记已看完'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
      </div>
    </div>
  )
}
