import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db, audit } from '../db.js'
import { config } from '../config.js'
import { emby, EmbyError, type EmbyUser } from '../emby.js'
import { requireAdmin } from '../session.js'
import { getAvatar } from '../avatars.js'

interface PanelRow {
  id: number
  emby_user_id: string | null
  name: string
  role: string
  invite_code: string | null
  invite_note: string | null
  expires_at: string | null
  disabled: number
  created_at: string
  last_seen_at: string | null
}

function panelByEmbyId(id: string): PanelRow | undefined {
  return db.prepare('SELECT * FROM panel_users WHERE emby_user_id = ?').get(id) as PanelRow | undefined
}

/** 给每个非管理员 Emby 用户补一条面板记录，返回合并后的成员列表 */
export async function listUsers() {
  const lastKnownId = config.localPreview ? null
    : (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM panel_users').get() as { id: number }).id
  const [embyUsers, sessions] = await Promise.all([
    emby.users(),
    emby.sessions().catch(() => []),
  ])

  if (lastKnownId !== null) {
    for (const u of embyUsers) {
      if (u.Policy?.IsAdministrator) continue
      const row = panelByEmbyId(u.Id)
      if (!row) {
        db.prepare('INSERT INTO panel_users (emby_user_id, name, role) VALUES (?, ?, ?)').run(u.Id, u.Name, 'member')
      } else if (row.name !== u.Name) {
        db.prepare('UPDATE panel_users SET name = ? WHERE id = ?').run(u.Name, row.id)
      }
    }

    // 只清理查询前已有的行，避免旧的 Emby 快照误删查询期间注册的用户。
    const ids = embyUsers.map((u) => u.Id)
    if (ids.length > 0) {
      const marks = ids.map(() => '?').join(',')
      db.prepare('DELETE FROM panel_users WHERE id <= ? AND emby_user_id IS NOT NULL AND emby_user_id NOT IN (' + marks + ')').run(lastKnownId, ...ids)
    }
  }

  const playing = new Map<string, string>()
  for (const s of sessions) {
    if (s.UserId && s.NowPlayingItem) playing.set(s.UserId, s.NowPlayingItem.Name)
  }

  return embyUsers
    .map((u: EmbyUser) => {
      const row = panelByEmbyId(u.Id)
      const nowPlaying = playing.get(u.Id) || null
      return {
        id: u.Id,
        name: u.Name,
        avatar: row ? getAvatar(row.id) : null,
        role: u.Policy?.IsAdministrator ? 'admin' : 'member',
        isAdmin: Boolean(u.Policy?.IsAdministrator),
        disabled: Boolean(u.Policy?.IsDisabled),
        hasPassword: Boolean(u.HasPassword),
        expiresAt: row?.expires_at ?? null,
        expired: Boolean(row?.expires_at && new Date(row.expires_at).getTime() < Date.now()),
        createdAt: row?.created_at ?? u.DateCreated ?? null,
        lastSeenAt: row?.last_seen_at ?? u.LastActivityDate ?? null,
        lastLogin: u.LastLoginDate ?? null,
        inviteCode: row?.invite_code ?? null,
        inviteNote: row?.invite_note?.trim() || null,
        online: nowPlaying !== null,
        nowPlaying,
      }
    })
    .sort((a, b) => Number(b.isAdmin) - Number(a.isAdmin) || Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
}

const disabledBody = z.object({ disabled: z.boolean() })
const passwordBody = z.object({ password: z.string().min(6).max(64) })
const expiresBody = z.object({ days: z.number().int().min(1).max(3650).nullable() })

export async function userRoutes(app: FastifyInstance) {
  app.get('/api/admin/users', { preHandler: requireAdmin }, async (_req, reply) => {
    try {
      return await listUsers()
    } catch (e) {
      return reply.code(502).send({ error: '无法读取 Emby 用户列表' })
    }
  })

  app.post('/api/admin/users/:id/disabled', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const parsed = disabledBody.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法' })
    const target = await findUser(id)
    if (!target) return reply.code(404).send({ error: '用户不存在' })
    if (target.Policy?.IsAdministrator) return reply.code(400).send({ error: '不能停用管理员账号' })
    try {
      const policy = await emby.getPolicy(id)
      await emby.setPolicy(id, { ...policy, IsDisabled: parsed.data.disabled })
      db.prepare('UPDATE panel_users SET disabled = ? WHERE emby_user_id = ?').run(parsed.data.disabled ? 1 : 0, id)
      for (const s of await emby.sessions().catch(() => [])) {
        if (s.UserId === id) await revokeEmbySession(s.Id).catch(() => {})
      }
      audit('admin', parsed.data.disabled ? 'user.disable' : 'user.enable', target.Name, null)
      return { ok: true }
    } catch (e) {
      app.log.error({ err: e instanceof EmbyError ? e.body : String(e) }, 'user.disabled failed')
      return reply.code(502).send({ error: '操作失败，Emby 未响应' })
    }
  })

  app.post('/api/admin/users/:id/password', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const parsed = passwordBody.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: '密码至少 6 位' })
    const target = await findUser(id)
    if (!target) return reply.code(404).send({ error: '用户不存在' })
    try {
      await emby.setPassword(id, parsed.data.password)
      db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM panel_users WHERE emby_user_id = ?)').run(id)
      audit('admin', 'user.password', target.Name, null)
      return { ok: true }
    } catch (e) {
      app.log.error({ err: e instanceof EmbyError ? e.body : String(e) }, 'user.password failed')
      return reply.code(502).send({ error: '修改密码失败' })
    }
  })

  app.post('/api/admin/users/:id/expires', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const parsed = expiresBody.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法' })
    const target = await findUser(id)
    if (!target) return reply.code(404).send({ error: '用户不存在' })
    if (target.Policy?.IsAdministrator) return reply.code(400).send({ error: '管理员账号不需要到期时间' })
    const row = panelByEmbyId(id) ?? ensureRow(id, target.Name)
    const expiresAt = parsed.data.days === null ? null : new Date(Date.now() + parsed.data.days * 86400_000).toISOString()
    db.prepare('UPDATE panel_users SET expires_at = ? WHERE id = ?').run(expiresAt, row.id)
    audit('admin', 'user.expires', target.Name, { days: parsed.data.days, expiresAt })
    return { ok: true, expiresAt }
  })

  app.delete('/api/admin/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const id = (req.params as { id: string }).id
    const target = await findUser(id)
    if (!target) return reply.code(404).send({ error: '用户不存在' })
    if (target.Policy?.IsAdministrator) return reply.code(400).send({ error: '不能删除管理员账号' })
    try {
      await emby.deleteUser(id)
      db.prepare('DELETE FROM panel_users WHERE emby_user_id = ?').run(id)
      audit('admin', 'user.delete', target.Name, null)
      return { ok: true }
    } catch (e) {
      app.log.error({ err: e instanceof EmbyError ? e.body : String(e) }, 'user.delete failed')
      return reply.code(502).send({ error: '删除失败，Emby 未响应' })
    }
  })
}

