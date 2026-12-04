import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { db, audit, getSetting, setSetting } from '../db.js'
import { emby } from '../emby.js'
import { requireAdmin, requireMember } from '../session.js'

const TICKS = 10_000_000

interface PlayRow {
  id: number
  emby_user_id: string
  user_name: string | null
  item_id: string | null
  item_name: string | null
  item_type: string | null
  series_name: string | null
  season: number | null
  episode: number | null
  started_at: string
  ended_at: string | null
  duration_sec: number
  position_sec: number
  method: string | null
  device: string | null
  client: string | null
  ip: string | null
  session_id: string | null
}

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
    IndexNumber?: number
    ParentIndexNumber?: number
    RunTimeTicks?: number
  }
  Session?: { Id?: string; DeviceName?: string; Client?: string; RemoteEndPoint?: string; PlayState?: { PositionTicks?: number } }
}

function secs(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? Math.max(0, Math.round(n / TICKS)) : 0
}

function openRecordFor(sessionId: string | undefined, itemId: string | undefined) {
  if (!sessionId || !itemId) return null
  return db
    .prepare('SELECT * FROM play_records WHERE session_id = ? AND item_id = ? AND ended_at IS NULL ORDER BY id DESC LIMIT 1')
    .get(sessionId, itemId) as unknown as PlayRow | null
}

