import { z } from 'zod'
import { audit, db, writeTransaction } from './db.js'
import { emby } from './emby.js'
import { mediaArtworkPath, tmdbProviderId } from './media-artwork.js'
import { parseMovieKey, tmdbReady, tmdbSearch } from './tmdb.js'

export interface PlayRow {
  id: number
  emby_user_id: string
  user_name: string | null
  item_id: string | null
  item_name: string | null
  item_type: string | null
  series_name: string | null
  series_id: string | null
  work_key: string | null
  season: number | null
  episode: number | null
  started_at: string
  ended_at: string | null
  deleted_at: string | null
  duration_sec: number
  position_sec: number
  method: string | null
  device: string | null
  client: string | null
  ip: string | null
  session_id: string | null
}

interface HistoryMetadata {
  Id: string
  RunTimeTicks?: number
  SeriesId?: string
  ParentIndexNumber?: number
  ProviderIds?: Record<string, string | number>
}

type RecordedItem = Pick<PlayRow, 'id' | 'item_id' | 'item_type' | 'series_id' | 'season'>
const itemKey = (row: RecordedItem) => row.item_id || `r:${row.id}`

// Emby re-creates item ids whenever a library is rescanned, so the TMDB identity is
// captured while the item still exists and stored on the record.
export function workKeyOf(type: string | null | undefined, providers?: Record<string, string | number>): string | null {
  const id = tmdbProviderId(providers)
  if (!id) return null
  const media = type === 'Movie' ? 'movie' : type === 'Series' ? 'tv' : null
  return media ? media + ':' + id : null
}

const normalizeTitle = (value: string | null | undefined) =>
  (value || '').toLowerCase().replace(/[\s·:：\-—_()（）\[\]【】!！?？,.，。]/g, '')

/** Records made before the work key existed: the old Emby item is gone, so retry by title. */
async function searchEmbyWorkKey(term: string, show: boolean): Promise<string | null> {
  try {
    const params = new URLSearchParams({
      SearchTerm: term, Recursive: 'true', Limit: '10', Fields: 'ProviderIds',
      IncludeItemTypes: show ? 'Series' : 'Movie',
    })
    const result = await emby.get<{ Items?: Array<{ Name?: string; ProviderIds?: Record<string, string | number> }> }>(
      '/emby/Items?' + params, 5000)
    const wanted = normalizeTitle(term)
    const keys = new Set<string>()
    for (const item of result?.Items || []) {
      if (normalizeTitle(item.Name) !== wanted) continue
      const key = workKeyOf(show ? 'Series' : 'Movie', item.ProviderIds)
      if (key) keys.add(key)
    }
    return keys.size === 1 ? [...keys][0] : null
  } catch {
    return null
  }
}

/** The title may be gone from Emby entirely (library deleted), so also ask TMDB by exact title. */
async function lookupWorkKey(name: string, show: boolean): Promise<string | null> {
  const term = name.trim()
  if (!term) return null
  const fromEmby = await searchEmbyWorkKey(term, show)
  if (fromEmby) return fromEmby
  if (!tmdbReady()) return null
  try {
    const { items } = await tmdbSearch(term)
    const wanted = normalizeTitle(term)
    const keys = new Set(items
      .filter((item) => item.kind === (show ? 'series' : 'movie'))
      .filter((item) => normalizeTitle(item.title) === wanted || normalizeTitle(item.original) === wanted)
      .map((item) => item.movieKey))
    return keys.size === 1 ? [...keys][0] : null
  } catch {
    return null
  }
}

/** A title that stays unmatched would otherwise be searched again on every page load. */
const lookupMisses = new Map<string, number>()
const LOOKUP_MISS_TTL = 6 * 3600_000

/** One lookup per distinct title, even when several records share it. */
async function lookupWorkKeys(rows: PlayRow[], workKeys: Map<number, string>) {
  const pending = new Map<string, Promise<string | null>>()
  for (const row of rows) {
    if (workKeys.has(row.id)) continue
    const show = row.item_type === 'Episode' || row.item_type === 'Series'
    const name = (show ? row.series_name : row.item_name || row.series_name) || ''
    if (!name.trim()) continue
    const cacheKey = (show ? 'series:' : 'movie:') + normalizeTitle(name)
    const missed = lookupMisses.get(cacheKey)
    if (missed && Date.now() - missed < LOOKUP_MISS_TTL) continue
    if (!pending.has(cacheKey)) {
      pending.set(cacheKey, lookupWorkKey(name, show).then((key) => {
        if (key) lookupMisses.delete(cacheKey)
        else lookupMisses.set(cacheKey, Date.now())
        return key
      }))
    }
    const key = await pending.get(cacheKey)!
    if (key) workKeys.set(row.id, key)
  }
}

