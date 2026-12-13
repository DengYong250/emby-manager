import { useState, type FormEvent, type ReactNode } from 'react'
import { api, ApiError, type DisplaySettings } from '../api'
import WebhookTest from '../components/WebhookTest'
import { copyText } from '../clipboard'
import { Icon } from '../components/Icon'
import { SegmentIcon } from '../components/SegmentIcon'
import { usePageData, usePageDataCache } from '../pageData'

const ENDPOINT = '/api/admin/settings'
const CARDS = {
  emby: { id: 'settings-emby', icon: 'stack', title: 'Emby 连接', description: '面板用这个地址读取媒体和管理用户。' },
  display: { id: 'settings-display', icon: 'library', title: '成员与片库', description: '控制成员看到的地址和片库海报。' },
  tmdb: { id: 'settings-tmdb', icon: 'film', title: 'TMDB 凭据', description: '求片搜索与 TMDB 海报共用。' },
  account: { id: 'settings-account', icon: 'shield', title: '管理员账号', description: '修改账号名或登录密码。' },
  webhook: { id: 'settings-webhook', icon: 'bell', title: 'Emby Webhook', description: '实时同步播放记录。在 Emby 控制台 → 通知 → 添加通知 → Webhooks 中填写以下信息。' },
}

interface EmbySettingsData {
  baseUrl: string
  baseUrlSource: 'panel' | 'env'
  apiKeySet: boolean
  apiKeyMasked: string
  apiKeySource: 'panel' | 'env'
}

interface TmdbSettingsData {
  configured: boolean
  source: 'panel' | 'env' | 'none'
  apiKeySet: boolean
  apiKeyMasked: string
  readTokenSet: boolean
  readTokenMasked: string
}

interface SettingsData extends EmbySettingsData, DisplaySettings {
  panelUrl: string
  adminUser: string
  tmdb: TmdbSettingsData
}

type Feedback = { tone: 'ok' | 'error'; text: string } | null
type Update = (patch: Partial<SettingsData>) => void

function post<T>(path: string, body: unknown) {
  return api<T>(path, { method: 'POST', body: JSON.stringify(body) })
}

function errorText(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function Result({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null
  return <div className={`alert alert-${feedback.tone}`} role={feedback.tone === 'error' ? 'alert' : 'status'}>{feedback.text}</div>
}

function SettingsCard({ id, icon, title, description, meta, children }: {
  id: string
  icon: string
  title: string
  description: string
  meta?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="settings-card" id={id} aria-labelledby={`${id}-title`}>
      <div className="settings-card-head">
        <span className="settings-card-icon"><Icon name={icon} size={19} /></span>
        <div>
          <h2 id={`${id}-title`}>{title}</h2>
          <p>{description}</p>
        </div>
        {meta && <div className="settings-card-meta">{meta}</div>}
      </div>
      {children}
    </section>
  )
}

function EmbySettings({ data, update }: { data: EmbySettingsData; update: Update }) {
  const [draftUrl, setDraftUrl] = useState<string | null>(null)
  const baseUrl = draftUrl ?? data.baseUrl
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [feedback, setFeedback] = useState<Feedback>(null)

  async function send(mode: 'test' | 'save') {
    if (busy || !baseUrl.trim()) return
    setFeedback(null)
    setBusy(mode)
    const body = { baseUrl, apiKey: apiKey.trim() || undefined }
    try {
      if (mode === 'test') {
        const r = await post<{ name: string; version: string; os: string }>(ENDPOINT + '/test', body)
        setFeedback({ tone: 'ok', text: `连接成功：${r.name} · Emby ${r.version}${r.os ? ' · ' + r.os : ''}` })
      } else {
        const { connected, detail, keyChanged, ...saved } = await post<EmbySettingsData & {
          connected: boolean; detail: string; keyChanged: boolean
        }>(ENDPOINT, body)
        update(saved)
        setDraftUrl(null)
        setApiKey('')
        setFeedback(connected
          ? { tone: 'ok', text: '已保存，连接正常：' + detail + (keyChanged ? ' · API Key 已更新' : '') }
          : { tone: 'error', text: '已保存，但目前连不上：' + detail })
      }
    } catch (e) {
      setFeedback({ tone: 'error', text: errorText(e, mode === 'test' ? '测试失败' : '保存失败') })
    } finally {
      setBusy(null)
    }
  }

  return (
    <SettingsCard {...CARDS.emby}
      meta={<span className={`tag ${data.apiKeySet ? 'tag-ok' : 'tag-dead'}`}>{data.apiKeySet ? 'Key 已配置' : 'Key 未配置'}</span>}>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void send('save') }}>
        <label className="field">
          <span>Emby 连接地址</span>
          <input type="url" value={baseUrl} onChange={(e) => setDraftUrl(e.target.value)} placeholder="http://emby:8096"
            autoComplete="off" spellCheck={false} required maxLength={300} disabled={busy !== null} />
        </label>
        <label className="field">
          <span>API Key</span>
          <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
            placeholder={data.apiKeySet ? '已配置 ' + data.apiKeyMasked : '输入 Emby API Key'}
            autoComplete="new-password" spellCheck={false} maxLength={300} disabled={busy !== null} />
        </label>
        <p className="settings-hint">在 Emby 后台「设置 → 高级 → API 密钥」创建。已有密钥时留空不改。</p>
        <Result feedback={feedback} />
        <div className="settings-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void send('test')} disabled={busy !== null || !baseUrl.trim()}>
            {busy === 'test' ? '测试中…' : '测试连接'}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy !== null || !baseUrl.trim()}>
            {busy === 'save' ? '保存中…' : '保存连接'}
          </button>
        </div>
      </form>
    </SettingsCard>
  )
}

