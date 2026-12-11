import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { requireAdmin, requireMember } from '../session.js'
import { config } from '../config.js'
import { db } from '../db.js'
import { displaySettings, libraryPosterSource } from '../displaySettings.js'
import { emby, type EmbySession } from '../emby.js'
import { mediaArtworkPath, tmdbProviderId, validMediaArtworkSignature } from '../media-artwork.js'
import { parseMovieKey, tmdbArtwork, tmdbReady, type TmdbArtworkKind } from '../tmdb.js'
import { effectiveBaseUrl } from './settings.js'

interface EmbyItem {
  Id: string
  Name: string
  ProviderIds?: Record<string, string>
  Type: string
  LocationType?: string
  IsPlaceHolder?: boolean
  IsMissing?: boolean
  ProductionYear?: number
  PremiereDate?: string
  RunTimeTicks?: number
  CommunityRating?: number
  ImageTags?: Record<string, string>
  ParentId?: string
  SeriesName?: string
}

function movieKeyOf(it: EmbyItem): string | null {
  const type = it.Type === 'Movie' ? 'movie' : it.Type === 'Series' ? 'tv' : null
  if (!type) return null
  const tmdbId = Object.entries(it.ProviderIds || {}).find(([name]) => name.toLowerCase() === 'tmdb')?.[1]
  const key = type + ':' + String(tmdbId ?? '').trim()
  return parseMovieKey(key) ? key : null
}

// Only issue poster lookups for titles returned by Emby, not arbitrary TMDB IDs.
const posterSigningKey = randomBytes(32)

function posterSignature(movieKey: string) {
  return createHmac('sha256', posterSigningKey).update(movieKey).digest('base64url')
}

function validPosterSignature(movieKey: string, sig: unknown): boolean {
  return typeof sig === 'string' && /^[\w-]{43}$/.test(sig) &&
    timingSafeEqual(Buffer.from(sig), Buffer.from(posterSignature(movieKey)))
}

async function sendTmdbArtwork(reply: FastifyReply, movieKey: string, kind: TmdbArtworkKind) {
  try {
    const url = await tmdbArtwork(movieKey, kind)
    if (!url) return reply.header('cache-control', 'private, max-age=300').code(404).send({ error: '没有图片' })
    return reply.header('cache-control', 'private, max-age=21600').redirect(url)
  } catch {
    return reply.header('cache-control', 'no-store').code(503).send({ error: '暂时无法读取 TMDB 图片' })
  }
}

function ticksToMin(ticks?: number): number | null {
  if (!ticks) return null
  return Math.round(ticks / 600_000_000)
}

function ticksToSec(ticks?: number): number | null {
  if (!ticks) return null
  return Math.round(ticks / 10_000_000)
}

async function playingMetadata(itemIds: Array<string | null>, fields: 'SeriesId' | 'ProviderIds') {
  type Item = { Id: string; SeriesId?: string; ProviderIds?: Record<string, string | number> }
  const ids = [...new Set(itemIds.filter((id): id is string => Boolean(id)))]
  const metadata = new Map<string, Item>()
  for (let start = 0; start < ids.length; start += 80) {
    try {
      const params = new URLSearchParams({ Ids: ids.slice(start, start + 80).join(','), Fields: fields })
      const result = await emby.get<{ Items?: Item[] }>('/emby/Items?' + params, 5000)
      for (const item of result?.Items || []) metadata.set(item.Id, item)
    } catch {
      // Unavailable metadata should not hide the playback session.
    }
  }
  return metadata
}

async function watchingRows(sessions: EmbySession[]) {
  const playing = sessions.flatMap((session) => session.NowPlayingItem ? [{ session, item: session.NowPlayingItem }] : [])
  const episodes = await playingMetadata(playing.filter(({ item }) => item.Type === 'Episode' && !item.SeriesId)
    .map(({ item }) => item.Id), 'SeriesId')
  const artworkEnabled = playing.length > 0 && tmdbReady()
  const works = playing.map(({ session, item }) => {
    const isEpisode = item.Type === 'Episode'
    const seriesId = isEpisode ? item.SeriesId || episodes.get(item.Id)?.SeriesId || null : null
    const workId = isEpisode ? seriesId : item.Type === 'Movie' || item.Type === 'Series' ? item.Id || null : null
    // An episode's TMDB ID is not the show's ID; look up the parent series instead.
    const tmdbId = artworkEnabled && workId && !isEpisode ? tmdbProviderId(item.ProviderIds) : null
    return { session, seriesId, workId, tmdbId }
  })
  const metadata = artworkEnabled ? await playingMetadata(works.filter((w) => !w.tmdbId).map((w) => w.workId), 'ProviderIds') : null
  return works.map(({ session, seriesId, workId, tmdbId }) =>
    watchRow(session, seriesId, tmdbId ?? tmdbProviderId(workId ? metadata?.get(workId)?.ProviderIds : undefined)))
}

