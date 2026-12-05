import { config } from './config.js'
import { getSetting } from './db.js'

export const TMDB_API_KEY_SETTING = 'tmdb_api_key'
export const TMDB_READ_TOKEN_SETTING = 'tmdb_read_token'

/** 面板里保存的值优先，其次是 .env 里的旧配置 */
export function effectiveTmdbApiKey(): string {
  return (getSetting(TMDB_API_KEY_SETTING) || config.tmdbApiKey || '').trim()
}

export function effectiveTmdbReadToken(): string {
  return (getSetting(TMDB_READ_TOKEN_SETTING) || config.tmdbToken || '').trim()
}

export function tmdbConfigured(): boolean {
  return Boolean(effectiveTmdbReadToken() || effectiveTmdbApiKey())
}

export function tmdbSource(): 'panel' | 'env' | 'none' {
  if (getSetting(TMDB_API_KEY_SETTING) || getSetting(TMDB_READ_TOKEN_SETTING)) return 'panel'
  if (config.tmdbToken || config.tmdbApiKey) return 'env'
  return 'none'
}