const ownerKey = (owner: string, key: string) => JSON.stringify([owner, key])

async function fetchMetadata(itemIds: Array<string | null>, fields: string, timeoutMs?: number, strict = false): Promise<Map<string, HistoryMetadata>> {
  const ids = [...new Set(itemIds.filter((id): id is string => Boolean(id)))]
  const metadata = new Map<string, HistoryMetadata>()
  for (let start = 0; start < ids.length; start += 80) {
    try {
      const params = new URLSearchParams({ Ids: ids.slice(start, start + 80).join(','), Fields: fields })
      const result = await emby.get<{ Items?: HistoryMetadata[] }>('/emby/Items?' + params, timeoutMs)
      for (const item of result?.Items || []) metadata.set(item.Id, item)
    } catch {
      if (strict) throw new HistoryActionError(503, '暂时无法确认剧集范围，请稍后重试。')
      // Failed metadata must not hide history cards.
    }
  }
  return metadata
}

function seriesId(row: RecordedItem, metadata: Map<string, HistoryMetadata>): string | null {
  if (row.item_type === 'Series') return row.item_id
  if (row.item_type === 'Episode') return row.series_id || (row.item_id && metadata.get(row.item_id)?.SeriesId) || null
  return null
}

function seasonNumber(row: RecordedItem, metadata: Map<string, HistoryMetadata>): number | null {
  const season = row.season ?? (row.item_id ? metadata.get(row.item_id)?.ParentIndexNumber : undefined)
  return typeof season === 'number' && Number.isInteger(season) && season >= 0 ? season : null
}

type WatchStatus = 'done' | 'watching'
export function saveWatchMark(owner: string, key: string, status: WatchStatus) {
  db.prepare(
    'INSERT INTO watch_marks (emby_user_id, item_key, status, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(emby_user_id, item_key) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at',
  ).run(owner, key, status, new Date().toISOString())
}

export function historyViewers(): Array<{ id: string; name: string }> {
  return db.prepare(`
    SELECT viewers.id, COALESCE(NULLIF(p.name, ''), (
      SELECT r.user_name FROM play_records r WHERE r.emby_user_id = viewers.id AND r.deleted_at IS NULL
        AND NULLIF(r.user_name, '') IS NOT NULL ORDER BY r.started_at DESC, r.id DESC LIMIT 1
    ), '未知用户') AS name
    FROM (
      SELECT emby_user_id AS id FROM panel_users WHERE NULLIF(emby_user_id, '') IS NOT NULL
      UNION
      SELECT emby_user_id FROM play_records WHERE deleted_at IS NULL
    ) viewers LEFT JOIN panel_users p ON p.emby_user_id = viewers.id
    ORDER BY name COLLATE NOCASE, viewers.id
  `).all() as Array<{ id: string; name: string }>
}

