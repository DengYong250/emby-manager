import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../api'
import { AccessFrame } from '../components/AccessFrame'

interface Info { valid: boolean; remaining?: number; expiresAt?: string | null; reason?: string }

function inviteError(error: unknown, fallback: string): { message: string; unusable: boolean } {
  if (!(error instanceof ApiError)) return { message: fallback, unusable: false }
  const unusable = error.status === 404 || error.status === 410
  return { message: unusable ? '邀请码无效' : error.message, unusable }
}

export default function Join() {
  const params = useParams()
  const nav = useNavigate()
  const [code, setCode] = useState((params.code || '').toUpperCase())
  const [info, setInfo] = useState<Info | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function verify(raw: string) {
    const value = raw.trim().toUpperCase()
    if (!value) { setInfo(null); return }
    setVerifying(true)
    setError('')
    try {
      const r = await api<Info>('/api/invites/' + encodeURIComponent(value))
      setInfo(r)
    } catch (e) {
      const { message } = inviteError(e, '校验失败')
      setInfo({ valid: false, reason: message })
    } finally {
      setVerifying(false)
    }
  }

  useEffect(() => {
    if (params.code) verify(params.code)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (!info?.valid) {
      await verify(code)
      setError('请先确认邀请码可用')
      return
    }
    if (password.length < 6) return setError('密码至少 6 位')
    if (password !== confirm) return setError('两次输入的密码不一致')
    setBusy(true)
    try {
      const r = await api<{ ok: boolean; name: string; serverUrl: string }>('/api/register', {
        method: 'POST',
        body: JSON.stringify({ code: code.trim().toUpperCase(), username, password }),
      })
      nav('/login', { replace: true, state: { notice: '账号「' + r.name + '」已创建，请用新账号登录。' } })
    } catch (err) {
      const { message, unusable } = inviteError(err, '网络异常，请重试')
      if (unusable) setInfo({ valid: false, reason: message })
      else setError(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccessFrame title="创建账号" alternate={{ to: '/login', label: '返回登录' }}>
      <form className="access-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="code">邀请码</label>
          <div className="code-row">
            <input
              id="code"
              className="mono"
              value={code}
              onChange={(e) => { setCode(e.target.value.toUpperCase()); setInfo(null) }}
              onBlur={() => verify(code)}
              placeholder="8 位邀请码"
              maxLength={12}
              autoComplete="off"
              aria-describedby="invite-state"
              required
            />
            <button type="button" className="btn btn-ghost" onClick={() => verify(code)} disabled={verifying || !code.trim()}>
              {verifying ? '校验中' : '校验'}
            </button>
          </div>
          <div id="invite-state" role="status" className={'code-state' + (info ? (info.valid ? ' ok' : ' bad') : '')}>
            {info
              ? info.valid
                ? '邀请码可用' + (info.remaining ? ' · 剩余 ' + info.remaining + ' 次' : '')
                : info.reason || '邀请码无效'
              : ''}
          </div>
        </div>

        <div className="field">
          <label htmlFor="username">用户名</label>
          <input
            id="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="2–20 位"
            maxLength={20}
            autoComplete="username"
            required
          />
        </div>
        <div className="field">
          <label htmlFor="password">密码</label>
          <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="至少 6 位" autoComplete="new-password" required />
        </div>
        <div className="field">
          <label htmlFor="confirm">确认密码</label>
          <input id="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
        </div>

        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !username || !password}>
          {busy ? '正在创建…' : '创建账号'}
        </button>
      </form>
    </AccessFrame>
  )
}