function MemberSettings({ data, tmdbReady, update }: { data: DisplaySettings; tmdbReady: boolean; update: Update }) {
  const [draftAddress, setDraftAddress] = useState<string | null>(null)
  const [draftSource, setDraftSource] = useState<DisplaySettings['libraryPosterSource'] | null>(null)
  const address = draftAddress ?? data.embyPublicUrl
  const source = draftSource ?? data.libraryPosterSource
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const changed = address.trim() !== data.embyPublicUrl || source !== data.libraryPosterSource

  async function save(event: FormEvent) {
    event.preventDefault()
    setFeedback(null)
    setBusy(true)
    try {
      const { embyPublicUrl, libraryPosterSource } = await post<DisplaySettings>(ENDPOINT + '/display', {
        embyPublicUrl: address.trim(), libraryPosterSource: source,
      })
      update({ embyPublicUrl, libraryPosterSource })
      setDraftAddress(null)
      setDraftSource(null)
      setFeedback({ tone: 'ok', text: '已保存展示设置，Emby 连接不受影响。' })
    } catch (e) {
      setFeedback({ tone: 'error', text: errorText(e, '保存失败') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsCard {...CARDS.display}>
      <form className="settings-form" onSubmit={save}>
        <label className="field">
          <span>成员访问地址</span>
          <input type="url" value={address} onChange={(e) => setDraftAddress(e.target.value)} placeholder="https://watch.example.com"
            autoComplete="off" spellCheck={false} maxLength={300} aria-describedby="settings-address-hint" disabled={busy} />
        </label>
        <p id="settings-address-hint" className="settings-hint">仪表盘优先显示此地址，用于浏览器直连延迟测试，不影响面板后端连接。留空时成员端不显示地址。</p>
        <fieldset className="settings-source" disabled={busy} aria-describedby="settings-poster-hint">
          <legend>片库海报来源</legend>
          <div className="segments settings-source-options">
            {(['emby', 'tmdb'] as const).map((value) => (
              <label key={value} className="segment-option settings-source-option">
                <input className="sr-only" type="radio" name="library-poster-source" value={value} checked={source === value} onChange={() => setDraftSource(value)} />
                <SegmentIcon name={value === 'emby' ? 'server' : 'film'} tone={value === 'emby' ? 'emerald' : 'sky'} />
                <span><strong>{value === 'emby' ? 'Emby' : 'TMDB'}</strong><small>{value === 'emby' ? '使用库内海报' : '直接从 TMDB 加载'}</small></span>
              </label>
            ))}
          </div>
        </fieldset>
        <p id="settings-poster-hint" className="settings-hint">
          {source === 'tmdb'
            ? tmdbReady
              ? '没有 TMDB 海报时显示占位图，不回退到 Emby。'
              : <>请先<a href="#settings-tmdb">配置 TMDB 凭据</a>；否则片库只显示占位图。</>
            : '此选项同时用于成员和管理端片库，不影响播放记录。'}
        </p>
        <Result feedback={feedback} />
        <div className="settings-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || !changed}>{busy ? '保存中…' : '保存展示设置'}</button>
        </div>
      </form>
    </SettingsCard>
  )
}

function TmdbSettings({ data, update }: { data: TmdbSettingsData; update: Update }) {
  const [apiKey, setApiKey] = useState('')
  const [readToken, setReadToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)

  async function send(clear: boolean) {
    if (clear && !window.confirm('清除面板里保存的 TMDB 凭据？如果 .env 里还有旧配置，会继续用那一份。')) return
    setFeedback(null)
    setBusy(true)
    try {
      const saved = await post<TmdbSettingsData>(ENDPOINT + '/tmdb', clear ? { clear: true } : {
        apiKey: apiKey.trim() || undefined, readToken: readToken.trim() || undefined,
      })
      update({ tmdb: saved })
      setApiKey('')
      setReadToken('')
      setFeedback({ tone: 'ok', text: clear ? '已清除面板里保存的 TMDB 凭据。' : '已保存 TMDB 凭据。' })
    } catch (e) {
      setFeedback({ tone: 'error', text: errorText(e, clear ? '清除失败' : '保存失败') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsCard {...CARDS.tmdb}
      meta={<span className={`tag ${data.configured ? 'tag-ok' : 'tag-dead'}`}>{data.configured ? '已配置' : '未配置'}</span>}>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void send(false) }}>
        <label className="field">
          <span>API Key（v3）</span>
          <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)}
            placeholder={data.apiKeySet ? '已配置 ' + data.apiKeyMasked : '输入 API Key'}
            autoComplete="new-password" spellCheck={false} maxLength={200} disabled={busy} />
        </label>
        <label className="field">
          <span>Read Token（v4）</span>
          <input type="password" value={readToken} onChange={(e) => setReadToken(e.target.value)}
            placeholder={data.readTokenSet ? '已配置 ' + data.readTokenMasked : '输入 API 读访问令牌'}
            autoComplete="new-password" spellCheck={false} maxLength={1000} disabled={busy} />
        </label>
        <p className="settings-hint">填一项即可；有 Read Token 时优先使用它。已保存的值留空不改。</p>
        <Result feedback={feedback} />
        <div className="settings-actions">
          {data.source === 'panel' && <button type="button" className="btn btn-ghost" onClick={() => void send(true)} disabled={busy}>清除凭据</button>}
          <button type="submit" className="btn btn-primary" disabled={busy || (!apiKey.trim() && !readToken.trim())}>
            {busy ? '处理中…' : '保存凭据'}
          </button>
        </div>
      </form>
    </SettingsCard>
  )
}

function AccountSettings({ username, update }: { username: string; update: Update }) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newUser, setNewUser] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)

  async function save(event: FormEvent) {
    event.preventDefault()
    setFeedback(null)
    setBusy(true)
    try {
      const { adminUser } = await post<{ adminUser: string }>('/api/admin/account', {
        currentPassword, username: newUser.trim() || undefined, newPassword: newPassword || undefined,
      })
      update({ adminUser })
      setCurrentPassword('')
      setNewUser('')
      setNewPassword('')
      setFeedback({ tone: 'ok', text: '已保存，下次登录使用账号 ' + adminUser + '。' })
    } catch (e) {
      setFeedback({ tone: 'error', text: errorText(e, '保存失败') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsCard {...CARDS.account}>
      <form className="settings-form" onSubmit={save}>
        <label className="field">
          <span>当前密码</span>
          <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)}
            autoComplete="current-password" placeholder="确认当前管理员密码" required disabled={busy} />
        </label>
        <div className="settings-field-pair">
          <label className="field">
            <span>新账号名</span>
            <input value={newUser} onChange={(e) => setNewUser(e.target.value)} placeholder={username}
              autoComplete="off" spellCheck={false} minLength={2} maxLength={32} disabled={busy} />
          </label>
          <label className="field">
            <span>新密码</span>
            <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password" placeholder="至少 8 位" minLength={8} maxLength={128} disabled={busy} />
          </label>
        </div>
        <p className="settings-hint">只填要更改的项目，其余留空。</p>
        <Result feedback={feedback} />
        <div className="settings-actions">
          <button type="submit" className="btn btn-primary" disabled={busy || !currentPassword || (!newUser.trim() && !newPassword)}>
            {busy ? '保存中…' : '保存账号'}
          </button>
        </div>
      </form>
    </SettingsCard>
  )
}

