import { config } from './config.js'
import { getSetting } from './db.js'

export class EmbyError extends Error {
  status: number
  body: string
  constructor(status: number, body: string, message?: string) {
    super(message || 'Emby ' + status + ': ' + body.slice(0, 200))
    this.name = 'EmbyError'
    this.status = status
    this.body = body
  }
}

export interface EmbyUserPolicy {
  IsAdministrator?: boolean
  IsDisabled?: boolean
  IsHidden?: boolean
  EnableAllFolders?: boolean
  EnabledFolders?: string[]
  EnableContentDownloading?: boolean
  EnableVideoPlaybackTranscoding?: boolean
  EnableAudioPlaybackTranscoding?: boolean
  EnablePlaybackRemuxing?: boolean
  EnableRemoteAccess?: boolean
  [key: string]: unknown
}

export interface EmbyUser {
  Id: string
  Name: string
  HasPassword?: boolean
  LastLoginDate?: string
  LastActivityDate?: string
  DateCreated?: string
  Policy: EmbyUserPolicy
}

export interface EmbySession {
  Id: string
  UserId?: string
  UserName?: string
  Client?: string
  DeviceName?: string
  RemoteEndPoint?: string
  LastActivityDate?: string
  NowPlayingItem?: {
    Id: string
    Name: string
    Type: string
    SeriesName?: string
    SeriesId?: string
    IndexNumber?: number
    ParentIndexNumber?: number
    RunTimeTicks?: number
    ProviderIds?: Record<string, string | number>
    ImageTags?: Record<string, string>
    BackdropImageTags?: string[]
  }
  PlayState?: { PositionTicks?: number; IsPaused?: boolean }
  TranscodingInfo?: { IsVideoDirect?: boolean; IsAudioDirect?: boolean; VideoCodec?: string; AudioCodec?: string }
}

export class EmbyClient {
  constructor(private baseOverride?: string, private keyOverride?: string) {}

  /** 面板「设置」里保存的值优先于 .env，保存后立即生效，不用重启 */
  get baseUrl(): string {
    return (this.baseOverride ?? (getSetting('emby_base_url') || config.embyBaseUrl)).replace(/\/+$/, '')
  }

  get apiKey(): string {
    return this.keyOverride ?? (getSetting('emby_api_key') || config.embyApiKey)
  }

  private headers(): Record<string, string> {
    return {
      'X-Emby-Token': this.apiKey,
      'X-Emby-Client': 'EmbyPanel',
      'X-Emby-Client-Version': '1.0.0',
      'X-Emby-Device-Name': 'EmbyPanel',
      Accept: 'application/json',
    }
  }

  async request<T>(method: string, path: string, body?: unknown, timeoutMs = 15000): Promise<T> {
    const login = method === 'POST' && path === '/emby/Users/AuthenticateByName'
    if (config.localPreview && method !== 'GET' && method !== 'HEAD' && !login) {
      throw new EmbyError(405, '', '只读预览不允许修改 Emby')
    }
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: body ? { ...this.headers(), 'Content-Type': 'application/json' } : this.headers(),
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    if (!res.ok) throw new EmbyError(res.status, text)
    if (!text) return undefined as T
    try { return JSON.parse(text) as T } catch { return text as unknown as T }
  }

  get<T>(path: string, timeoutMs?: number) { return this.request<T>('GET', path, undefined, timeoutMs) }

  async binary(path: string): Promise<{ contentType: string; buffer: Buffer }> {
    const res = await fetch(this.baseUrl + path, { headers: this.headers(), signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new EmbyError(res.status, (await res.text()).slice(0, 200))
    return {
      contentType: res.headers.get('content-type') || 'image/jpeg',
      buffer: Buffer.from(await res.arrayBuffer()),
    }
  }
  post<T>(path: string, body?: unknown, timeoutMs?: number) { return this.request<T>('POST', path, body, timeoutMs) }
  del<T>(path: string) { return this.request<T>('DELETE', path) }

  systemInfo() { return this.get<{ Version: string; ServerName: string; OperatingSystem: string; HasUpdateAvailable: boolean; Id: string }>('/emby/System/Info', 8000) }
  users() { return this.get<EmbyUser[]>('/emby/Users') }
  sessions() { return this.get<EmbySession[]>('/emby/Sessions') }
  libraries() { return this.get<Array<{ Name: string; ItemId: string; CollectionType?: string }>>('/emby/Library/VirtualFolders') }

  createUser(name: string) { return this.post<EmbyUser>('/emby/Users/New', { Name: name }) }
  async authenticate(username: string, password: string): Promise<{ User: EmbyUser; AccessToken?: string }> {
    return this.request<{ User: EmbyUser; AccessToken?: string }>(
      'POST',
      '/emby/Users/AuthenticateByName',
      { Username: username, Pw: password },
    )
  }
  setPassword(userId: string, password: string) {
    return this.post<void>('/emby/Users/' + userId + '/Password', { Id: userId, CurrentPw: '', NewPw: password })
  }
  async getPolicy(userId: string): Promise<EmbyUserPolicy> {
    const u = await this.get<EmbyUser>('/emby/Users/' + userId)
    return (u && u.Policy) || {}
  }
  setPolicy(userId: string, policy: EmbyUserPolicy) { return this.post<void>('/emby/Users/' + userId + '/Policy', policy) }
  deleteUser(userId: string) { return this.del<void>('/emby/Users/' + userId) }
}

export const emby = new EmbyClient()

const TEMPLATE_KEYS = [
  'EnableMediaPlayback', 'EnableAudioPlaybackTranscoding', 'EnableVideoPlaybackTranscoding',
  'EnablePlaybackRemuxing', 'EnableContentDownloading', 'EnableSyncTranscoding',
  'EnableRemoteAccess', 'EnableLiveTvAccess', 'EnableLiveTvManagement',
  'BlockedTags', 'BlockUnratedItems', 'AllowedTags', 'EnableAllChannels',
  'EnableAllDevices', 'EnableSharedDeviceControl',
]

export function buildPolicy(base: EmbyUserPolicy, template: EmbyUserPolicy): EmbyUserPolicy {
  const out: EmbyUserPolicy = { ...base }
  for (const k of TEMPLATE_KEYS) if (template[k] !== undefined) out[k] = template[k]
  out.IsAdministrator = false
  out.IsDisabled = false
  out.IsHidden = false
  out.EnableAllFolders = true
  out.EnabledFolders = []
  out.EnableAllDevices = true
  return out
}

let templateCache: { at: number; policy: EmbyUserPolicy } | null = null

/** 换了 Emby 地址或 Key 之后，模板用户的缓存要作废 */
export function resetEmbyCache() {
  templateCache = null
}

export async function getTemplatePolicy(): Promise<EmbyUserPolicy> {
  if (templateCache && Date.now() - templateCache.at < 60_000) return templateCache.policy
  const users = await emby.users()
  const wanted = (config.embyTemplateUser || '').trim().toLowerCase()
  const named = wanted
    ? users.find((u: { Name: string }) => u.Name.toLowerCase() === wanted)
    : undefined
  const picked = named ?? users.find((u: { Policy: EmbyUserPolicy }) => !u.Policy.IsAdministrator)
  if (!picked) throw new Error('没有可用的模板用户，请设置 EMBY_TEMPLATE_USER')
  const policy = await emby.getPolicy(picked.Id)
  templateCache = { at: Date.now(), policy }
  return policy
}