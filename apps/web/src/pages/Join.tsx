import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../api'

interface Info { valid: boolean; remaining?: number; expiresAt?: string | null; reason?: string }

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
      setInfo({ valid: false, reason: e instanceof ApiError ? e.message : '校验失败' })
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
            <div className="brand-sub">Private cinema</div>
          </div>
        </div>

        <div className="split-hero">
          <h1>填一条邀请码，<br />领走你的座位。</h1>
          <p>电影、剧集、动漫、纪录片，一个账号全部可见。手机、平板、电视、电脑都能直接播放，看到哪一集，下次从哪一集接着看。</p>
        </div>

        <div className="split-meta">
          <div>
            <div className="k">服务器</div>
            <div className="v">DY · 4.8.11</div>
          </div>
          <div>
            <div className="k">媒体库</div>
            <div className="v">电视剧 / 电影 / 动漫 / 纪录片</div>
          </div>
          <div>
            <div className="k">登录方式</div>
            <div className="v">Emby 账号</div>
          </div>
        </div>
      </div>

      <div className="split-form">
        <div className="form-col">
          <h2>创建账号</h2>

              <form onSubmit={submit}>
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
                      required
                    />
                    <button type="button" className="btn btn-ghost" onClick={() => verify(code)} disabled={verifying || !code.trim()}>
                      {verifying ? '校验中' : '校验'}
                    </button>
                  </div>
                  <div className={'code-state' + (info ? (info.valid ? ' ok' : ' bad') : '')}>
                    {info
                      ? info.valid
                        ? '邀请码可用' + (info.remaining ? ' · 剩余 ' + info.remaining + ' 次' : '')
                        : info.reason || '邀请码不可用'
                      : ''}
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="username">用户名</label>
                  <input
                    id="username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="2-20 位，字母 / 数字 / 中文"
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
                  <input id="confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="再输入一次" autoComplete="new-password" required />
                </div>

                {error && <div className="alert alert-error">{error}</div>}

                <button className="btn btn-accent btn-block" disabled={busy || !username || !password}>
                  {busy ? '正在创建…' : '创建账号'}
                </button>
              </form>
          <div className="form-foot">
            已经有账号？<a className="link" href="/login">直接登录</a>
          </div>
        </div>
      </div>
    </div>
  )
}
