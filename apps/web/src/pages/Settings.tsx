import { useEffect, useState } from 'react'
import { api, ApiError } from '../api'

interface SettingsData {
  baseUrl: string
  baseUrlSource: 'panel' | 'env'
  apiKeySet: boolean
  apiKeyMasked: string
  apiKeySource: 'panel' | 'env'
  panelUrl: string
  adminUser: string
  tmdbConfigured: boolean
  tmdb?: {
    configured: boolean
    source: 'panel' | 'env' | 'none'
    apiKeySet: boolean
    apiKeyMasked: string
    readTokenSet: boolean
    readTokenMasked: string
  }
}

interface TestOk {
  ok: boolean
  baseUrl: string
  name: string
  version: string
  os: string
}

export default function Settings() {
  const [data, setData] = useState<SettingsData | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [ok, setOk] = useState('')
  const [error, setError] = useState('')
  const [curPwd, setCurPwd] = useState('')
  const [newUser, setNewUser] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [acctBusy, setAcctBusy] = useState(false)
  const [acctOk, setAcctOk] = useState('')
  const [acctError, setAcctError] = useState('')
  const [tmdbKey, setTmdbKey] = useState('')
  const [tmdbToken, setTmdbToken] = useState('')
  const [tmdbBusy, setTmdbBusy] = useState(false)
  const [tmdbOk, setTmdbOk] = useState('')
  const [tmdbError, setTmdbError] = useState('')

  async function load() {
    try {
      const r = await api<SettingsData>('/api/admin/settings')
      setData(r)
      setBaseUrl(r.baseUrl)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '加载失败')
    }
  }

  useEffect(() => { load() }, [])

  async function test() {
    setOk('')
    setError('')
    setBusy('test')
    try {
      const r = await api<TestOk>('/api/admin/settings/test', {
        method: 'POST',
        body: JSON.stringify({ baseUrl, apiKey: apiKey.trim() || undefined }),
      })
      setOk('连接成功：' + r.name + ' · Emby ' + r.version + (r.os ? ' · ' + r.os : ''))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '测试失败')
    } finally {
      setBusy(null)
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setOk('')
    setError('')
    setBusy('save')
    try {
      const r = await api<{ ok: boolean; connected: boolean; detail: string; keyChanged: boolean }>('/api/admin/settings', {
        method: 'POST',
        body: JSON.stringify({ baseUrl, apiKey: apiKey.trim() || undefined }),
      })
      setApiKey('')
      await load()
      if (r.connected) setOk('已保存，连接正常：' + r.detail + (r.keyChanged ? ' · API Key 已更新' : ''))
      else setError('已保存，但目前连不上：' + r.detail)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setBusy(null)
    }
  }

  async function saveAccount(e: React.FormEvent) {
    e.preventDefault()
    setAcctOk('')
    setAcctError('')
    setAcctBusy(true)
    try {
      const r = await api<{ ok: boolean; adminUser: string }>('/api/admin/account', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword: curPwd,
          username: newUser.trim() || undefined,
          newPassword: newPwd || undefined,
        }),
      })
      setCurPwd('')
      setNewUser('')
      setNewPwd('')
      await load()
      setAcctOk('已保存，下次登录用 ' + r.adminUser)
    } catch (e) {
      setAcctError(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setAcctBusy(false)
    }
  }

  async function saveTmdb(e: React.FormEvent) {
    e.preventDefault()
    setTmdbOk('')
    setTmdbError('')
    setTmdbBusy(true)
    try {
      await api('/api/admin/settings/tmdb', {
        method: 'POST',
        body: JSON.stringify({ apiKey: tmdbKey.trim() || undefined, readToken: tmdbToken.trim() || undefined }),
      })
      setTmdbKey('')
      setTmdbToken('')
      await load()
      setTmdbOk('已保存，求片搜索现在可以用 TMDB 了')
    } catch (e) {
      setTmdbError(e instanceof ApiError ? e.message : '保存失败')
    } finally {
      setTmdbBusy(false)
    }
  }

  async function clearTmdb() {
    if (!window.confirm('清除面板里保存的 TMDB 凭据？如果 .env 里还有旧配置，会继续用那一份。')) return
    setTmdbOk('')
    setTmdbError('')
    setTmdbBusy(true)
    try {
      await api('/api/admin/settings/tmdb', { method: 'POST', body: JSON.stringify({ clear: true }) })
      setTmdbKey('')
      setTmdbToken('')
      await load()
      setTmdbOk('已清除面板里保存的 TMDB 凭据')
    } catch (e) {
      setTmdbError(e instanceof ApiError ? e.message : '清除失败')
    } finally {
      setTmdbBusy(false)
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>把面板接到你的库上。</h1>
        <p className="lede">Emby 连接、TMDB 凭据和管理员账号都存在面板自己的数据库里，保存后立即生效，不用改任何配置文件。</p>
      </div>

      <div className="settings-grid">
      <div className="section">
        <div className="section-head">
          <h2>Emby 连接</h2>
          {data && (
            <span className={'tag ' + (data.apiKeySet ? 'tag-ok' : 'tag-dead')}>
              {data.apiKeySet ? 'Key 已配置' : 'Key 未配置'}
            </span>
          )}
        </div>

        <form className="settings-form" onSubmit={save}>
          <label className="field">
            <span>Emby 地址</span>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://emby.example.com"
              autoComplete="off"
              spellCheck={false}
              required
            />
          </label>

          <label className="field">
            <span>API Key</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={data?.apiKeySet ? '已配置 ' + data.apiKeyMasked + '，留空表示不修改' : '还没有配置'}
              autoComplete="new-password"
              spellCheck={false}
            />
          </label>
          {data && <div className="form-note">
            <span className={'tag ' + (data.apiKeySource === 'panel' ? 'tag-ok' : 'tag-dead')}>
              {data.apiKeySource === 'panel' ? '来自面板' : '来自 .env（旧配置）'}
            </span>
            <span className="tiny muted">Key 存在服务端数据库，不回显明文。</span>
          </div>}

          {ok && <div className="alert alert-ok">{ok}</div>}
          {error && <div className="alert alert-error">{error}</div>}

          <div className="settings-actions">
            <button type="button" className="btn btn-ghost" onClick={test} disabled={busy !== null || !baseUrl.trim()}>
              {busy === 'test' ? '测试中…' : '测试连接'}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy !== null || !baseUrl.trim()}>
              {busy === 'save' ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>TMDB（求片搜索）</h2>
          {data?.tmdb && (
            <span className={'tag ' + (data.tmdb.configured ? 'tag-ok' : 'tag-dead')}>
              {data.tmdb.configured ? '已配置' : '未配置'}
            </span>
          )}
        </div>
        <form className="settings-form" onSubmit={saveTmdb}>
          <label className="field">
            <span>API Key（v3）</span>
            <input
              type="password"
              value={tmdbKey}
              onChange={(e) => setTmdbKey(e.target.value)}
              placeholder={data?.tmdb?.apiKeySet ? '已配置 ' + data.tmdb.apiKeyMasked + '，留空表示不修改' : 'TMDB 后台 → 设置 → API → API Key (v3 auth)'}
              autoComplete="new-password"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>Read Token（v4）</span>
            <input
              type="password"
              value={tmdbToken}
              onChange={(e) => setTmdbToken(e.target.value)}
              placeholder={data?.tmdb?.readTokenSet ? '已配置 ' + data.tmdb.readTokenMasked + '，留空表示不修改' : 'TMDB 后台 → 设置 → API → API 读访问令牌 (v4 auth)'}
              autoComplete="new-password"
              spellCheck={false}
            />
          </label>
          <div className="form-note">
            <span className="tiny muted">两个填一个就行，Read Token 优先。密钥存在服务端数据库，不回显明文。</span>
          </div>
          {tmdbOk && <div className="alert alert-ok">{tmdbOk}</div>}
          {tmdbError && <div className="alert alert-error">{tmdbError}</div>}
          <div className="settings-actions">
            {data?.tmdb?.source === 'panel' && (
              <button type="button" className="btn btn-ghost" onClick={clearTmdb} disabled={tmdbBusy}>
                清除
              </button>
            )}
            <button type="submit" className="btn btn-primary" disabled={tmdbBusy || (!tmdbKey.trim() && !tmdbToken.trim())}>
              {tmdbBusy ? '保存中…' : '保存'}
            </button>
          </div>
        </form>
      </div>

      <div className="section">
        <div className="section-head">
          <h2>管理员账号</h2>
          <span className="sub">{data?.adminUser || '—'}</span>
        </div>
        <form className="settings-form" onSubmit={saveAccount}>
          <label className="field">
            <span>当前密码</span>
            <input
              type="password"
              value={curPwd}
              onChange={(e) => setCurPwd(e.target.value)}
              placeholder="改账号或密码前先确认身份"
              autoComplete="current-password"
              required
            />
          </label>
          <label className="field">
            <span>新账号名（留空不改）</span>
            <input
              value={newUser}
              onChange={(e) => setNewUser(e.target.value)}
              placeholder={data?.adminUser || ''}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>新密码（留空不改）</span>
            <input
              type="password"
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              placeholder="至少 8 位"
              autoComplete="new-password"
            />
          </label>
          {acctOk && <div className="alert alert-ok">{acctOk}</div>}
          {acctError && <div className="alert alert-error">{acctError}</div>}
          <div className="settings-actions">
            <button type="submit" className="btn btn-primary" disabled={acctBusy || !curPwd || (!newUser.trim() && !newPwd)}>
              {acctBusy ? '保存中…' : '保存账号'}
            </button>
          </div>
        </form>
      </div>

      <div className="settings-side">
      <div className="section">
        <div className="section-head">
          <h2>相关信息</h2>
          <span className="sub">只读</span>
        </div>
        <div className="facts facts-1">
          <div className="fact">
            <div className="k">面板地址</div>
            <div className="v mono">{data?.panelUrl || '—'}</div>
          </div>
          <div className="fact">
            <div className="k">配置来源</div>
            <div className="v">{data ? (data.baseUrlSource === 'panel' ? '面板设置' : '.env 文件（旧配置）') : '—'}</div>
          </div>
          <div className="fact">
            <div className="k">TMDB（求片搜索）</div>
            <div className="v">{data?.tmdb ? (data.tmdb.configured ? (data.tmdb.source === 'panel' ? '已配置（面板）' : '已配置（.env）') : '未配置') : '—'}</div>
          </div>
        </div>
        {data?.baseUrl && (
          <a className="btn btn-ghost btn-sm settings-open" href={data.baseUrl} target="_blank" rel="noreferrer">
            打开 Emby 网页版 ↗
          </a>
        )}
      </div>

      <div className="section">
        <div className="section-head">
          <h2>API Key 在哪</h2>
        </div>
        <p className="setting-tip">Emby 后台 → 设置 → 高级 → API 密钥 → 新建。填进这里后，面板与求片海报都会用它。</p>
      </div>
      </div>
      </div>
    </div>
  )
}
