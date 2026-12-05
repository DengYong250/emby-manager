import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { api, ApiError } from '../api'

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
      if (r.role === 'admin') nav('/admin', { replace: true })
      else nav('/overview', { replace: true })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '网络异常，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="split">
      <div className="split-copy">
        <div className="split-brand">
          <div className="brand-mark">DY</div>
          <div>
            <div className="brand-name">DY 影库</div>
            <div className="brand-sub">Panel</div>
          </div>
        </div>
        <div className="split-hero">
          <h1>一把钥匙，<br />两处落座。</h1>
          <p>成员看片单与观影记录，管理员管片库、邀请码和成员。同一个入口，看到什么由角色决定。</p>
          <ul className="split-shelf" aria-hidden="true">
            <li><i /></li>
            <li><i /></li>
            <li><i /></li>
            <li><i /></li>
            <li><i /></li>
          </ul>
        </div>

        <div className="split-meta">
          <div>
            <div className="k">服务器</div>
            <div className="v">DY · 4.8.11</div>
          </div>
          <div>
            <div className="k">角色</div>
            <div className="v">成员 / 管理员</div>
          </div>
          <div>
            <div className="k">入口</div>
            <div className="v">邀请码注册</div>
          </div>
        </div>
      </div>

      <div className="split-form">
        <div className="form-col">
          <h2>登录</h2>
          <p className="hint">用 Emby 账号登录。没有账号？找管理员要一条邀请码。</p>
          {notice && <div className="alert alert-ok">{notice}</div>}
          <form onSubmit={submit}>
            <div className="field">
              <label htmlFor="user">用户名</label>
              <input
                id="user"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="用户名"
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
                placeholder="••••••••"
                autoComplete="current-password"
                required
              />
            </div>
            {error && <div className="alert alert-error">{error}</div>}
            <button type="submit" className="btn btn-primary btn-block" disabled={busy || !password}>
              {busy ? '正在验证…' : '登录'}
            </button>
          </form>
          <div className="form-foot">
            还没有账号？<a className="link" href="/sign-up">用邀请码注册</a>　·　忘记密码找管理员
          </div>
        </div>
      </div>
    </div>
  )
}
