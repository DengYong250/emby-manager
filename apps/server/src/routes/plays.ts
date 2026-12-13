import type { FastifyInstance, FastifyReply } from 'fastify'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { db, audit, getSetting, setSetting } from '../db.js'
import { config } from '../config.js'
import { emby } from '../emby.js'
import { applyHistoryAction, historyActionSchema, HistoryActionError, historyItems, historyViewers, saveWatchMark, workKeyOf, type PlayRow } from '../play-history.js'
import { requireAdmin, requireMember } from '../session.js'

const TICKS = 10_000_000

export function webhookToken(): string {
  let token = getSetting('webhook_token')
  if (!token) {
    token = randomBytes(16).toString('hex')
    setSetting('webhook_token', token)
  }
  return token
}

interface HookBody {
  Event?: string
  User?: { Id?: string; Name?: string }
  Item?: {
    Id?: string
    Name?: string
    Type?: string
    SeriesName?: string
    SeriesId?: string
    IndexNumber?: number
    ParentIndexNumber?: number
    RunTimeTicks?: number
    ProviderIds?: Record<string, string | number>
  }
  Session?: { Id?: string; DeviceName?: string; Client?: string; RemoteEndPoint?: string; PlayState?: { PositionTicks?: number } }
}

function secs(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.round(n / TICKS)) : 0
}

function openRecordFor(userId: string | undefined, sessionId: string | undefined, itemId: string | undefined) {
  if (!userId || !sessionId || !itemId) return null
  return db.prepare(`SELECT * FROM play_records WHERE emby_user_id = ? AND session_id = ? AND item_id = ?
    AND ended_at IS NULL ORDER BY id DESC LIMIT 1`).get(userId, sessionId, itemId) as unknown as PlayRow | undefined
}

