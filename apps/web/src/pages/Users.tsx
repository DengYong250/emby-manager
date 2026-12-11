import { useState } from 'react'
import { api, ApiError, type ProfileAvatar } from '../api'
import { Avatar } from '../components/Avatar'
import { EmptyState } from '../components/EmptyState'
import { Icon } from '../components/Icon'
import { SearchField } from '../components/plaza'
import { SegmentIcon } from '../components/SegmentIcon'
import { usePageData, usePageDataCache } from '../pageData'

const ENDPOINT = '/api/admin/users'

export interface Member {
  id: string
  name: string
  avatar: ProfileAvatar | null
  role: string
  isAdmin: boolean
  disabled: boolean
  hasPassword: boolean
  expiresAt: string | null
  expired: boolean
  createdAt: string | null
  lastSeenAt: string | null
  lastLogin: string | null
  inviteCode: string | null
  inviteNote: string | null
  online: boolean
  nowPlaying: string | null
}

function fmt(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

function MemberSkeleton() {
  return <>
    <span className="sr-only" role="status">正在加载成员</span>
    <div className="member-grid member-placeholder" aria-hidden="true">
      {Array.from({ length: 4 }, (_, index) => (
        <div className="member-card" key={index}>
          <div className="member-top">
            <span className="skeleton sk-member-avatar" />
            <div className="member-id">
              <span className="skeleton skeleton-line sk-member-name" />
              <span className="skeleton skeleton-line sk-member-info" />
            </div>
          </div>
          <span className="member-tag skeleton skeleton-line sk-member-tag" />
          <div className="member-now"><span className="skeleton skeleton-line sk-member-info" /></div>
          <div className="member-actions">
            <span className="skeleton sk-small-control" /><span className="skeleton sk-small-control" />
            <span className="skeleton sk-small-control" /><span className="skeleton sk-small-control" />
          </div>
        </div>
      ))}
    </div>
  </>
}

export default function Users() {
  const cache = usePageDataCache()
  const { data: rows, error: loadError, loading, fetching, refresh } = usePageData<Member[]>(ENDPOINT)
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<'all' | 'admin' | 'active'>('all')
  const [modal, setModal] = useState<{ kind: 'password' | 'expires'; user: Member } | null>(null)

  function modalDone(text: string) {
    setModal(null)
    setMsg(text)
    setError('')
    void cache.invalidate(ENDPOINT)
  }

  async function act(kind: string, user: Member, run: () => Promise<unknown>) {
    setBusy(user.id + kind)
    setError('')
    setMsg('')
    try {
      await run()
      await cache.invalidate(ENDPOINT)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '操作失败')
    } finally {
      setBusy('')
    }
  }

  function toggle(user: Member) {
    const next = !user.disabled
    if (next && !window.confirm('停用「' + user.name + '」？该账号将立刻无法登录和播放。')) return
    return act('disabled', user, () =>
      api('/api/admin/users/' + user.id + '/disabled', { method: 'POST', body: JSON.stringify({ disabled: next }) }),
    )
  }

  function remove(user: Member) {
    if (!window.confirm('删除「' + user.name + '」？会同时删除该 Emby 账号，无法恢复。')) return
    return act('delete', user, () => api('/api/admin/users/' + user.id, { method: 'DELETE' }))
  }

  const WEEK = 7 * 864e5
  const active = (r: Member) =>
    r.online || (!!r.lastSeenAt && Date.now() - new Date(r.lastSeenAt).getTime() < WEEK)
  const adminCount = (rows || []).filter((r) => r.isAdmin).length
  const activeCount = (rows || []).filter(active).length
  const search = query.trim().toLowerCase()
  const visible = (rows || []).filter((r) => {
    if (tab === 'admin' && !r.isAdmin) return false
    if (tab === 'active' && !active(r)) return false
    return !search || r.name.toLowerCase().includes(search) || r.inviteNote?.toLowerCase().includes(search)
  })

  return (
    <div className="page plaza-page">
      <div className="page-head"><h1>用户</h1></div>
      <div className="board-tools plaza-filters" aria-label="成员筛选">
        <div className="segments filter-strip" role="group" aria-label="按成员类型筛选">
          {([
            ['all', '总用户', rows ? rows.length : 0, 'users', 'sky'],
            ['admin', '管理员', adminCount, 'shield', 'amber'],
            ['active', '活跃用户', activeCount, 'activity', 'emerald'],
          ] as const).map(([key, label, n, icon, tone]) => (
            <button
              key={key}
              type="button"
              className="segment-option"
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
            >
              <SegmentIcon name={icon} tone={tone} />{label}
              {loading ? <span className="skeleton skeleton-line sk-member-count" aria-hidden="true" /> :
                rows && <span className="tab-count num">{n}</span>}
            </button>
          ))}
        </div>
        <div className="plaza-filters-search">
          <SearchField value={query} onChange={setQuery} placeholder="搜索用户名或备注" label="搜索成员" />
          <button type="button" className="btn btn-ghost btn-sm" disabled={loading || fetching}
            onClick={() => { setError(''); refresh() }}>刷新</button>
        </div>
      </div>

      {(error || loadError) && <div className="alert alert-error" role="alert">{error || loadError}</div>}
      {msg && <div className="alert alert-ok" role="status">{msg}</div>}

      {loading ? <MemberSkeleton /> : !rows ? null : visible.length === 0 ? (
        <EmptyState
          icon="users"
          title={rows.length === 0 ? '还没有成员' : '没有匹配的成员'}
          hint={query ? '换个关键字，或清除筛选。' : '有人用邀请码注册后，会出现在这里。'}
        >
          {(query || tab !== 'all') && (
            <button className="btn btn-ghost btn-sm" onClick={() => { setQuery(''); setTab('all') }}>清除筛选</button>
          )}
        </EmptyState>
      ) : (
        <div className="member-grid" aria-busy={fetching}>
          {visible.map((u) => {
            const note = u.inviteNote ? `(${u.inviteNote})` : ''
            const st = u.disabled
              ? { label: u.expired ? '到期停用' : '已停用', cls: 'tag-warn' }
              : u.expired
                ? { label: '已到期', cls: 'tag-warn' }
                : { label: '正常', cls: 'tag-ok' }
            return (
              <article className="member-card" key={u.id}>
                <div className="member-top">
                  <Avatar name={u.name} avatar={u.avatar} className={u.online ? 'lg on' : 'lg'} />
                  <div className="member-id">
                    <span className="member-name" title={u.name + note}>
                      <span className="member-name-text">
                        {u.name}{note && <span className="member-note">{note}</span>}
                      </span>
                      {u.isAdmin && <em className="admin-chip">管理员</em>}
                      {!u.hasPassword && <em className="muted-chip">无密码</em>}
                    </span>
                    <span className="member-sub">
                      {u.expiresAt ? '有效期至 ' + fmt(u.expiresAt) : '永久有效'}
                      {u.createdAt ? ' · 加入于 ' + fmt(u.createdAt) : ''}
                    </span>
                  </div>
                </div>
                <span className={'tag member-tag ' + st.cls}>{st.label}</span>
                <div className="member-now">
                  <Icon name={u.nowPlaying ? 'plays' : 'clock'} size={14} />
                  <span>{u.nowPlaying ? '正在看 ' + u.nowPlaying : u.lastSeenAt ? '最后活跃 ' + fmt(u.lastSeenAt) : '从未登录'}</span>
                </div>
                <div className="member-actions">
                  {u.isAdmin ? (
                    <span className="tiny muted">管理员账号受保护</span>
                  ) : (
                    <>
                      <button className="btn btn-ghost btn-sm" disabled={busy === u.id + 'disabled'} onClick={() => toggle(u)}>
                        {u.disabled ? '启用' : '停用'}
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setModal({ kind: 'password', user: u })}>改密码</button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setModal({ kind: 'expires', user: u })}>设到期</button>
                      <button className="btn btn-ghost btn-sm danger" onClick={() => remove(u)}>删除</button>
                    </>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}
      {modal && modal.kind === 'password' && (
        <PasswordModal
          user={modal.user}
          onClose={() => setModal(null)}
          onDone={modalDone}
        />
      )}
      {modal && modal.kind === 'expires' && (
        <ExpiresModal
          user={modal.user}
          onClose={() => setModal(null)}
          onDone={modalDone}
        />
      )}
    </div>
  )
}

function PasswordModal({ user, onClose, onDone }: { user: Member; onClose: () => void; onDone: (msg: string) => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (password.length < 6) return setError('密码至少 6 位')
    setBusy(true)
    try {
      await api('/api/admin/users/' + user.id + '/password', { method: 'POST', body: JSON.stringify({ password }) })
      onDone('已更新「' + user.name + '」的密码')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '修改失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>重置密码</h3>
        <label className="field">
          <span>新密码</span>
          <input autoFocus type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="至少 6 位" required />
        </label>
        {error && <div className="alert alert-error" style={{ marginBottom: 0 }}>{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={busy || !password}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </div>
  )
}

const DAY_OPTIONS: Array<[string, number | null]> = [
  ['7 天', 7],
  ['30 天', 30],
  ['90 天', 90],
  ['一年', 365],
  ['永久有效', null],
]

function ExpiresModal({ user, onClose, onDone }: { user: Member; onClose: () => void; onDone: (msg: string) => void }) {
  const [days, setDays] = useState<number | null>(30)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await api('/api/admin/users/' + user.id + '/expires', { method: 'POST', body: JSON.stringify({ days }) })
      onDone(days === null ? '「' + user.name + '」已设为永久有效' : '「' + user.name + '」有效期设为 ' + days + ' 天')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '设置失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h3>设置有效期</h3>
        <div className="chip-row">
          {DAY_OPTIONS.map(([label, value]) => (
            <button
              key={label}
              type="button"
              className={'chip' + (days === value ? ' active' : '')}
              onClick={() => setDays(value)}
            >
              {label}
            </button>
          ))}
        </div>
        {error && <div className="alert alert-error" style={{ marginBottom: 0 }}>{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>取消</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </div>
      </form>
    </div>
  )
}
