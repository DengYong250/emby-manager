import { useEffect, useState } from 'react'
import { api, ApiError, Invite } from '../api'
import { EmptyState } from '../components/EmptyState'

const STATE_LABEL: Record<string, [string, string]> = {
  available: ['可用', 'tag-ok'],
  used_up: ['已用完', 'tag-dead'],
  expired: ['已过期', 'tag-dead'],
  revoked: ['已作废', 'tag-warn'],
}

type CopyTarget = 'code' | 'link'

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Clipboard API may be unavailable when the panel is open over HTTP.
    const active = document.activeElement
    const field = document.createElement('textarea')
    field.value = text
    field.readOnly = true
    field.style.cssText = 'position: fixed; inset: 0 auto auto 0; opacity: 0; pointer-events: none'
    document.body.append(field)
    try {
      field.focus({ preventScroll: true })
      field.select()
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      field.remove()
      if (active instanceof HTMLElement) active.focus({ preventScroll: true })
    }
  }
}

export default function Invites() {
  const [rows, setRows] = useState<Invite[]>([])
  const [note, setNote] = useState('')
  const [maxUses, setMaxUses] = useState(1)
  const [days, setDays] = useState(7)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copyResult, setCopyResult] = useState<{ id: number; target: CopyTarget; ok: boolean } | null>(null)
  const [deleting, setDeleting] = useState<number | null>(null)

  async function load() {
    try {
      setRows(await api<Invite[]>('/api/admin/invites'))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
    }
  }

  useEffect(() => { load() }, [])

  useEffect(() => {
    if (!copyResult) return
    const timer = window.setTimeout(() => setCopyResult(null), 1600)
    return () => window.clearTimeout(timer)
  }, [copyResult])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await api('/api/admin/invites', {
        method: 'POST',
        body: JSON.stringify({ maxUses: Number(maxUses), expiresInDays: Number(days), note: note.trim() || undefined }),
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

  async function copy(r: Invite, target: CopyTarget) {
    const ok = await copyText(target === 'code' ? r.code : r.url)
    setCopyResult({ id: r.id, target, ok })
  }

  return (
    <div className="page">
      <div className="page-head"><h1>邀请码</h1></div>
      <div className="section">
        <div className="section-head">
          <h2>生成邀请码</h2>
        </div>
        <form className="invite-form" onSubmit={create}>
          <label className="field invite-note-field">
            <span>用户备注（可选）</span>
            <input maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} />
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

      <div className="invite-list">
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
                  <th className="table-action-tail">操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const [label, cls] = STATE_LABEL[r.state] || ['未知', 'tag-dead']
                  const copyLabel = (target: CopyTarget, fallback: string) =>
                    copyResult?.id === r.id && copyResult.target === target
                      ? (copyResult.ok ? '已复制' : '复制失败') : fallback
                  return (
                    <tr key={r.id}>
                      <td className="cell-main" data-label="邀请码">
                        <div className="code">{r.code}</div>
                        <div className="invite-sub">
                          <span className={'tag ' + cls}>{label}</span>
                        </div>
                      </td>
                      <td className="muted tiny num" data-label="使用情况">
                        <span className="invite-usage">
                          {r.used_count} / {r.max_uses} 次
                          <span className="invite-exp">
                            {' · '}
                            {r.expires_at ? new Date(r.expires_at).toLocaleDateString('zh-CN') + ' 到期' : '永久有效'}
                          </span>
                        </span>
                      </td>
                      <td className="table-action-tail" data-label="操作">
                        <div className="row-actions">
                          <button type="button" className="btn btn-ghost btn-sm invite-copy-code" aria-live="polite" onClick={() => copy(r, 'code')}>
                            {copyLabel('code', '复制邀请码')}
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm invite-copy-link" aria-live="polite" onClick={() => copy(r, 'link')}>
                            {copyLabel('link', '复制链接')}
                          </button>
                          {r.state === 'available' && (
                            <button className="btn btn-ghost btn-sm" onClick={() => revoke(r.id)}>作废</button>
                          )}
                          <button
                            className="btn danger btn-sm"
                            disabled={deleting === r.id}
                            onClick={() => remove(r)}
                          >
                            {deleting === r.id ? '删除中…' : '删除'}
                          </button>
                        </div>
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
