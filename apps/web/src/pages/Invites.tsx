import { useEffect, useState } from 'react'
import { api, ApiError, Invite } from '../api'
import { EmptyState } from '../components/EmptyState'

const STATE_LABEL: Record<string, [string, string]> = {
  available: ['可用', 'tag-ok'],
  used_up: ['已用完', 'tag-dead'],
  expired: ['已过期', 'tag-dead'],
  revoked: ['已作废', 'tag-warn'],
}

export default function Invites() {
  const [rows, setRows] = useState<Invite[]>([])
  const [note, setNote] = useState('')
  const [maxUses, setMaxUses] = useState(1)
  const [days, setDays] = useState(7)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<number | null>(null)
  const [deleting, setDeleting] = useState<number | null>(null)

  async function load() {
    try {
      setRows(await api<Invite[]>('/api/admin/invites'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
    }
  }

  useEffect(() => { load() }, [])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await api('/api/admin/invites', {
        method: 'POST',
        body: JSON.stringify({ note: note || undefined, maxUses: Number(maxUses), expiresInDays: Number(days) }),
      })
      setNote('')
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建失败')
    } finally {
      setBusy(false)
    }
  }

  async function revoke(id: number) {
    await api('/api/admin/invites/' + id + '/revoke', { method: 'POST' }).catch(() => null)
    await load()
  }

  async function remove(r: Invite) {
    if (!window.confirm('删除邀请码 ' + r.code + '？已经用它注册的账号不会被删除。')) return
    setError('')
    setDeleting(r.id)
    try {
      await api('/api/admin/invites/' + r.id, { method: 'DELETE' })
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除失败')
    } finally {
      setDeleting(null)
    }
  }

  async function copy(r: Invite) {
    try {
      await navigator.clipboard.writeText(r.url)
      setCopied(r.id)
      setTimeout(() => setCopied(null), 1600)
    } catch {}
  }

  return (
    <div className="page">
      <div className="section">
        <div className="section-head">
          <h2>生成邀请码</h2>
        </div>
        <form className="toolbar" onSubmit={create}>
          <label className="field">
            <span>备注</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：表姐一家" maxLength={120} />
          </label>
          <label className="field">
            <span>可用次数</span>
            <input type="number" min={1} max={50} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} />
          </label>
          <label className="field">
            <span>有效天数</span>
            <input type="number" min={1} max={365} value={days} onChange={(e) => setDays(Number(e.target.value))} />
          </label>
          <button className="btn btn-primary" disabled={busy}>{busy ? '生成中…' : '生成'}</button>
        </form>
        {error && <div className="alert alert-error">{error}</div>}
      </div>

      <div className="section">
        <div className="section-head">
          <h2>全部邀请码</h2>
          <span className="sub num">{rows.length} 条</span>
        </div>
        <div className="table-wrap">
          {rows.length === 0 ? (
            <EmptyState icon="ticket" title="暂无邀请码" hint="用上面的表单生成一条，发给要注册的人。" />
          ) : (
            <table>
              <thead>
                <tr>
                  <th>邀请码</th>
                  <th>使用情况</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const [label, cls] = STATE_LABEL[r.state] || ['未知', 'tag-dead']
                  return (
                    <tr key={r.id}>
                      <td className="cell-main" data-label="邀请码">
                        <div className="code">{r.code}</div>
                        <div className="tiny muted invite-sub">
                          <span className={'tag ' + cls}>{label}</span>
                          {r.note && <span className="invite-note">{r.note}</span>}
                        </div>
                      </td>
                      <td className="muted tiny num" data-label="使用情况">
                        {r.used_count} / {r.max_uses} 次
                        <span className="invite-exp">
                          {' · '}
                          {r.expires_at ? new Date(r.expires_at).toLocaleDateString('zh-CN') + ' 到期' : '永久有效'}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }} data-label="操作">
                        <button className="btn btn-ghost btn-sm" onClick={() => copy(r)}>
                          {copied === r.id ? '已复制' : '复制链接'}
                        </button>
                        {r.state === 'available' && (
                          <button className="btn btn-ghost btn-sm" style={{ marginLeft: 6 }} onClick={() => revoke(r.id)}>作废</button>
                        )}
                        <button
                          className="btn danger btn-sm"
                          style={{ marginLeft: 6 }}
                          disabled={deleting === r.id}
                          onClick={() => remove(r)}
                        >
                          {deleting === r.id ? '删除中…' : '删除'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}
