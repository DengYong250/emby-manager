import { config } from './config.js'
import { getSetting } from './db.js'

export const MEMBER_EMBY_URL_SETTING = 'emby_public_url'
export const LIBRARY_POSTER_SOURCE_SETTING = 'library_poster_source'
export const LIBRARY_POSTER_SOURCES = ['emby', 'tmdb'] as const

export type LibraryPosterSource = typeof LIBRARY_POSTER_SOURCES[number]

export function normalizeMemberEmbyUrl(value: string): string | null {
  if (!value) return ''
  if (!/^https?:\/\//i.test(value) || /[\s\\?#]/.test(value)) return null
  try {
    const url = new URL(value)
    if (url.username || url.password || url.search || url.hash) return null
    return url.origin + url.pathname.replace(/\/+$/, '')
  } catch {
    return null
  }
}

export function libraryPosterSource(): LibraryPosterSource {
  return getSetting(LIBRARY_POSTER_SOURCE_SETTING) === 'tmdb' ? 'tmdb' : 'emby'
}

export function displaySettings() {
  return {
    // A saved empty value deliberately hides the address, even if the legacy env var is set.
    embyPublicUrl: normalizeMemberEmbyUrl(getSetting(MEMBER_EMBY_URL_SETTING) ?? config.embyPublicUrl) ?? '',
    libraryPosterSource: libraryPosterSource(),
  }
}
