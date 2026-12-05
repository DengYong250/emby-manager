import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, ApiError } from '../api'

interface SetupStatus {
  needsSetup: boolean
  adminUser: string
  emby: { baseUrl: string; apiKeySet: boolean }
}

interface TestOk {
  ok: boolean
  name: string
  version: string
  os?: string
}

export default function Setup() {
  const nav = useNavigate()
  const [checking, setChecking] = useState(true)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [ok, setOk] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    api<SetupStatus>('/api/setup/status')
      .then((r) => {
        if (!alive) return
        if (!r.needsSetup) {
          nav('/login', { replace: true })
          return
        }
        setUsername(r.adminUser)
        setBaseUrl(r.emby.baseUrl || '')
        setChecking(false)
      })
      .catch(() => {
        if (alive) {
          setError('读不到初始化状态，刷新页面再试')
          setChecking(false)
        }
      })
    return () => {
      alive = false
    }
  }, [nav])

  async function test() {
    setOk('')
    setError('')
    setBusy('test')
    try {
      const r = await api<TestOk>('/api/setup/test', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: baseUrl.trim(), apiKey: apiKey.trim() || undefined }),
      })
      setOk('连上了：' + r.name + ' · Emby ' + r.version + (r.os ? ' · ' + r.os : ''))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '测试失败，检查地址和网络')
    } finally {
      setBusy(null)
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setOk('')
    setError('')
    if (password !== confirm) {
      setError('两次输入的密码不一样')
      return
    }
    setBusy('save')
    try {
      await api<{ ok: boolean; connected: boolean; detail: string }>('/api/setup', {
        method: 'POST',
        body: JSON.stringify({
          username: username.trim(),
          password,
          baseUrl: baseUrl.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
        }),
      })
      nav('/admin', { replace: true })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '初始化失败，请重试')
    } finally {
      setBusy(null)
    }
  }

  if (checking) {
    return (
      <div className="route-loading" role="status" aria-live="polite">
        正在检查面板状态…
      </div>
    )
  }

  return (
    <div className="split">
      <div className="split-copy">
        <div className="split-brand">
          <div className="brand-mark">DY</div>
          <div>
            <div className="brand-name">DY 影库</div>
            <div className="brand-sub">Setup</div>
          </div>
        </div>
        <div className="split-hero">
          <h1>第一次见，<br />先配两件事。</h1>
          <p>这个面板不再依赖配置文件：管理员账号、Emby 地址和 API Key 都在这里填一次，之后存在面板自己的数据库里，随时能在设置页改。</p>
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
            <div className="k">第 1 步</div>
            <div className="v">管理员账号</div>
          </div>
          <div>
            <div className="k">第 2 步</div>
            <div className="v">Emby 连接</div>
          </div>
          <div>
            <div className="k">之后</div>
            <div className="v">设置页随时改</div>
          </div>
        </div>
      </div>

      <div className="split-form">
        <div className="form-col">
          <h2>初始化面板</h2>
          <p className="hint">填好就能进管理后台。Emby 那几步可以先跳过，进面板后在「设置」里补。</p>

          <form onSubmit={submit}>
            <div className="field">
              <label htmlFor="su-user">管理员账号</label>
              <input
                id="su-user"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="2～32 个字符"
                autoComplete="username"
                required
              />
            </div>
            <div className="field">
              <label htmlFor="su-pwd">管理员密码</label>
              <input
                id="su-pwd"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 8 位"
                autoComplete="new-password"
                minLength={8}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="su-pwd2">再输一次密码</label>
              <input
                id="su-pwd2"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="确认密码"
                autoComplete="new-password"
                required
              />
            </div>

            <div className="form-note">
              <span className="tiny muted">下面填 Emby，可以先空着。</span>
            </div>

            <div className="field">
              <label htmlFor="su-url">Emby 地址</label>
              <input
                id="su-url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:8096 或 https://emby.example.com"
                autoComplete="off"
                spellCheck={false}
              />
            </div>
            <div className="field">
              <label htmlFor="su-key">Emby API Key</label>
              <input
                id="su-key"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Emby 后台 → 设置 → 高级 → API 密钥"
                autoComplete="off"
                spellCheck={false}
              />
            </div>

            {ok && <div className="alert alert-ok">{ok}</div>}
            {error && <div className="alert alert-error">{error}</div>}

            <div className="settings-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={test}
                disabled={busy !== null || !baseUrl.trim()}
              >
                {busy === 'test' ? '测试中…' : '测试 Emby 连接'}
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy !== null || !username.trim() || password.length < 8}>
                {busy === 'save' ? '正在初始化…' : '完成初始化'}
              </button>
            </div>
          </form>

          <div className="form-foot">初始化只能做一次。之后改密码去「设置 → 管理员账号」。</div>
        </div>
      </div>
    </div>
  )
}
