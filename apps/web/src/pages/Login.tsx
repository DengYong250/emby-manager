import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api, ApiError } from '../api'
import { AccessFrame } from '../components/AccessFrame'
import { announceSessionChange } from '../pageData'

interface LoginResult {
  ok: boolean
  role: 'admin' | 'member'
  name: string
}

export default function Login() {
  const nav = useNavigate()
  const loc = useLocation()
  const notice = (loc.state as { notice?: string } | null)?.notice
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  // 面板还没初始化：先去向导，别让人对着登录框猜密码
  useEffect(() => {
    let alive = true
    api<{ needsSetup: boolean }>('/api/setup/status')
      .then((r) => {
        if (alive && r.needsSetup) nav('/setup', { replace: true })
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [nav])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const r = await api<LoginResult>('/api/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      })
      announceSessionChange()
      if (r.role === 'admin') nav('/admin', { replace: true })
      else nav('/overview', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '网络异常，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AccessFrame title="登录" alternate={{ to: '/sign-up', label: '用邀请码注册' }}>
      {notice && <div className="alert alert-ok" role="status">{notice}</div>}
      <form className="access-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="user">用户名</label>
          <input
            id="user"
            autoFocus
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
        </div>
        <div className="field">
          <label htmlFor="pwd">密码</label>
          <input
            id="pwd"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </div>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !password}>
          {busy ? '正在验证…' : '登录'}
        </button>
      </form>
    </AccessFrame>
  )
}
