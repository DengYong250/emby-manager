export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  })
  const text = await res.text()
  let data: any = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || ('请求失败 (' + res.status + ')'))
  return data as T
}

export interface ProfileAvatar {
  src: string
  preset: string | null
}

export interface InviteInfo {
  valid: boolean
  remaining?: number
  expiresAt?: string | null
  reason?: string
}

export interface Invite {
  id: number
  code: string
  max_uses: number
  used_count: number
  expires_at: string | null
  note: string | null
  revoked_at: string | null
  created_at: string
  state: 'available' | 'used_up' | 'expired' | 'revoked'
  url: string
}

export interface MovieItem {
  movieKey: string
  title: string
  original: string
  year: number | null
  kind: 'movie' | 'series'
  poster: string
}

export interface RequestEvent {
  id: number
  kind: string
  status: string | null
  message: string | null
  actor: string | null
  created_at: string
}

export interface RequestRow {
  id: number
  movieKey: string | null
  title: string
  original: string | null
  year: string | null
  kind: string | null
  poster: string | null
  note: string | null
  status: 'pending' | 'done' | 'dropped'
  adminNote: string | null
  version: number
  requester: string | null
  requesterAvatar: ProfileAvatar | null
  supporters: number
  nudges: number
  mineSupport: boolean
  nudgedAt: string | null
  mine: boolean
  createdAt: string
  updatedAt: string | null
  events?: RequestEvent[]
}

export interface WatchRow {
  sessionId: string
  itemId: string | null
  seriesId: string | null
  poster: string | null
  user: string
  userId: string | null
  title: string
  series: string | null
  type: string | null
  season: number | null
  episode: number | null
  device: string | null
  client: string | null
  remote: string | null
  paused: boolean
  positionSec: number
  runtimeMin: number | null
  runtimeSec: number | null
  percent: number | null
  mode: string
  videoCodec: string | null
  audioCodec: string | null
  lastActivity: string | null
}

export interface PendingItem {
  id: number
  title: string
  year: string | null
  requester: string | null
  createdAt: string
}

export interface DashboardData {
  online: boolean
  embyPublicUrl: string
  server: { name: string; version: string; os: string; id: string; embyUrl?: string; panelUrl?: string } | null
  watching: WatchRow[]
  pending: PendingItem[]
  sessions: { total: number; watching: number; paused: number; transcoding: number }
  library: { folders: number; movies: number | null; series: number | null; episodes: number; boxSets: number }
  panel: { members: number; pendingRequests: number }
}

export interface LibraryFolder {
  id: string
  name: string
  type: string | null
  count: number | null
}

export type LibraryPosterSource = 'emby' | 'tmdb'

export interface DisplaySettings {
  embyPublicUrl: string
  libraryPosterSource: LibraryPosterSource
}

export interface LibraryItem {
  id: string
  name: string
  type: string
  year: number | null
  premiereDate?: string | null
  rating: number | null
  runtimeMin: number | null
  poster: string | null
}

export interface LibraryData {
  libraries: LibraryFolder[]
  posterSource: LibraryPosterSource
  tmdbConfigured: boolean
  total: number | null
  hasMore: boolean
  nextStart: number
  items: LibraryItem[]
}

export interface Overview {
  online: boolean
  server: { name: string; version: string; os: string } | null
  activeSessions: number
  totalSessions: number
  totalUsers: number
  totalInvites: number
}
