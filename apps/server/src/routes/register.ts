import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db, audit, writeTransaction } from '../db.js'
import { emby, buildPolicy, getTemplatePolicy, EmbyError } from '../emby.js'
import { inviteState, type InviteRow } from './invites.js'

const body = z.object({
  code: z.string().min(4).max(32),
  username: z.string().min(2).max(20).regex(/^[A-Za-z0-9_\u4e00-\u9fa5-]+$/, '用户名只能包含字母、数字、下划线、短横线或中文'),
  password: z.string().min(6).max(64),
})

export async function registerRoutes(app: FastifyInstance) {
  app.post(
    '/api/register',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const parsed = body.safeParse(req.body ?? {})
      if (!parsed.success) {
        return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数不合法' })
      }
      const { code, username, password } = parsed.data
      const invite = db.prepare('SELECT * FROM invites WHERE code = ?').get(code.toUpperCase()) as unknown as InviteRow | undefined
      if (!invite) return reply.code(404).send({ error: '邀请码不存在' })
      const state = inviteState(invite)
      if (state !== 'available') {
        const msg = state === 'expired' ? '邀请码已过期' : state === 'revoked' ? '邀请码已作废' : '邀请码已被用完'
        return reply.code(410).send({ error: msg })
      }

      let users
      try {
        users = await emby.users()
      } catch (e) {
        return reply.code(502).send({ error: '无法连接 Emby 服务器' })
      }
      if (users.some((u) => u.Name.toLowerCase() === username.toLowerCase())) {
        return reply.code(409).send({ error: '该用户名已被占用' })
      }

      let created
      try {
        created = await emby.createUser(username)
      } catch (e) {
        const msg = e instanceof EmbyError && e.status === 400 ? '用户名不合法或被占用' : '创建账号失败'
        return reply.code(502).send({ error: msg })
      }

      try {
        await emby.setPassword(created.Id, password)
        const base = await emby.getPolicy(created.Id)
        const tpl = await getTemplatePolicy()
        await emby.setPolicy(created.Id, buildPolicy(base, tpl))
        writeTransaction(() => {
          db.prepare('UPDATE invites SET used_count = used_count + 1 WHERE id = ?').run(invite.id)
          // 用户列表可能已经同步了这条 Emby 账号；保留已有面板行，仅补上邀请码和备注。
          db.prepare(`
            INSERT INTO panel_users (emby_user_id, name, role, invite_code, invite_note) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(emby_user_id) DO UPDATE SET invite_code = excluded.invite_code, invite_note = excluded.invite_note
          `).run(created.Id, created.Name, 'member', invite.code, invite.note?.trim() || null)
          audit(username, 'register.success', created.Id, { invite: invite.code, ip: req.ip })
        })
      } catch (e) {
        await emby.deleteUser(created.Id).catch(() => {})
        const detail = e instanceof EmbyError ? e.body.slice(0, 200) : String(e)
        app.log.error({ err: detail }, 'register.failed')
        return reply.code(502).send({ error: '账号配置失败，已回滚，请重试' })
      }

      return { ok: true, name: created.Name, serverUrl: 'https://emby.dy250dy.top' }
    },
  )
}