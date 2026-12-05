import { config } from './config.js'
import { effectiveTmdbApiKey, effectiveTmdbReadToken, tmdbConfigured } from './tmdbAuth.js'

export class TmdbError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'TmdbError'
    this.status = status
  }
}

const API = config.tmdbBase.endsWith('/') ? config.tmdbBase : config.tmdbBase + '/'
const IMAGE = 'https://image.tmdb.org/t/p/w342'

export interface Movie {
  movieKey: string
  title: string
  original: string
  year: number | null
  kind: 'movie' | 'series'
  poster: string
}

interface CacheEntry { at: number; value: unknown }
const cache = new Map<string, CacheEntry>()
const pending = new Map<string, Promise<unknown>>()
let pausedUntil = 0

function cached<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit.value as T)
  const job = pending.get(key)
  if (job) return job as Promise<T>
  if (pending.size >= 16) return Promise.reject(new TmdbError(503, '搜索请求较多，请稍后再试'))
  const p = load()
    .then((value) => {
      cache.set(key, { at: Date.now(), value })
      return value
    })
    .finally(() => pending.delete(key))
  pending.set(key, p)
  return p
}

async function read(path: string, params: Record<string, string> = {}): Promise<any> {
  const token = effectiveTmdbReadToken()
  const apiKey = effectiveTmdbApiKey()
  if (!token && !apiKey) throw new TmdbError(503, '还没有配置 TMDB 凭据，请管理员在面板「设置 → TMDB」里填 API Key 或 Read Token')
  if (Date.now() < pausedUntil) throw new TmdbError(503, 'TMDB 暂时限流，请稍后再试')
  const url = new URL(path, API)
  url.search = new URLSearchParams({ language: 'zh-CN', ...params }).toString()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (token) headers.Authorization = 'Bearer ' + token
  else url.searchParams.set('api_key', apiKey)

  let res: Response
  try {
    res = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(12000) })
  } catch {
    throw new TmdbError(503, '无法连接 TMDB，请稍后重试')
  }
  if (res.status === 401 || res.status === 403) throw new TmdbError(503, 'TMDB 认证失败，请检查面板里的 TMDB 凭据')
  if (res.status === 404) return null
  if (res.status === 429) {
    const raw = res.headers.get('retry-after')
    const ms = raw && /^\d+$/.test(raw) ? Number(raw) * 1000 : 30000
    pausedUntil = Date.now() + Math.max(1000, ms)
    throw new TmdbError(503, 'TMDB 暂时限流，请稍后再试')
  }
  if (!res.ok) throw new TmdbError(503, 'TMDB 暂时未能提供影片信息')
  try {
    return await res.json()
  } catch {
    throw new TmdbError(502, 'TMDB 返回的数据无法解析')
  }
}

function pick(row: any, type: 'movie' | 'tv'): Movie | null {
  if (!row || !['movie', 'tv'].includes(type) || row.adult === true || !Number.isSafeInteger(row.id)) return null
  const isMovie = type === 'movie'
  const original = String((isMovie ? row.original_title : row.original_name) || '').trim().slice(0, 320)
  const title = String((isMovie ? row.title : row.name) || '').trim().slice(0, 320) || original
  if (!title) return null
  const date = isMovie ? row.release_date : row.first_air_date
  const year = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Number(date.slice(0, 4)) : null
  const rawPoster = typeof row.poster_path === 'string' ? row.poster_path : ''
  const poster = /^\/[A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp)$/i.test(rawPoster) ? IMAGE + rawPoster : ''
  return { movieKey: type + ':' + row.id, title, original: original || title, year, kind: isMovie ? 'movie' : 'series', poster }
}

export function parseMovieKey(key: string): { type: 'movie' | 'tv'; id: number } | null {
  const m = /^(movie|tv):([1-9]\d{0,9})$/.exec(String(key || ''))
  return m ? { type: m[1] as 'movie' | 'tv', id: Number(m[2]) } : null
}

export async function tmdbSearch(input: string): Promise<{ source: string; items: Movie[] }> {
  const q = String(input || '').trim().slice(0, 120)
  if (!q) throw new TmdbError(400, '请输入电影或剧集名称')
  const key = parseMovieKey(q)
  if (key) {
    const movie = await tmdbResolve(q)
    return { source: 'tmdb', items: movie ? [movie] : [] }
  }
  return cached('search:' + q.toLowerCase(), 5 * 60000, async () => {
    const data = await read('search/multi', { query: q, include_adult: 'false', page: '1' })
    if (!Array.isArray(data?.results)) throw new TmdbError(502, 'TMDB 未返回有效的搜索结果')
    const found = new Map<string, Movie>()
    for (const row of data.results) {
      const movie = pick(row, row.media_type)
      if (movie && !found.has(movie.movieKey)) found.set(movie.movieKey, movie)
    }
    return { source: 'tmdb', items: [...found.values()].slice(0, 12) }
  })
}

export async function tmdbResolve(movieKey: string): Promise<Movie | null> {
  const key = parseMovieKey(movieKey)
  if (!key) throw new TmdbError(400, '影片编号不合法')
  return cached('detail:' + movieKey, 15 * 60000, async () => {
    const row = await read(key.type + '/' + key.id, { append_to_response: 'external_ids' })
    if (!row) return null
    if (row.id !== key.id) throw new TmdbError(502, 'TMDB 返回的影片编号不匹配，请重新选片')
    return pick(row, key.type)
  })
}

export function tmdbReady(): boolean {
  return tmdbConfigured()
}