function watchRow(s: EmbySession, seriesId: string | null, tmdbId: string | null) {
  const item = s.NowPlayingItem
  const type = item?.Type || null
  const pos = s.PlayState?.PositionTicks ?? 0
  const runtime = item?.RunTimeTicks ?? 0
  const pct = runtime > 0 ? Math.min(100, Math.round((pos / runtime) * 100)) : null
  const tc = s.TranscodingInfo
  const mode = !tc ? '直连' : tc.IsVideoDirect && tc.IsAudioDirect ? '直连' : tc.IsVideoDirect ? '音频转码' : '转码'
  return {
    sessionId: s.Id,
    itemId: item?.Id || null,
    user: s.UserName || '未知',
    userId: s.UserId || null,
    title: item?.Name || '',
    series: item?.SeriesName || null,
    type,
    seriesId,
    season: item?.ParentIndexNumber ?? null,
    episode: item?.IndexNumber ?? null,
    device: s.DeviceName || null,
    client: s.Client || null,
    remote: s.RemoteEndPoint || null,
    paused: Boolean(s.PlayState?.IsPaused),
    positionSec: Math.round(pos / 10_000_000),
    runtimeMin: ticksToMin(item?.RunTimeTicks),
    runtimeSec: ticksToSec(item?.RunTimeTicks),
    percent: pct,
    mode,
    videoCodec: tc?.VideoCodec || null,
    audioCodec: tc?.AudioCodec || null,
    poster: mediaArtworkPath(type, tmdbId),
    backdrop: mediaArtworkPath(type, tmdbId, 'backdrop'),
    lastActivity: s.LastActivityDate || null,
  }
}

