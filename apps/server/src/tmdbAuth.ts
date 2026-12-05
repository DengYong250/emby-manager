import { config } from './config.js'
import { getSetting } from './db.js'

export const TMDB_API_KEY_SETTING = 'tmdb_api_key'
export const TMDB_READ_TOKEN_SETTING = 'tmdb_read_token'

interface TmdbCredentials {
  apiKey: string
  readToken: string
  source: 'panel' | 'env' | 'none'
}

/** Pick a source before choosing a token or key, so .env can't override panel credentials. */
export function tmdbCredentials(): TmdbCredentials {
  const apiKey = getSetting(TMDB_API_KEY_SETTING)?.trim() || ''
  const readToken = getSetting(TMDB_READ_TOKEN_SETTING)?.trim() || ''
  if (apiKey || readToken) return { apiKey, readToken, source: 'panel' }
  return {
    apiKey: config.tmdbApiKey,
    readToken: config.tmdbToken,
    source: config.tmdbApiKey || config.tmdbToken ? 'env' : 'none',
  }
}

export function tmdbConfigured(): boolean {
  return tmdbCredentials().source !== 'none'
}
