import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { createSession, destroySession, readSession, setSessionCookie, requireAdmin } from '../session.js'
import { db, audit } from '../db.js'
import { config } from '../config.js'
import { emby } from '../emby.js'
import { adminUsername, setupDone, verifyAdmin } from '../admin.js'
import { getAvatar } from '../avatars.js'

export async function authRoutes(app: FastifyInstance) {
  app.post('/api/admin/logout', async (req, reply) => {
    destroySession(req, reply)
    return { ok: true }
  })

  app.get('/api/admin/me', { preHandler: requireAdmin }, async () => {
    let embyOk = false
    try {
      await emby.systemInfo()
      embyOk = true
    } catch {}
    return { role: 'admin', username: adminUsername(), emby: embyOk, avatar: getAvatar(0) }
  })

  // 统一登录：管理员密码 → 控制台；Emby 管理员账号 → 控制台；普通 Emby 账号 → 成员页
  app.post(
    '/api/login',
    { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const parsed = z
        .object({ username: z.string().max(64).optional().default(''), password: z.string().min(1) })
        .safeParse(req.body ?? {})
      if (!parsed.success) return reply.code(400).send({ error: '请输入密码' })
      const username = parsed.data.username.trim()
      const password = parsed.data.password

      if (!setupDone()) {
        return reply.code(409).send({ error: '面板还没有初始化，请打开首页完成初始化（管理员账号 + Emby 连接）' })
      }

      // 面板管理员与 Emby 账号完全独立；优先用面板里初始化的账号，老部署仍认 .env 的 ADMIN_PASSWORD
      if (verifyAdmin(username, password)) {
        const sid = createSession('admin', null, req)
        setSessionCookie(reply, sid)
        audit('admin', 'admin.login', req.ip, null)
        return { ok: true, role: 'admin', name: '管理员' }
      }

      // 账号名就是面板管理员，但密码不对：直接拒绝，别再去问 Emby
      if (username && username.toLowerCase() === adminUsername().toLowerCase()) {
        return reply.code(401).send({ error: '密码不对' })
      }

      if (!username) return reply.code(400).send({ error: '请输入用户名和密码' })

      let embyUser
      try {
        const res = await emby.authenticate(username, password)
        embyUser = res.User
      } catch (e) {
        const err = e as { status?: number }
        if (err.status === 401 || err.status === 403) return reply.code(401).send({ error: '用户名或密码错误' })
        return reply.code(502).send({ error: 'Emby 暂时无法连接，请稍后再试' })
      }

      const row = db
        .prepare('SELECT id, name, disabled, expires_at FROM panel_users WHERE emby_user_id = ?')
        .get(embyUser.Id) as unknown as { id: number; name: string; disabled: number; expires_at: string | null } | undefined
      if (!row) return reply.code(403).send({ error: '该账号还没有面板权限，请联系管理员' })
      if (row.disabled) return reply.code(403).send({ error: '账号已停用，请联系管理员' })
      if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
        return reply.code(403).send({ error: '账号已到期，请联系管理员续期' })
      }
      if (!config.localPreview) {
        db.prepare('UPDATE panel_users SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), row.id)
      }
      const sid = createSession('member', row.id, req)
      setSessionCookie(reply, sid)
      audit(row.name, 'member.login', req.ip, null)
      return { ok: true, role: 'member', name: row.name }
    },
  )

  app.post('/api/logout', async (req, reply) => {
    destroySession(req, reply)
    return { ok: true }
  })

  app.get('/api/me', async (req) => {
    const s = readSession(req)
    if (!s) return { loggedIn: false }
    if (s.role === 'admin') return { loggedIn: true, role: 'admin', name: '管理员', avatar: getAvatar(0) }
    const u = s.user_id ? (db.prepare('SELECT name FROM panel_users WHERE id = ?').get(s.user_id) as { name: string } | undefined) : undefined
    return { loggedIn: true, role: 'member', name: u?.name ?? '', avatar: u && s.user_id ? getAvatar(s.user_id) : null }
  })
}