function WebhookSettings({ panelUrl }: { panelUrl: string }) {
  const [testing, setTesting] = useState(false)
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<Feedback>(null)
  const base = /^https?:\/\//i.test(panelUrl) && !/^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])([:/]|$)/i.test(panelUrl)
    ? panelUrl : window.location.origin

  async function handleAddress(copy: boolean) {
    setBusy(true)
    setFeedback(null)
    try {
      const url = address || base + (await api<{ url: string }>('/api/admin/webhook', { cache: 'no-store' })).url
      if (!copy) setAddress(url)
      else if (await copyText(url)) setFeedback({ tone: 'ok', text: '已复制完整地址，请粘贴到 Emby 的 URL 栏。' })
      else {
        setAddress(url)
        setFeedback({ tone: 'error', text: '复制失败，请手动复制上方完整地址。' })
      }
    } catch (error) {
      setFeedback({ tone: 'error', text: errorText(error, '无法获取 Webhook 地址，请重试。') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsCard {...CARDS.webhook} meta={<button type="button" className="btn btn-ghost btn-sm" onClick={() => setTesting(true)}>验证连接</button>}>
      {testing && <WebhookTest close={() => setTesting(false)} />}
      <div className="settings-form">
        <div className="webhook-url">
          <label className="field">URL
            <input className="mono" readOnly value={address} placeholder={`${base}/api/emby/webhook?key=••••••`} onFocus={event => event.target.select()} />
          </label>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => address ? setAddress('') : void handleAddress(false)}>{address ? '隐藏' : '显示'}</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleAddress(true)}><Icon name="copy" size={15} />复制地址</button>
        </div>
        <Result feedback={feedback} />
        <p className="settings-hint">地址含密钥，请勿分享。请确认 Emby 服务器能访问 {base}，跨设备或容器时可将其替换为面板的局域网地址。</p>
        <dl className="webhook-fields">
          <div><dt>名称（自定义）</dt><dd>面板观影记录</dd></div>
          <div><dt>请求方式</dt><dd>POST</dd></div>
          <div><dt>内容类型</dt><dd>application/json</dd></div>
          <div><dt>勾选事件</dt><dd>播放开始、暂停、恢复、停止</dd></div>
        </dl>
        <p className="settings-hint">找不到 Webhooks？请确认已开通 Emby Premiere 并安装 Webhooks 插件。未配置时，面板仍会每 60 秒同步一次播放记录。</p>
      </div>
    </SettingsCard>
  )
}

function PlaceholderField({ children }: { children?: ReactNode }) {
  return (
    <div className="field">
      <span className="skeleton skeleton-line sk-form-label" />
      {children ?? <span className="skeleton sk-form-control" />}
    </div>
  )
}

function SettingsSkeleton() {
  return <>
    <span className="sr-only" role="status">正在加载设置</span>
    <div className="settings-grid settings-placeholder" aria-hidden="true">
      {Object.entries(CARDS).map(([key, card]) => (
        <SettingsCard key={key} {...card} meta={key === 'emby' || key === 'tmdb' ? <span className="skeleton skeleton-line sk-settings-badge" /> : undefined}>
          <div className="settings-form">
            <PlaceholderField />
            {key === 'display' ? (
              <PlaceholderField><div className="settings-source-options">
                <span className="skeleton sk-form-control" /><span className="skeleton sk-form-control" />
              </div></PlaceholderField>
            ) : key === 'account' ? (
              <div className="settings-field-pair"><PlaceholderField /><PlaceholderField /></div>
            ) : <PlaceholderField />}
            <span className="skeleton skeleton-line sk-settings-hint" />
            <div className="settings-actions">
              {(key === 'emby' || key === 'tmdb') && <span className="skeleton sk-form-control" />}
              <span className="skeleton sk-form-control" />
            </div>
          </div>
        </SettingsCard>
      ))}
      <section className="settings-summary">
        <h2>系统信息</h2>
        <dl>{Array.from({ length: 3 }, (_, index) => (
          <div key={index}>
            <dt><span className="skeleton skeleton-line sk-form-label" /></dt>
            <dd><span className="skeleton skeleton-line sk-settings-hint" /></dd>
          </div>
        ))}</dl>
      </section>
    </div>
  </>
}

const sourceName = (source: string) => source === 'panel' ? '面板设置' : source === 'env' ? '.env（旧配置）' : '未配置'

export default function Settings() {
  const cache = usePageDataCache()
  const { data, error, loading, fetching, refresh } = usePageData<SettingsData>(ENDPOINT)

  const update: Update = (patch) => {
    cache.patch<SettingsData>(ENDPOINT, patch)
    const embyChanged = 'baseUrl' in patch
    const tmdbChanged = 'tmdb' in patch
    if (embyChanged || tmdbChanged || 'embyPublicUrl' in patch) void cache.invalidate('/api/admin/dashboard')
    if (embyChanged || tmdbChanged) void cache.invalidate('/api/admin/plays')
    if (embyChanged || tmdbChanged || 'libraryPosterSource' in patch) void cache.invalidate('/api/admin/library')
  }

  return (
    <div className="settings-page">
      <div className="page-head">
        <h1>设置</h1>
        <p className="lede">管理 Emby 连接、成员与片库显示，以及管理员账号。</p>
      </div>
      {error && (
        <div className="alert alert-error" role="alert">
          {error} <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>重试</button>
        </div>
      )}
      {loading ? <SettingsSkeleton /> : data && (
        <div className="settings-grid" aria-busy={fetching}>
          <EmbySettings data={data} update={update} />
          <MemberSettings data={data} tmdbReady={data.tmdb.configured} update={update} />
          <TmdbSettings data={data.tmdb} update={update} />
          <AccountSettings username={data.adminUser} update={update} />
          <WebhookSettings key={data.panelUrl} panelUrl={data.panelUrl} />
          <section className="settings-summary" aria-labelledby="settings-summary-title">
            <div className="settings-summary-head">
              <h2 id="settings-summary-title">系统信息</h2>
              {/^https?:\/\//i.test(data.baseUrl) && (
                <a className="btn btn-ghost btn-sm" href={data.baseUrl} target="_blank" rel="noreferrer">打开 Emby <Icon name="external" size={14} /></a>
              )}
            </div>
            <dl>
              <div><dt>面板地址</dt><dd className="mono">{data.panelUrl || '未设置'}</dd></div>
              <div><dt>Emby 连接 / API Key 来源</dt><dd>{sourceName(data.baseUrlSource)} / {data.apiKeySet ? sourceName(data.apiKeySource) : '未配置'}</dd></div>
              <div><dt>TMDB 凭据来源</dt><dd>{sourceName(data.tmdb.source)}</dd></div>
            </dl>
          </section>
        </div>
      )}
    </div>
  )
}