export async function historyItems(rows: PlayRow[], viewers?: Map<string, string>) {
  // Group repeated plays of one item for one owner, never merge different owners' progress.
  const groups = new Map<string, { row: PlayRow; plays: number }>()
  for (const row of rows) {
    const key = viewers ? ownerKey(row.emby_user_id, itemKey(row)) : itemKey(row)
    const group = groups.get(key)
    if (group) group.plays++
    else groups.set(key, { row, plays: 1 })
  }
  const latest = [...groups.values()].map(({ row }) => row)
  const metadata = await fetchMetadata(latest.map((row) => row.item_id), 'RunTimeTicks,SeriesId,ProviderIds')
  const series = latest.filter((row) => row.item_type === 'Episode').map((row) => seriesId(row, metadata))
  for (const [id, item] of await fetchMetadata(series.filter((id) => id && !metadata.has(id)), 'ProviderIds', 5000)) metadata.set(id, item)

  const owners = [...new Set(latest.map((row) => row.emby_user_id))]
  const marks = new Map<string, WatchStatus>()
  if (owners.length) {
    const saved = db.prepare(`SELECT emby_user_id, item_key, status FROM watch_marks WHERE emby_user_id IN (${owners.map(() => '?').join(',')})`)
      .all(...owners) as Array<{ emby_user_id: string; item_key: string; status: string }>
    for (const mark of saved) {
      if (mark.status === 'done' || mark.status === 'watching') marks.set(ownerKey(mark.emby_user_id, mark.item_key), mark.status)
    }
  }

  // Poster identity: stored key first (survives rescans), live metadata second, title lookup last.
  const workKeys = new Map<number, string>()
  for (const row of latest) {
    if (row.work_key) {
      workKeys.set(row.id, row.work_key)
      continue
    }
    const showId = row.item_type === 'Episode' ? seriesId(row, metadata) : null
    const key = row.item_type === 'Episode'
      ? workKeyOf('Series', showId ? metadata.get(showId)?.ProviderIds : undefined)
      : workKeyOf(row.item_type, row.item_id ? metadata.get(row.item_id)?.ProviderIds : undefined)
    if (key) workKeys.set(row.id, key)
  }
  await lookupWorkKeys(latest, workKeys)
  const learned = latest.filter((row) => !row.work_key && workKeys.has(row.id))
  if (learned.length) {
    writeTransaction(() => {
      const update = db.prepare('UPDATE play_records SET work_key = ? WHERE id = ?')
      for (const row of learned) update.run(workKeys.get(row.id)!, row.id)
    })
  }

  const artworkEnabled = tmdbReady()
  return [...groups].map(([key, { row, plays }]) => {
    const showId = seriesId(row, metadata)
    const workId = row.item_type === 'Episode' ? showId : row.item_id
    const stored = parseMovieKey(workKeys.get(row.id) || '')
    const tmdbId = stored ? String(stored.id) : tmdbProviderId(workId ? metadata.get(workId)?.ProviderIds : undefined)
    const ticks = row.item_id ? metadata.get(row.item_id)?.RunTimeTicks : undefined
    const runtimeSec = ticks ? Math.round(ticks / 10_000_000) : null
    const positionSec = row.position_sec || 0
    const percent = runtimeSec && runtimeSec > 0 ? Math.min(100, Math.round(positionSec / runtimeSec * 100)) : null
    const auto = row.ended_at && (percent === null || percent >= 90) ? 'done' : 'watching'
    const status = marks.get(ownerKey(row.emby_user_id, itemKey(row))) ?? auto
    return {
      key,
      recordId: row.id,
      itemId: row.item_id,
      title: row.series_name || row.item_name || '未知内容',
      episode: row.series_name ? (row.season !== null ? 'S' + row.season : '') + (row.episode !== null ? 'E' + row.episode : '') : null,
      name: row.series_name ? row.item_name : null,
      type: row.item_type,
      season: row.item_type === 'Episode' ? seasonNumber(row, metadata) : null,
      canGroupSeries: Boolean(showId),
      poster: artworkEnabled ? mediaArtworkPath(row.item_type, tmdbId) : null,
      tmdbId,
      plays,
      lastAt: row.started_at,
      positionSec,
      runtimeSec,
      percent,
      status,
      player: row.client || row.device || null,
      ...(viewers ? { userId: row.emby_user_id, user: viewers.get(row.emby_user_id) || row.user_name, playing: !row.ended_at, users: 1 } : {}),
    }
  })
}

const anchor = { recordId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), scope: z.enum(['item', 'season', 'series']) }
export const historyActionSchema = z.discriminatedUnion('action', [
  z.object({ ...anchor, action: z.literal('mark'), status: z.enum(['done', 'watching']) }).strict(),
  z.object({ ...anchor, action: z.literal('delete') }).strict(),
])
type HistoryAction = z.infer<typeof historyActionSchema>

