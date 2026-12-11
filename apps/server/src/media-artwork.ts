import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { parseMovieKey, type TmdbArtworkKind } from './tmdb.js'

export function tmdbProviderId(providers?: Record<string, string | number>): string | null {
  const raw = Object.entries(providers || {}).find(([name]) => name.toLowerCase() === 'tmdb')?.[1]
  const id = String(raw ?? '').trim()
  return /^[1-9]\d{0,14}$/.test(id) ? id : null
}

// Only sign artwork for titles referenced by the panel, not arbitrary TMDB queries.
const signingKey = randomBytes(32)

function signature(movieKey: string, kind: TmdbArtworkKind): string {
  return createHmac('sha256', signingKey).update(kind + ':' + movieKey).digest('base64url')
}

export function mediaArtworkPath(type: string | null, tmdbId: string | null, kind: TmdbArtworkKind = 'poster'): string | null {
  const media = type === 'Movie' ? 'movie' : type === 'Episode' || type === 'Series' ? 'tv' : null
  if (!media || !tmdbId) return null
  const movieKey = media + ':' + tmdbId
  if (!parseMovieKey(movieKey)) return null
  return `/api/tmdb/artwork/${media}/${tmdbId}/${kind}?sig=${signature(movieKey, kind)}`
}

export function validMediaArtworkSignature(movieKey: string, kind: TmdbArtworkKind, value: unknown): boolean {
  return typeof value === 'string' && /^[\w-]{43}$/.test(value) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(signature(movieKey, kind)))
}
