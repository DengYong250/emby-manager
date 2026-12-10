import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db, audit } from '../db.js'
import { requireAdmin, requireMember } from '../session.js'
import { tmdbResolve, tmdbSearch, tmdbReady, TmdbError } from '../tmdb.js'
import { getAvatar } from '../avatars.js'

interface ReqRow {
  id: number
  user_id: number | null
  user_name: string | null
  title: string
  original: string | null
  year: string | null
  catalog_key: string | null
  kind: string | null
  poster: string | null
  note: string | null
  status: string
  admin_note: string | null
  version: number
  created_at: string
  updated_at: string | null
}

const STATUSES = ['pending', 'done', 'dropped'] as const

function actorKey(role: string, panelUserId: number): string {
  return role === 'admin' ? 'admin' : 'u' + panelUserId
}

function shape(row: ReqRow, actor: string) {
  const supporters = (db.prepare('SELECT COUNT(*) AS c FROM media_request_supporters WHERE request_id = ?').get(row.id) as { c: number }).c
  const nudges = (db.prepare('SELECT COUNT(*) AS c FROM media_request_nudges WHERE request_id = ?').get(row.id) as { c: number }).c
  const mineSupport = Boolean(db.prepare('SELECT 1 FROM media_request_supporters WHERE request_id = ? AND actor = ?').get(row.id, actor))
  const mineNudge = db.prepare('SELECT created_at FROM media_request_nudges WHERE request_id = ? AND actor = ?').get(row.id, actor) as { created_at: string } | undefined
  return {
    id: row.id,
    movieKey: row.catalog_key,
    title: row.title,
    original: row.original,
    year: row.year,
    kind: row.kind,
    poster: row.poster,
    note: row.note,
    status: row.status,
    adminNote: row.admin_note,
    version: row.version,
    requester: row.user_name,
    requesterAvatar: row.user_id !== null ? getAvatar(row.user_id) : row.user_name === '管理员' ? getAvatar(0) : null,
    supporters,
    nudges,
    mineSupport,
    nudgedAt: mineNudge?.created_at ?? null,
    mine: row.user_id !== null && actor !== 'admin' ? 'u' + row.user_id === actor : false,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function eventsFor(id: number, limit = 20) {
  return db
    .prepare('SELECT id, kind, status, message, actor, created_at FROM media_request_events WHERE request_id = ? ORDER BY id DESC LIMIT ?')
    .all(id, limit)
}

export async function requestRoutes(app: FastifyInstance) {
  // TMDB 搜索：登录成员与管理员都能用
  app.get('/api/tmdb/search', { preHandler: requireMember }, async (req, reply) => {
    const q = z.object({ q: z.string().min(1).max(120) }).safeParse(req.query ?? {})
    if (!q.success) return reply.code(400).send({ error: '请输入片名' })
    try {
      return await tmdbSearch(q.data.q)
    } catch (e) {
      const err = e as TmdbError
      return reply.code(err.status || 502).send({ error: err.message || '搜索失败' })
    }
  })

  app.get('/api/tmdb/status', async () => ({ configured: tmdbReady() }))

  // 求片广场：登录后可见
  app.get('/api/requests', { preHandler: requireMember }, async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    const actor = actorKey(m.session.role, m.panelUserId)
    const rows = db
      .prepare(
        "SELECT * FROM media_requests ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, created_at DESC LIMIT 200",
      )
      .all() as unknown as ReqRow[]
    return { rows: rows.map((r) => shape(r, actor)) }
  })

  // 提交求片：同一部片只保留一条，重复提交自动变成「同求」
  app.post(
    '/api/requests',
    { preHandler: requireMember, config: { rateLimit: { max: 60, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      const m = await requireMember(req, reply)
      if (!m) return
      const parsed = z.object({ movieKey: z.string().min(3).max(40), note: z.string().max(200).optional() }).safeParse(req.body ?? {})
      if (!parsed.success) return reply.code(400).send({ error: '请选择要求的影片' })
      let movie
      try {
        movie = await tmdbResolve(parsed.data.movieKey)
      } catch (e) {
        const err = e as TmdbError
        return reply.code(err.status || 502).send({ error: err.message || 'TMDB 查询失败' })
      }
      if (!movie) return reply.code(404).send({ error: 'TMDB 上找不到这部片' })

      const actor = actorKey(m.session.role, m.panelUserId)
      const existing = db.prepare('SELECT * FROM media_requests WHERE catalog_key = ?').get(movie.movieKey) as unknown as ReqRow | undefined
      if (existing) {
        db.prepare('INSERT OR IGNORE INTO media_request_supporters (request_id, actor) VALUES (?, ?)').run(existing.id, actor)
        return { exists: true, request: shape(existing, actor) }
      }

      const info = db
        .prepare(
          `INSERT INTO media_requests
           (user_id, user_name, title, original, year, catalog_key, kind, poster, note, status, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1)`,
        )
        .run(
          m.session.role === 'admin' ? null : m.panelUserId,
          m.name,
          movie.title,
          movie.original,
          movie.year ? String(movie.year) : null,
          movie.movieKey,
          movie.kind,
          movie.poster,
          parsed.data.note || null,
        )
      const id = Number(info.lastInsertRowid)
      db.prepare('INSERT OR IGNORE INTO media_request_supporters (request_id, actor) VALUES (?, ?)').run(id, actor)
      db.prepare("INSERT INTO media_request_events (request_id, kind, status, message, actor) VALUES (?, 'create', 'pending', ?, ?)").run(
        id,
        parsed.data.note || null,
        m.name,
      )
      audit(m.name, 'request.create', String(id), { movieKey: movie.movieKey, title: movie.title })
      const row = db.prepare('SELECT * FROM media_requests WHERE id = ?').get(id) as unknown as ReqRow
      return { exists: false, request: shape(row, actor) }
    },
  )

  // 单条求片：成员看进度、管理员看处理记录，都走这里
  app.get('/api/requests/:id', { preHandler: requireMember }, async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    const id = Number((req.params as { id: string }).id)
    if (!Number.isInteger(id) || id <= 0) return reply.code(404).send({ error: '求片不存在' })
    const row = db.prepare('SELECT * FROM media_requests WHERE id = ?').get(id) as unknown as ReqRow | undefined
    if (!row) return reply.code(404).send({ error: '求片不存在' })
    const actor = actorKey(m.session.role, m.panelUserId)
    return { request: shape(row, actor), events: eventsFor(id, 40) }
  })

  app.post('/api/requests/:id/support', { preHandler: requireMember }, async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    const id = Number((req.params as { id: string }).id)
    const row = db.prepare('SELECT * FROM media_requests WHERE id = ?').get(id) as unknown as ReqRow | undefined
    if (!row) return reply.code(404).send({ error: '求片不存在' })
    if (row.status !== 'pending') return reply.code(409).send({ error: '这条求片已经结束了' })
    const actor = actorKey(m.session.role, m.panelUserId)
    const changed = db.prepare('INSERT OR IGNORE INTO media_request_supporters (request_id, actor) VALUES (?, ?)').run(id, actor).changes
    if (changed) audit(m.name, 'request.support', String(id), null)
    return { ok: true, added: Boolean(changed), request: shape(row, actor) }
  })

  app.post('/api/requests/:id/nudge', { preHandler: requireMember }, async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    const id = Number((req.params as { id: string }).id)
    const row = db.prepare('SELECT * FROM media_requests WHERE id = ?').get(id) as unknown as ReqRow | undefined
    if (!row) return reply.code(404).send({ error: '求片不存在' })
    if (row.status !== 'pending') return reply.code(409).send({ error: '这条求片已经结束了，不能再催' })
    const actor = actorKey(m.session.role, m.panelUserId)
    const changed = db
      .prepare("INSERT OR IGNORE INTO media_request_nudges (request_id, actor, created_at) VALUES (?, ?, datetime('now'))")
      .run(id, actor).changes
    if (changed) {
      db.prepare("INSERT INTO media_request_events (request_id, kind, status, message, actor) VALUES (?, 'nudge', 'pending', '催了一下', ?)").run(id, m.name)
      audit(m.name, 'request.nudge', String(id), null)
    }
    return { ok: true, added: Boolean(changed), request: shape(row, actor) }
  })

  app.get('/api/admin/requests', { preHandler: requireAdmin }, async (req) => {
    const q = z
      .object({ status: z.enum(STATUSES).optional(), q: z.string().max(80).optional() })
      .parse(req.query ?? {})
    const where: string[] = []
    const args: unknown[] = []
    if (q.status) {
      where.push('status = ?')
      args.push(q.status)
    }
    if (q.q) {
      where.push('(title LIKE ? OR original LIKE ? OR user_name LIKE ?)')
      args.push('%' + q.q + '%', '%' + q.q + '%', '%' + q.q + '%')
    }
    const rows = db
      .prepare(
        'SELECT * FROM media_requests' +
          (where.length ? ' WHERE ' + where.join(' AND ') : '') +
          " ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'done' THEN 1 ELSE 2 END, created_at DESC LIMIT 300",
      )
      .all(...(args as never[])) as unknown as ReqRow[]
    return {
      rows: rows.map((r) => ({ ...shape(r, 'admin'), events: eventsFor(r.id, 6) })),
      counts: {
        pending: (db.prepare("SELECT COUNT(*) AS c FROM media_requests WHERE status = 'pending'").get() as { c: number }).c,
        done: (db.prepare("SELECT COUNT(*) AS c FROM media_requests WHERE status = 'done'").get() as { c: number }).c,
        dropped: (db.prepare("SELECT COUNT(*) AS c FROM media_requests WHERE status = 'dropped'").get() as { c: number }).c,
      },
    }
  })

  app.post('/api/admin/requests/:id/status', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const parsed = z
      .object({ status: z.enum(STATUSES), message: z.string().max(300).optional(), version: z.number().int().nonnegative() })
      .safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法' })
    const row = db.prepare('SELECT * FROM media_requests WHERE id = ?').get(id) as unknown as ReqRow | undefined
    if (!row) return reply.code(404).send({ error: '求片不存在' })
    if (row.version !== parsed.data.version) {
      return reply.code(409).send({ error: '这条求片刚被别处改过，刷新后再试', request: shape(row, 'admin') })
    }
    db.prepare("UPDATE media_requests SET status = ?, admin_note = ?, updated_at = datetime('now'), version = version + 1 WHERE id = ?").run(
      parsed.data.status,
      parsed.data.message || row.admin_note,
      id,
    )
    db.prepare("INSERT INTO media_request_events (request_id, kind, status, message, actor) VALUES (?, 'status', ?, ?, 'admin')").run(
      id,
      parsed.data.status,
      parsed.data.message || null,
    )
    audit('admin', 'request.status', String(id), { from: row.status, to: parsed.data.status })
    const fresh = db.prepare('SELECT * FROM media_requests WHERE id = ?').get(id) as unknown as ReqRow
    return { ok: true, request: { ...shape(fresh, 'admin'), events: eventsFor(id, 6) } }
  })
}