export class HistoryActionError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function scopeItems(row: PlayRow, scope: HistoryAction['scope']): Promise<RecordedItem[]> {
  if (scope === 'item') return [row]
  if (row.item_type !== 'Episode' && (scope !== 'series' || row.item_type !== 'Series')) {
    throw new HistoryActionError(400, '这条记录不支持此范围。')
  }
  // Resolve older episodes through Emby rather than matching titles (which can collide).
  const needsMetadata = (r: RecordedItem) => r.item_type === 'Episode' &&
    (!r.series_id || (scope === 'season' && r.season === null))
  const metadata = await fetchMetadata(needsMetadata(row) ? [row.item_id] : [], 'SeriesId', 5000, true)
  const show = seriesId(row, metadata)
  const season = seasonNumber(row, metadata)
  if (!show || (scope === 'season' && season === null)) {
    throw new HistoryActionError(409, '缺少剧集或季信息，无法确定操作范围。')
  }
  const candidates = db.prepare(`SELECT id, item_id, item_type, series_id, season FROM play_records
    WHERE emby_user_id = ? AND deleted_at IS NULL AND item_id IS NOT NULL AND item_type IN ('Episode', 'Series')`)
    .all(row.emby_user_id) as unknown as RecordedItem[]
  const relevant = candidates.filter((item) =>
    (item.item_type === 'Episode' && (!item.series_id || item.series_id === show) &&
      (scope !== 'season' || item.season === null || item.season === season)) ||
    (scope === 'series' && item.item_type === 'Series' && item.item_id === show))
  const unresolved = relevant.filter((item) => needsMetadata(item) && item.item_id !== row.item_id).map((item) => item.item_id)
  for (const [id, item] of await fetchMetadata(unresolved, 'SeriesId', 5000, true)) metadata.set(id, item)
  const targets = new Map<string, RecordedItem>()
  for (const item of relevant) {
    if (seriesId(item, metadata) === show && (scope !== 'season' || seasonNumber(item, metadata) === season)) {
      targets.set(itemKey(item), item)
    }
  }
  return [...targets.values()]
}

function visibleRecord(id: number, owner?: string): PlayRow | undefined {
  return db.prepare(`SELECT * FROM play_records WHERE id = ? AND deleted_at IS NULL${owner === undefined ? '' : ' AND emby_user_id = ?'}`)
    .get(id, ...(owner === undefined ? [] : [owner])) as unknown as PlayRow | undefined
}

export async function applyHistoryAction(action: HistoryAction, actor: string, owner?: string): Promise<{ ok: true; affected: number }> {
  if (action.action === 'mark' && action.scope !== 'item' && action.status !== 'done') {
    throw new HistoryActionError(400, '整季或整剧只能标记完成。')
  }
  const row = visibleRecord(action.recordId, owner)
  if (!row) throw new HistoryActionError(404, '找不到这条观影记录。')
  const targets = await scopeItems(row, action.scope)
  let affected = 0
  writeTransaction(() => {
    if (!visibleRecord(row.id, row.emby_user_id) || !targets.length) throw new HistoryActionError(404, '找不到可操作的观影记录。')
    for (const target of targets) {
      const where = `emby_user_id = ? AND ${target.item_id ? 'item_id = ?' : 'id = ?'} AND deleted_at IS NULL`
      const bound = [row.emby_user_id, target.item_id || target.id]
      if (action.action === 'mark') {
        if (!db.prepare('SELECT 1 FROM play_records WHERE ' + where + ' LIMIT 1').get(...bound)) continue
        saveWatchMark(row.emby_user_id, itemKey(target), action.status)
        affected++
      } else {
        // Leave a hidden record for the active session so a poll doesn't recreate it immediately.
        const hidden = db.prepare(`UPDATE play_records SET deleted_at = ? WHERE ${where}
          AND ended_at IS NULL AND NULLIF(session_id, '') IS NOT NULL AND NULLIF(item_id, '') IS NOT NULL`)
          .run(new Date().toISOString(), ...bound)
        const deleted = db.prepare(`DELETE FROM play_records WHERE ${where}`).run(...bound)
        const changed = Number(hidden.changes) + Number(deleted.changes)
        if (changed) db.prepare('DELETE FROM watch_marks WHERE emby_user_id = ? AND item_key = ?')
          .run(row.emby_user_id, itemKey(target))
        affected += changed
      }
    }
    if (affected) audit(actor, `history.${action.action}`, row.emby_user_id, { recordId: row.id, scope: action.scope, affected })
  })
  return { ok: true, affected }
}
