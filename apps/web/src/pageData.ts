import { createContext, useCallback, useContext, useEffect, useSyncExternalStore } from 'react'
import { api, ApiError } from './api'

type Snapshot<T> = { data?: T; error: string; fetching: boolean }
type Entry = { snapshot: Snapshot<unknown>; updatedAt: number; request?: AbortController }
const EMPTY: Snapshot<never> = { error: '', fetching: false }
// History can contain hundreds of rows per viewer. Keep only recent queries.
const MAX_ENTRIES = 12

/** A console layout owns this cache; never share or persist authenticated responses. */
export class PageDataCache {
  private entries = new Map<string, Entry>()
  private listeners = new Map<string, Set<() => void>>()
  private closed = false

  constructor(private readonly onUnauthorized: () => void) {}

  read<T>(path: string): Snapshot<T> {
    return (this.entries.get(path)?.snapshot ?? EMPTY) as Snapshot<T>
  }

  subscribe(path: string, listener: () => void) {
    const listeners = this.listeners.get(path) ?? new Set<() => void>()
    listeners.add(listener)
    this.listeners.set(path, listeners)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) this.listeners.delete(path)
    }
  }

  private notify(path: string) {
    this.listeners.get(path)?.forEach((listener) => listener())
  }

  private remove(path: string) {
    this.entries.get(path)?.request?.abort()
    this.entries.delete(path)
    this.notify(path)
  }

  async load(path: string, freshFor = 0) {
    if (this.closed) return
    const entry: Entry = this.entries.get(path) ?? { snapshot: EMPTY, updatedAt: 0 }
    this.entries.delete(path)
    this.entries.set(path, entry)
    for (const key of this.entries.keys()) {
      if (this.entries.size <= MAX_ENTRIES) break
      if (key !== path && !this.listeners.has(key)) this.remove(key)
    }
    if (entry.request || (entry.snapshot.data !== undefined && !entry.snapshot.error && Date.now() - entry.updatedAt < freshFor)) return

    const request = new AbortController()
    entry.request = request
    entry.snapshot = { ...entry.snapshot, fetching: true, error: '' }
    this.notify(path)
    try {
      const data = await api<unknown>(path, { signal: request.signal, cache: 'no-store' })
      if (request.signal.aborted) return
      if (data == null) throw new Error('服务器返回了空响应')
      entry.snapshot = { data, fetching: false, error: '' }
      entry.updatedAt = Date.now()
    } catch (error) {
      if (request.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) {
        this.close()
        this.onUnauthorized()
        return
      }
      const forbidden = error instanceof ApiError && error.status === 403
      if (forbidden) {
        for (const key of this.entries.keys()) if (key !== path) this.remove(key)
      }
      entry.snapshot = {
        data: forbidden ? undefined : entry.snapshot.data,
        fetching: false,
        error: error instanceof ApiError ? error.message : '加载失败，请重试。',
      }
    } finally {
      if (!request.signal.aborted) {
        entry.request = undefined
        this.notify(path)
      }
    }
  }

  // Merge a successful save into the cached view without letting an older read undo it.
  patch<T extends object>(path: string, patch: Partial<T>) {
    const entry = this.entries.get(path)
    const data = entry?.snapshot.data as T | undefined
    if (!entry || data === undefined) return
    entry.request?.abort()
    entry.request = undefined
    entry.snapshot = { data: { ...data, ...patch }, fetching: false, error: '' }
    this.notify(path)
  }

  // Drop inactive variants (e.g. history filters). Refresh visible data in place.
  async invalidate(endpoint: string) {
    const reloads: Promise<void>[] = []
    for (const [path, entry] of [...this.entries]) {
      if (path.split('?')[0] !== endpoint) continue
      if (!this.listeners.has(path)) {
        this.remove(path)
        continue
      }
      entry.request?.abort()
      entry.request = undefined
      reloads.push(this.load(path))
    }
    await Promise.all(reloads)
  }

  open() { this.closed = false }

  close() {
    this.closed = true
    for (const path of this.entries.keys()) this.remove(path)
  }
}

export const PageDataContext = createContext<PageDataCache | null>(null)

export function usePageDataCache() {
  const cache = useContext(PageDataContext)
  if (!cache) throw new Error('Page data must be used inside the console layout')
  return cache
}

export function usePageData<T>(path: string, freshFor = 30_000, pollEvery = 0) {
  const cache = usePageDataCache()
  const subscribe = useCallback((listener: () => void) => cache.subscribe(path, listener), [cache, path])
  const read = useCallback(() => cache.read<T>(path), [cache, path])
  const snapshot = useSyncExternalStore(subscribe, read)
  const refresh = useCallback(() => { void cache.load(path) }, [cache, path])

  useEffect(() => {
    void cache.load(path, freshFor)
    if (!pollEvery) return
    const timer = window.setInterval(refresh, pollEvery)
    return () => window.clearInterval(timer)
  }, [cache, path, freshFor, pollEvery, refresh])

  return { ...snapshot, loading: snapshot.data === undefined && !snapshot.error, refresh }
}

export function usePlaybackChanges(path: string) {
  const cache = usePageDataCache()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let retry: number | undefined
    let delay = 1000
    let revision: string | undefined

    async function poll() {
      while (!signal.aborted) {
        try {
          const query = revision === undefined ? '' : '?since=' + encodeURIComponent(revision)
          const result = await api<{ revision: string }>('/api/playback/changes' + query, { signal, cache: 'no-store' })
          if (signal.aborted) return
          if (!result?.revision || typeof result.revision !== 'string') throw new Error('无效的播放版本')
          if (revision !== undefined && result.revision !== revision) {
            // Poll from this revision after the reload so changes during it coalesce.
            await cache.invalidate(path)
          }
          revision = result.revision
          delay = 1000
        } catch {
          if (signal.aborted) return
          retry = window.setTimeout(poll, delay)
          delay = Math.min(delay * 2, 20_000)
          return
        }
      }
    }

    void poll()
    return () => {
      controller.abort()
      window.clearTimeout(retry)
    }
  }, [cache, path])
}

export function openSessionChannel() {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('emby-console-session')
  } catch { return null }
}

export function announceSessionChange() {
  const channel = openSessionChannel()
  if (!channel) return
  channel.postMessage('changed')
  channel.close()
}