function startRecord(h: HookBody, end = false) {
  const user = h.User || {}
  const item = h.Item || {}
  const session = h.Session || {}
  if (!user.Id || !item.Id) return null
  const existing = openRecordFor(user.Id, session.Id, item.Id)
  const position = secs(session.PlayState?.PositionTicks)
  if (existing) {
    db.prepare(`UPDATE play_records SET position_sec = ?, duration_sec = ?, series_id = COALESCE(?, series_id),
      season = COALESCE(?, season), work_key = COALESCE(?, work_key) WHERE id = ?`)
      .run(position, secs(item.RunTimeTicks), item.SeriesId || null, item.ParentIndexNumber ?? null,
        workKeyOf(item.Type, item.ProviderIds), existing.id)
    return existing.id
  }
  const now = new Date().toISOString()
  const info = db.prepare(`INSERT INTO play_records
    (emby_user_id, user_name, item_id, item_name, item_type, series_name, series_id, work_key, season, episode,
     started_at, ended_at, duration_sec, position_sec, method, device, client, ip, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(user.Id, user.Name || null, item.Id, item.Name || null, item.Type || null, item.SeriesName || null,
      item.SeriesId || null, workKeyOf(item.Type, item.ProviderIds), item.ParentIndexNumber ?? null, item.IndexNumber ?? null, now, end ? now : null,
      secs(item.RunTimeTicks), position, 'webhook', session.DeviceName || null, session.Client || null,
      session.RemoteEndPoint || null, session.Id || null)
  return Number(info.lastInsertRowid)
}

function touchRecord(h: HookBody, end: boolean) {
  const userId = h.User?.Id
  const item = h.Item || {}
  const session = h.Session || {}
  const row = openRecordFor(userId, session.Id, item.Id)
  if (!row) {
    // Duplicate stop/progress notifications must not restore a just-deleted session.
    if (userId && session.Id && item.Id && db.prepare(`SELECT 1 FROM play_records
      WHERE emby_user_id = ? AND session_id = ? AND item_id = ? AND deleted_at IS NOT NULL LIMIT 1`)
      .get(userId, session.Id, item.Id)) return null
    return startRecord(h, end)
  }
  const position = secs(session.PlayState?.PositionTicks) || row.position_sec
  db.prepare(`UPDATE play_records SET position_sec = ?, ended_at = ?, duration_sec = ?, series_id = COALESCE(?, series_id),
    season = COALESCE(?, season), work_key = COALESCE(?, work_key) WHERE id = ?`).run(position, end ? new Date().toISOString() : null,
    row.duration_sec || secs(item.RunTimeTicks), item.SeriesId || null, item.ParentIndexNumber ?? null,
    workKeyOf(item.Type, item.ProviderIds), row.id)
  return row.id
}

async function runHistoryAction(body: unknown, reply: FastifyReply, actor: string, owner?: string) {
  const parsed = historyActionSchema.safeParse(body)
  if (!parsed.success) return reply.code(400).send({ error: '观影记录操作参数不对。' })
  try {
    return await applyHistoryAction(parsed.data, actor, owner)
  } catch (error) {
    if (error instanceof HistoryActionError) return reply.code(error.status).send({ error: error.message })
    throw error
  }
}

export async function playRoutes(app: FastifyInstance) {
  app.post('/api/emby/webhook', async (req, reply) => {
    const token = String((req.query as { key?: string }).key || '')
    if (!token || token !== webhookToken()) return reply.code(401).send({ error: 'bad token' })
    const body = (req.body || {}) as HookBody
    const ev = String(body.Event || '').toLowerCase()
    let id: number | null = null
    if (ev.includes('start') || ev.includes('unpause')) id = startRecord(body)
    else if (ev.includes('stop') || ev.includes('end')) id = touchRecord(body, true)
    else if (ev.includes('pause') || ev.includes('progress')) id = touchRecord(body, false)
    return { ok: true, event: ev, record: id }
  })

  app.get('/api/admin/webhook', { preHandler: requireAdmin }, async (_req, reply) => {
    const token = config.localPreview ? getSetting('webhook_token') : webhookToken()
    if (!token) return reply.code(404).send({ error: '原项目未配置 Webhook 密钥' })
    return { url: '/api/emby/webhook?key=' + token, token }
  })

  app.get('/api/admin/plays', { preHandler: requireAdmin }, async (req, reply) => {
    const query = z.object({
      limit: z.coerce.number().int().min(1).max(500).default(100),
      user: z.string().max(256).optional(),
      search: z.string().max(256).optional(),
    }).safeParse(req.query ?? {})
    if (!query.success) return reply.code(400).send({ error: '筛选参数不对。' })
    const q = query.data
    const userScope = q.user ? ' AND emby_user_id = ?' : ''
    const userArgs = q.user ? [q.user] : []
    const search = q.search ? ' AND (item_name LIKE ? OR series_name LIKE ?)' : ''
    const searchArgs = q.search ? ['%' + q.search + '%', '%' + q.search + '%'] : []
    const rows = db.prepare(`SELECT * FROM play_records WHERE deleted_at IS NULL${userScope}${search}
      ORDER BY started_at DESC, id DESC LIMIT ?`).all(...userArgs, ...searchArgs, q.limit) as unknown as PlayRow[]
    const viewers = historyViewers()
    const items = await historyItems(rows, new Map(viewers.map(({ id, name }) => [id, name])))
    const since = new Date(Date.now() - 7 * 86400_000).toISOString()
    const stats = db.prepare(`SELECT COUNT(*) AS plays, COUNT(DISTINCT emby_user_id) AS people, SUM(position_sec) AS secs
      FROM play_records WHERE deleted_at IS NULL AND started_at >= ?${userScope}`)
      .get(since, ...userArgs) as { plays: number; people: number; secs: number | null }
    const byUser = db.prepare(`SELECT user_name, COUNT(*) AS plays, SUM(position_sec) AS secs FROM play_records
      WHERE deleted_at IS NULL AND started_at >= ?${userScope} GROUP BY emby_user_id ORDER BY plays DESC LIMIT 8`)
      .all(since, ...userArgs)
    return {
      rows: rows.map((r) => ({ ...r, playing: r.ended_at === null })), items, viewers,
      stats: { plays: stats.plays, people: stats.people, hours: Math.round((stats.secs || 0) / 360) / 10 }, byUser,
    }
  })

  app.get('/api/me/plays', async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    if (!m.embyUserId) return { items: [], total: 0, hours: 0 }
    const rows = db.prepare(`SELECT * FROM play_records WHERE deleted_at IS NULL AND emby_user_id = ?
      ORDER BY started_at DESC, id DESC LIMIT 600`).all(m.embyUserId) as unknown as PlayRow[]
    const total = db.prepare('SELECT COUNT(*) AS c, SUM(position_sec) AS s FROM play_records WHERE deleted_at IS NULL AND emby_user_id = ?')
      .get(m.embyUserId) as { c: number; s: number | null }
    return { items: await historyItems(rows), total: total.c, hours: Math.round((total.s || 0) / 360) / 10 }
  })

  app.post('/api/admin/plays/action', { preHandler: requireAdmin }, (req, reply) => runHistoryAction(req.body, reply, 'admin'))
  app.post('/api/me/plays/action', async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    if (!m.embyUserId) return reply.code(400).send({ error: '没有绑定 Emby 账号' })
    return runHistoryAction(req.body, reply, 'u:' + m.panelUserId, m.embyUserId)
  })

  app.post('/api/me/plays/mark', async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    if (!m.embyUserId) return reply.code(400).send({ error: '没有绑定 Emby 账号' })
    const parsed = z.object({ key: z.string().min(1).max(240), status: z.enum(['done', 'watching']) }).safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: '参数不对' })
    const { key, status } = parsed.data
    const found = db.prepare(`SELECT 1 FROM play_records WHERE emby_user_id = ? AND deleted_at IS NULL AND
      (item_id = ? OR (NULLIF(item_id, '') IS NULL AND ('r:' || id) = ?)) LIMIT 1`).get(m.embyUserId, key, key)
    if (!found) return reply.code(404).send({ error: '找不到这条观影记录。' })
    saveWatchMark(m.embyUserId, key, status)
    return { ok: true }
  })
}

/** 兜底：轮询 Emby 会话，补上 Webhook 漏掉的事件 */
export async function pollSessions(): Promise<void> {
  let sessions
  try { sessions = await emby.sessions() } catch { return }
  const active = new Set<string>()
  for (const s of sessions) {
    const item = s.NowPlayingItem
    if (!item || !s.UserId) continue
    active.add(JSON.stringify([s.UserId, item.Id, s.Id || '']))
    startRecord({
      User: { Id: s.UserId, Name: s.UserName },
      Item: { Id: item.Id, Name: item.Name, Type: item.Type, SeriesName: item.SeriesName, SeriesId: item.SeriesId,
        IndexNumber: item.IndexNumber, ParentIndexNumber: item.ParentIndexNumber, RunTimeTicks: item.RunTimeTicks,
        ProviderIds: item.ProviderIds },
      Session: { Id: s.Id, DeviceName: s.DeviceName, Client: s.Client, RemoteEndPoint: s.RemoteEndPoint,
        PlayState: { PositionTicks: s.PlayState?.PositionTicks } },
    })
  }

  const ended = new Date().toISOString()
  const open = db.prepare('SELECT * FROM play_records WHERE ended_at IS NULL AND started_at < ?')
    .all(new Date(Date.now() - 90_000).toISOString()) as unknown as PlayRow[]
  for (const r of open) {
    if (active.has(JSON.stringify([r.emby_user_id, r.item_id || '', r.session_id || '']))) continue
    db.prepare('UPDATE play_records SET ended_at = ? WHERE id = ?').run(ended, r.id)
  }
  // Keep only a short-lived tombstone for late duplicates of stop events.
  db.prepare('DELETE FROM play_records WHERE deleted_at IS NOT NULL AND ended_at < ?')
    .run(new Date(Date.now() - 5 * 60_000).toISOString())
}

export { audit }
