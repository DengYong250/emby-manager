import type { FastifyInstance, FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { db, audit } from '../db.js'
import { emby } from '../emby.js'
import { config } from '../config.js'
import { requireAdmin } from '../session.js'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function newCode(len = 8): string {
  const bytes = randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] % ALPHABET.length]
  return out
}

export interface InviteRow {
  id: number
  code: string
  max_uses: number
  used_count: number
  expires_at: string | null
  note: string | null
  revoked_at: string | null
  created_at: string
}

export function inviteState(row: InviteRow): 'available' | 'used_up' | 'expired' | 'revoked' {
  if (row.revoked_at) return 'revoked'
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return 'expired'
  if (row.used_count >= row.max_uses) return 'used_up'
  return 'available'
}

// The invite link follows the address the admin used to open the panel (host +
// proxy protocol header), so LAN IPs and reverse-proxy domains work without
// editing PANEL_PUBLIC_URL.
function requestOrigin(req: FastifyRequest): string {
  const first = (value: string | string[] | undefined) => String(value ?? '').split(',')[0].trim()
  const host = first(req.headers['x-forwarded-host']) || first(req.headers.host)
  if (!host) return config.publicUrl
  const proto = first(req.headers['x-forwarded-proto']) || req.protocol || 'http'
  return proto + '://' + host
}

const createBody = z.object({
  note: z.string().trim().max(120).optional(),
  maxUses: z.number().int().min(1).max(50).default(1),
  expiresInDays: z.number().int().min(1).max(365).default(7),
})

export async function inviteRoutes(app: FastifyInstance) {
  app.get('/api/admin/invites', { preHandler: requireAdmin }, async (req) => {
    const origin = requestOrigin(req)
    const rows = db.prepare('SELECT * FROM invites ORDER BY id DESC LIMIT 200').all() as unknown as InviteRow[]
    return rows.map((r) => ({
      ...r,
      state: inviteState(r),
      url: origin + '/join/' + r.code,
    }))
  })

  app.post('/api/admin/invites', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = createBody.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法', detail: parsed.error.issues })
    const { note, maxUses, expiresInDays } = parsed.data
    let code = newCode()
    for (let i = 0; i < 5; i++) {
      const hit = db.prepare('SELECT 1 FROM invites WHERE code = ?').get(code)
      if (!hit) break
      code = newCode()
    }
    const expiresAt = new Date(Date.now() + expiresInDays * 86400_000).toISOString()
    db.prepare('INSERT INTO invites (code, max_uses, expires_at, note) VALUES (?, ?, ?, ?)').run(code, maxUses, expiresAt, note || null)
    audit('admin', 'invite.create', code, { maxUses, expiresInDays })
    const row = db.prepare('SELECT * FROM invites WHERE code = ?').get(code) as unknown as InviteRow
    return { ...row, state: inviteState(row), url: requestOrigin(req) + '/join/' + row.code }
  })

  app.post('/api/admin/invites/:id/revoke', { preHandler: requireAdmin }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const row = db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as unknown as InviteRow | undefined
    if (!row) return reply.code(404).send({ error: '邀请码不存在' })
    db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), id)
    audit('admin', 'invite.revoke', row.code, null)
    return { ok: true }
  })

  app.delete('/api/admin/invites/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = z.coerce.number().int().positive().safeParse((req.params as { id: string }).id)
    if (!parsed.success) return reply.code(400).send({ error: '邀请码不合法' })
    const id = parsed.data
    const row = db.prepare('SELECT * FROM invites WHERE id = ?').get(id) as unknown as InviteRow | undefined
    if (!row) return reply.code(404).send({ error: '邀请码不存在' })
    db.prepare('DELETE FROM invites WHERE id = ?').run(id)
    const actor = (req as { session?: { name?: string } }).session?.name || 'admin'
    audit(actor, 'invite.delete', String(id), JSON.stringify({ code: row.code }))
    return { ok: true }
  })

  app.get('/api/invites/:code', async (req, reply) => {
    const code = String((req.params as { code: string }).code || '').toUpperCase()
    const row = db.prepare('SELECT * FROM invites WHERE code = ?').get(code) as unknown as InviteRow | undefined
    if (!row) return reply.code(404).send({ valid: false, reason: '邀请码不存在' })
    const state = inviteState(row)
    if (state !== 'available') {
      const reason = state === 'expired' ? '邀请码已过期' : state === 'revoked' ? '邀请码已作废' : '邀请码已被用完'
      return reply.code(410).send({ valid: false, reason })
    }
    return { valid: true, remaining: row.max_uses - row.used_count, expiresAt: row.expires_at }
  })

  app.get('/api/admin/overview', { preHandler: requireAdmin }, async () => {
    const embyInfo = await emby.systemInfo().catch(() => null)
    const sessions = await emby.sessions().catch(() => [])
    const totalUsers = db.prepare('SELECT COUNT(*) AS c FROM panel_users').get() as { c: number }
    const totalInvites = db.prepare('SELECT COUNT(*) AS c FROM invites').get() as { c: number }
    return {
      online: Boolean(embyInfo),
      server: embyInfo ? { name: embyInfo.ServerName, version: embyInfo.Version, os: embyInfo.OperatingSystem } : null,
      activeSessions: sessions.filter((s) => s.NowPlayingItem).length,
      totalSessions: sessions.length,
      totalUsers: totalUsers.c,
      totalInvites: totalInvites.c,
    }
  })
}