async function findUser(id: string) {
  const users = await emby.users()
  return users.find((u) => u.Id === id) || null
}

function ensureRow(embyId: string, name: string): PanelRow {
  db.prepare('INSERT INTO panel_users (emby_user_id, name, role) VALUES (?, ?, ?)').run(embyId, name, 'member')
  return db.prepare('SELECT * FROM panel_users WHERE emby_user_id = ?').get(embyId) as unknown as PanelRow
}

/** Emby 删除会话：踢掉正在用的客户端 */
async function revokeEmbySession(sessionId: string) {
  return emby.post('/emby/Sessions/' + sessionId + '/Logout')
}

/** 到期自动停用：到期未停用的成员一律关掉访问权限 */
export async function sweepExpired(): Promise<number> {
  const rows = db.prepare(
    "SELECT * FROM panel_users WHERE expires_at IS NOT NULL AND expires_at < ? AND disabled = 0",
  ).all(new Date().toISOString()) as unknown as PanelRow[]

  let done = 0
  for (const row of rows) {
    if (!row.emby_user_id) continue
    try {
      const policy = await emby.getPolicy(row.emby_user_id)
      if (policy.IsAdministrator) continue
      await emby.setPolicy(row.emby_user_id, { ...policy, IsDisabled: true })
      db.prepare('UPDATE panel_users SET disabled = 1 WHERE id = ?').run(row.id)
      audit('system', 'user.expired', row.name, { expiresAt: row.expires_at })
      done++
    } catch (e) {
      audit('system', 'user.expired.failed', row.name, { error: String(e).slice(0, 200) })
    }
  }
  return done
}