function startRecord(h: HookBody) {
  const user = h.User || {}
  const item = h.Item || {}
  const session = h.Session || {}
  if (!user.Id || !item.Id) return null
  const existing = openRecordFor(session.Id, item.Id)
  const position = secs(session.PlayState?.PositionTicks)
  if (existing) {
    db.prepare('UPDATE play_records SET position_sec = ?, duration_sec = ? WHERE id = ?').run(position, secs(item.RunTimeTicks), existing.id)
    return existing.id
  }
  const info = db
    .prepare(
      `INSERT INTO play_records
       (emby_user_id, user_name, item_id, item_name, item_type, series_name, season, episode,
        started_at, duration_sec, position_sec, method, device, client, ip, session_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      user.Id,
      user.Name || null,
      item.Id,
      item.Name || null,
      item.Type || null,
      item.SeriesName || null,
      item.ParentIndexNumber ?? null,
      item.IndexNumber ?? null,
      new Date().toISOString(),
      secs(item.RunTimeTicks),
      position,
      'webhook',
      session.DeviceName || null,
      session.Client || null,
      session.RemoteEndPoint || null,
      session.Id || null,
    )
  return Number(info.lastInsertRowid)
}

function touchRecord(h: HookBody, end: boolean) {
  const item = h.Item || {}
  const session = h.Session || {}
  const row = openRecordFor(session.Id, item.Id)
  if (!row) return startRecord(h)
  const position = secs(session.PlayState?.PositionTicks) || row.position_sec
  db.prepare('UPDATE play_records SET position_sec = ?, ended_at = ?, duration_sec = ? WHERE id = ?').run(
    position,
    end ? new Date().toISOString() : null,
    row.duration_sec || secs(item.RunTimeTicks),
    row.id,
  )
  return row.id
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

  app.get('/api/admin/webhook', { preHandler: requireAdmin }, async () => {
    const token = webhookToken()
    return { url: '/api/emby/webhook?key=' + token, token }
  })

  app.get('/api/admin/plays', { preHandler: requireAdmin }, async (req) => {
    const q = z
      .object({
        limit: z.coerce.number().int().min(1).max(500).default(100),
        user: z.string().optional(),
        search: z.string().optional(),
      })
      .parse(req.query ?? {})
    const where: string[] = []
    const args: unknown[] = []
    if (q.user) {
      where.push('emby_user_id = ?')
      args.push(q.user)
    }
    if (q.search) {
      where.push('(item_name LIKE ? OR series_name LIKE ?)')
      args.push('%' + q.search + '%', '%' + q.search + '%')
    }
    const sql =
      'SELECT * FROM play_records' +
      (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY started_at DESC LIMIT ?'
    const rows = db.prepare(sql).all(...(args as never[]), q.limit) as unknown as PlayRow[]

    // 同一部影视只出一张卡：按单集合并，留最近一次
    const groups = new Map<string, PlayRow[]>()
    for (const r of rows) {
      const key = r.item_id || 'n:' + (r.series_name || '') + '|' + (r.item_name || '')
      const list = groups.get(key)
      if (list) list.push(r)
      else groups.set(key, [r])
    }
    const ids = [...groups.values()]
      .map((g) => g[0].item_id)
      .filter((x): x is string => Boolean(x))
      .slice(0, 80)
    const runtime = new Map<string, number>()
    if (ids.length) {
      try {
        const res = await emby.get<{ Items?: Array<{ Id: string; RunTimeTicks?: number }> }>(
          '/emby/Items?Ids=' + ids.join(',') + '&Fields=RunTimeTicks',
        )
        for (const it of res?.Items || []) {
          if (it.RunTimeTicks) runtime.set(it.Id, Math.round(it.RunTimeTicks / 10_000_000))
        }
      } catch {}
    }
    const items = [...groups.entries()]
      .map(([key, list]) => {
        const latest = list[0]
        const runtimeSec = latest.item_id ? (runtime.get(latest.item_id) ?? null) : null
        const positionSec = latest.position_sec || 0
        const percent =
          runtimeSec && runtimeSec > 0 ? Math.min(100, Math.round((positionSec / runtimeSec) * 100)) : null
        const done = Boolean(latest.ended_at) && (percent === null || percent >= 90)
        return {
          key,
          itemId: latest.item_id,
          title: latest.series_name || latest.item_name || '未知内容',
          episode: latest.series_name
            ? (latest.season ? 'S' + latest.season : '') + (latest.episode ? 'E' + latest.episode : '')
            : null,
          name: latest.series_name ? latest.item_name : null,
          type: latest.item_type,
          poster: latest.item_id ? '/api/img/' + latest.item_id + '?h=200' : null,
          plays: list.length,
          users: new Set(list.map((x) => x.emby_user_id)).size,
          user: latest.user_name,
          lastAt: latest.started_at,
          positionSec,
          runtimeSec,
          percent,
          playing: !latest.ended_at,
          player: latest.client || latest.device || null,
          status: done ? 'done' : 'watching',
        }
      })
      .sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1))

    const since = new Date(Date.now() - 7 * 86400_000).toISOString()
    const stats = db
      .prepare('SELECT COUNT(*) AS plays, COUNT(DISTINCT emby_user_id) AS people, SUM(position_sec) AS secs FROM play_records WHERE started_at >= ?')
      .get(since) as { plays: number; people: number; secs: number | null }

    const byUser = db
      .prepare('SELECT user_name, COUNT(*) AS plays, SUM(position_sec) AS secs FROM play_records WHERE started_at >= ? GROUP BY emby_user_id ORDER BY plays DESC LIMIT 8')
      .all(since) as Array<{ user_name: string; plays: number; secs: number | null }>

    return {
      rows: rows.map((r) => ({ ...r, position_sec: r.position_sec, playing: r.ended_at === null })),
      items,
      stats: { plays: stats.plays, people: stats.people, hours: Math.round((stats.secs || 0) / 360) / 10 },
      byUser,
    }
  })

  app.get('/api/me/plays', { preHandler: requireMember }, async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    if (!m.embyUserId) return { items: [], total: 0, hours: 0 }

    const rows = db
      .prepare('SELECT * FROM play_records WHERE emby_user_id = ? ORDER BY started_at DESC LIMIT 600')
      .all(m.embyUserId) as unknown as PlayRow[]
    const total = db
      .prepare('SELECT COUNT(*) AS c, SUM(position_sec) AS s FROM play_records WHERE emby_user_id = ?')
      .get(m.embyUserId) as { c: number; s: number | null }

    // 按单集合并：同一条目重看多次只留一张卡
    const groups = new Map<string, PlayRow[]>()
    for (const r of rows) {
      const key = r.item_id || 'n:' + (r.series_name || '') + '|' + (r.item_name || '')
      const list = groups.get(key)
      if (list) list.push(r)
      else groups.set(key, [r])
    }

    // 向 Emby 批量取真实片长，进度条才有分母
    const ids = [...groups.values()]
      .map((g) => g[0].item_id)
      .filter((x): x is string => Boolean(x))
      .slice(0, 80)
    const runtime = new Map<string, number>()
    if (ids.length) {
      try {
        const res = await emby.get<{ Items?: Array<{ Id: string; RunTimeTicks?: number }> }>(
          '/emby/Items?Ids=' + ids.join(',') + '&Fields=RunTimeTicks',
        )
        for (const it of res?.Items || []) {
          if (it.RunTimeTicks) runtime.set(it.Id, Math.round(it.RunTimeTicks / 10_000_000))
        }
      } catch {}
    }

    const marks = new Map<string, string>()
    const markRows = db
      .prepare('SELECT item_key, status FROM watch_marks WHERE emby_user_id = ?')
      .all(m.embyUserId) as Array<{ item_key: string; status: string }>
    for (const r of markRows) marks.set(r.item_key, r.status)

    const items = [...groups.entries()].map(([key, list]) => {
      const latest = list[0]
      const runtimeSec = latest.item_id ? (runtime.get(latest.item_id) ?? null) : null
      const positionSec = latest.position_sec || 0
      const percent =
        runtimeSec && runtimeSec > 0 ? Math.min(100, Math.round((positionSec / runtimeSec) * 100)) : null
      const auto: 'done' | 'watching' =
        latest.ended_at && (percent === null ? true : percent >= 90) ? 'done' : 'watching'
      const mark = marks.get(key)
      const status: 'done' | 'watching' = mark === 'done' || mark === 'watching' ? mark : auto
      return {
        key,
        itemId: latest.item_id,
        title: latest.series_name || latest.item_name || '未知内容',
        episode: latest.series_name
          ? (latest.season ? 'S' + latest.season : '') + (latest.episode ? 'E' + latest.episode : '')
          : null,
        name: latest.series_name ? latest.item_name : null,
        type: latest.item_type,
        poster: latest.item_id ? '/api/img/' + latest.item_id + '?h=200' : null,
        plays: list.length,
        lastAt: latest.started_at,
        positionSec,
        runtimeSec,
        percent,
        status,
        player: latest.client || latest.device || null,
      }
    })

    items.sort((a, b) => (a.lastAt < b.lastAt ? 1 : -1))
    return { items, total: total.c, hours: Math.round((total.s || 0) / 360) / 10 }
  })

  app.post('/api/me/plays/mark', { preHandler: requireMember }, async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    if (!m.embyUserId) return reply.code(400).send({ error: '没有绑定 Emby 账号' })
    const parsed = z
      .object({ key: z.string().min(1).max(240), status: z.enum(['done', 'watching']) })
      .safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: '参数不对' })
    db.prepare(
      'INSERT INTO watch_marks (emby_user_id, item_key, status, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(emby_user_id, item_key) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at',
    ).run(m.embyUserId, parsed.data.key, parsed.data.status, new Date().toISOString())
    return { ok: true }
  })
}

/** 兜底：轮询 Emby 会话，补上 Webhook 漏掉的事件 */
export async function pollSessions(): Promise<void> {
  let sessions
  try {
    sessions = await emby.sessions()
  } catch {
    return
  }
  const active: string[] = []
  for (const s of sessions) {
    const item = s.NowPlayingItem
    if (!item) continue
    active.push(item.Id + '|' + (s.Id || ''))
    const hook: HookBody = {
      User: { Id: s.UserId, Name: s.UserName },
      Item: {
        Id: item.Id,
        Name: item.Name,
        Type: item.Type,
        SeriesName: item.SeriesName,
        IndexNumber: item.IndexNumber,
        ParentIndexNumber: item.ParentIndexNumber,
        RunTimeTicks: item.RunTimeTicks,
      },
      Session: {
        Id: s.Id,
        DeviceName: s.DeviceName,
        Client: s.Client,
        RemoteEndPoint: s.RemoteEndPoint,
        PlayState: { PositionTicks: s.PlayState?.PositionTicks },
      },
    }
    startRecord(hook)
  }

  // 关闭已经不在播放的会话
  const open = db
    .prepare("SELECT * FROM play_records WHERE ended_at IS NULL AND started_at < ?")
    .all(new Date(Date.now() - 90_000).toISOString()) as unknown as PlayRow[]
  for (const r of open) {
    const key = (r.item_id || '') + '|' + (r.session_id || '')
    if (active.includes(key)) continue
    db.prepare('UPDATE play_records SET ended_at = ? WHERE id = ?').run(new Date().toISOString(), r.id)
  }
}

export { audit }