export async function libraryRoutes(app: FastifyInstance) {
  // 成员概览只提供设置的展示地址，从不返回面板连接 Emby 的地址。
  const dashboard = (adminView: boolean) => async (_req: FastifyRequest, reply: FastifyReply) => {
    let info: { Version: string; ServerName: string; OperatingSystem: string; Id: string } | null = null
    let sessions: EmbySession[] = []
    let counts: Record<string, number> | null = null
    let libs: Array<{ Name: string; ItemId: string; CollectionType?: string }> = []
    try {
      const [i, s, c, l] = await Promise.allSettled([
        emby.systemInfo(),
        emby.sessions(),
        emby.get<Record<string, number>>('/emby/Items/Counts'),
        emby.libraries(),
      ])
      if (i.status === 'fulfilled') info = i.value
      if (s.status === 'fulfilled') sessions = s.value
      if (c.status === 'fulfilled') counts = c.value
      if (l.status === 'fulfilled') libs = l.value
      if (adminView && i.status === 'rejected' && s.status === 'rejected') {
        return reply.code(502).send({ error: '无法连接 Emby 服务器' })
      }
    } catch {
      if (adminView) return reply.code(502).send({ error: '无法连接 Emby 服务器' })
    }
    const watched = await watchingRows(sessions)
    const pending = db.prepare("SELECT COUNT(*) AS n FROM media_requests WHERE status = 'pending'").get() as { n: number }
    const members = db.prepare('SELECT COUNT(*) AS n FROM panel_users').get() as { n: number }
    // 概览左栏的待处理清单，只取最近几条，完整列表去求片管理页
    const pendingRows = db
      .prepare(
        "SELECT id, title, year, user_name, created_at FROM media_requests WHERE status = 'pending' ORDER BY created_at DESC LIMIT 5",
      )
      .all() as Array<{ id: number; title: string; year: string | null; user_name: string | null; created_at: string }>

    return {
      online: Boolean(info),
      embyPublicUrl: displaySettings().embyPublicUrl,
      server: info
        ? {
            name: info.ServerName,
            version: info.Version,
            os: info.OperatingSystem,
            id: info.Id,
            ...(adminView && { embyUrl: effectiveBaseUrl(), panelUrl: config.publicUrl }),
          }
        : null,
      watching: watched,
      pending: pendingRows.map((r) => ({
        id: r.id,
        title: r.title,
        year: r.year,
        requester: r.user_name,
        createdAt: r.created_at,
      })),
      sessions: {
        total: sessions.length,
        watching: watched.length,
        paused: watched.filter((w) => w.paused).length,
        transcoding: watched.filter((w) => w.mode !== '直连').length,
      },
      library: {
        folders: libs.length,
        movies: counts?.MovieCount ?? 0,
        series: counts?.SeriesCount ?? 0,
        episodes: counts?.EpisodeCount ?? 0,
        boxSets: counts?.BoxSetCount ?? 0,
      },
      panel: {
        members: members.n,
        pendingRequests: pending.n,
      },
    }
  }
  app.get('/api/admin/dashboard', { preHandler: requireAdmin }, dashboard(true))
  app.get('/api/dashboard', { preHandler: requireMember }, dashboard(false))

  // Browse Emby items only; TMDB IDs narrow this same list and never query the TMDB catalog.
  const libraryList = async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { library?: string; q?: string; kind?: string; tmdb?: string; start?: string; limit?: string }
    const offset = Number(q.start)
    const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0
    const limit = Math.min(120, Math.max(12, Math.trunc(Number(q.limit)) || 60))
    const kind = q.kind || ''
    const term = String(q.q || '').trim().slice(0, 160)
    const tmdbId = String(q.tmdb || '').trim()
    if (kind && kind !== 'movie' && kind !== 'series') return reply.code(400).send({ error: '无效的影视类型' })
    if (tmdbId && (term || !parseMovieKey('movie:' + tmdbId))) {
      return reply.code(400).send({ error: '请输入有效的 TMDB ID，并单独搜索' })
    }
    const types = kind === 'movie' ? ['Movie'] : kind === 'series' ? ['Series'] : ['Movie', 'Series']
    const posterSource = libraryPosterSource()
    const tmdbConfigured = posterSource === 'tmdb' && tmdbReady()
    let libraries: Array<{ id: string; name: string; type: string | null; count: null }>
    try {
      libraries = (await emby.libraries()).map((lib) => ({
        id: lib.ItemId, name: lib.Name, type: lib.CollectionType || null, count: null,
      }))
    } catch {
      return reply.code(502).send({ error: '无法连接 Emby 服务器' })
    }
    if (q.library && !libraries.some((lib) => lib.id === q.library)) {
      return reply.code(404).send({ error: '该媒体库不存在，请重新选择' })
    }

    const params = new URLSearchParams({
      Recursive: 'true',
      IncludeItemTypes: types.join(','),
      IsPlaceHolder: 'false',
      SortBy: 'DateCreated',
      SortOrder: 'Descending',
      StartIndex: String(start),
      Limit: String(limit),
      Fields: 'ProductionYear,RunTimeTicks,CommunityRating' + (posterSource === 'tmdb' || tmdbId ? ',ProviderIds' : ''),
    })
    if (q.library) params.set('ParentId', q.library)
    if (term) {
      params.delete('SortBy')
      params.delete('SortOrder')
      params.set('SearchTerm', term)
    }
    if (tmdbId) params.set('AnyProviderIdEquals', 'tmdb.' + tmdbId)

    let items: EmbyItem[] = []
    let total = 0
    try {
      const res = await emby.get<{ Items?: EmbyItem[]; TotalRecordCount?: number }>('/emby/Items?' + params.toString())
      items = res.Items || []
      total = res.TotalRecordCount ?? 0
    } catch {
      return reply.code(502).send({ error: '读取媒体列表失败' })
    }

    // 同名同年版本归为一部，优先保留当前海报源能取到图片的版本。
    const priority = (it: EmbyItem) =>
      (posterSource === 'tmdb' && movieKeyOf(it) ? 4 : 0) +
      (posterSource === 'emby' && it.ImageTags?.Primary ? 4 : 0) +
      (it.RunTimeTicks ? 1 : 0)
    const fetched = items.length
    const unique = new Map<string, EmbyItem>()
    for (const it of items) {
      if (!it.Id || !types.includes(it.Type) || it.LocationType === 'Virtual' || it.IsPlaceHolder || it.IsMissing) continue
      if (tmdbId && movieKeyOf(it)?.split(':')[1] !== tmdbId) continue
      const key = JSON.stringify([it.Type, it.Name, it.ProductionYear ?? null])
      const previous = unique.get(key)
      if (!previous || priority(it) > priority(previous)) unique.set(key, it)
    }
    // Advance by Emby's raw offsets, even if a page contained versions or placeholders.
    const hasMore = fetched > 0 && (total > 0 ? start + fetched < total : fetched === limit)
    return {
      libraries,
      posterSource,
      tmdbConfigured,
      total: hasMore ? Math.max(total, start + fetched) : start + unique.size,
      hasMore,
      nextStart: start + fetched,
      items: [...unique.values()].slice(0, limit).map((it) => {
        const movieKey = tmdbConfigured ? movieKeyOf(it) : null
        return {
          id: it.Id,
          name: it.Name,
          type: it.Type,
          year: it.ProductionYear ?? null,
          premiereDate: /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(it.PremiereDate ?? '') ? it.PremiereDate!.slice(0, 10) : null,
          rating: it.CommunityRating ?? null,
          runtimeMin: ticksToMin(it.RunTimeTicks),
          poster: posterSource === 'tmdb'
            ? (movieKey ? `/api/library/poster/${movieKey.replace(':', '/')}?sig=${posterSignature(movieKey)}` : null)
            : (it.ImageTags?.Primary ? '/api/img/' + it.Id + '?h=320' : null),
        }
      }),
    }
  }
  app.get('/api/admin/library', { preHandler: requireAdmin }, libraryList)
  app.get('/api/library', { preHandler: requireMember }, libraryList)

  // TMDB 模式下按需查询海报地址，图片字节由浏览器直接向 TMDB CDN 获取。
  app.get('/api/library/poster/:type/:id', { preHandler: requireMember }, async (req, reply) => {
    const { type, id } = req.params as { type: string; id: string }
    const movieKey = type + ':' + id
    if (!parseMovieKey(movieKey)) return reply.code(400).send({ error: '影片编号不合法' })
    if (libraryPosterSource() !== 'tmdb' || !tmdbReady()) return reply.code(404).send({ error: 'TMDB 海报未启用' })
    if (!validPosterSignature(movieKey, (req.query as { sig?: unknown }).sig)) {
      return reply.code(404).send({ error: '没有海报' })
    }
    return sendTmdbArtwork(reply, movieKey, 'poster')
  })

  // Playback artwork always uses TMDB, independent of the library's poster source.
  app.get('/api/tmdb/artwork/:type/:id/:kind', { preHandler: requireMember }, async (req, reply) => {
    const { type, id, kind } = req.params as { type: string; id: string; kind: string }
    const movieKey = type + ':' + id
    if (!parseMovieKey(movieKey) || (kind !== 'poster' && kind !== 'backdrop')) {
      return reply.code(400).send({ error: '图片地址不合法' })
    }
    if (!tmdbReady() || !validMediaArtworkSignature(movieKey, kind, (req.query as { sig?: unknown }).sig)) {
      return reply.code(404).send({ error: '没有图片' })
    }
    return sendTmdbArtwork(reply, movieKey, kind)
  })

  // 海报代理：浏览器不直连 Emby，避免把 API Key 暴露到前端
  app.get('/api/img/:id', { preHandler: requireMember }, async (req, reply) => {
    const id = String((req.params as { id: string }).id || '')
    const h = Math.min(1600, Math.max(80, Number((req.query as { h?: string }).h) || 320))
    const kind = String((req.query as { type?: string }).type) === 'backdrop' ? 'Backdrop' : 'Primary'
    if (!/^[A-Za-z0-9]+$/.test(id)) return reply.code(400).send({ error: '无效的图片 ID' })
    try {
      const img = await emby.binary('/emby/Items/' + id + '/Images/' + kind + '?maxHeight=' + h + '&quality=85')
      return reply.header('content-type', img.contentType).header('cache-control', 'private, max-age=86400').send(img.buffer)
    } catch {
      return reply.code(404).send({ error: '没有海报' })
    }
  })
}
