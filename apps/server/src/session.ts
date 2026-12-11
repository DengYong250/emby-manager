import { randomBytes } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { db } from './db.js'
import { config } from './config.js'

export const COOKIE = config.localPreview ? 'ep_preview_session' : 'ep_session'

export interface SessionRow {
  id: string
  user_id: number | null
  role: 'admin' | 'member'
  expires_at: string
}

// 只读预览仍使用原账号认证，仅登录会话存内存，不向项目数据库写入。
const previewSessions = config.localPreview ? new Map<string, SessionRow>() : null

export function createSession(role: 'admin' | 'member', userId: number | null, req: FastifyRequest): string {
  const id = randomBytes(32).toString('hex')
  const now = Date.now()
  const expires = new Date(now + config.sessionDays * 86400_000).toISOString()
  if (previewSessions) {
    for (const [key, session] of previewSessions) {
      if (Date.parse(session.expires_at) <= now) previewSessions.delete(key)
    }
    previewSessions.set(id, { id, user_id: userId, role, expires_at: expires })
    return id
  }
  db.prepare('INSERT INTO sessions (id, user_id, role, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, userId, role, expires, req.ip, String(req.headers['user-agent'] || '').slice(0, 200),
  )
  return id
}

export function setSessionCookie(reply: FastifyReply, id: string) {
  reply.setCookie(COOKIE, id, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: !config.localPreview && config.cookieSecure,
    maxAge: config.sessionDays * 86400,
  })
}

export function readSession(req: FastifyRequest): SessionRow | null {
  const id = req.cookies?.[COOKIE]
  if (!id) return null
  const row = previewSessions
    ? previewSessions.get(id)
    : db.prepare('SELECT id, user_id, role, expires_at FROM sessions WHERE id = ?').get(id) as SessionRow | undefined
  if (!row) return null
  if (new Date(row.expires_at).getTime() < Date.now()) {
    deleteSession(id)
    return null
  }
  return row
}

function deleteSession(id: string) {
  if (previewSessions) previewSessions.delete(id)
  else db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
}

export function destroySession(req: FastifyRequest, reply: FastifyReply) {
  const id = req.cookies?.[COOKIE]
  if (id) deleteSession(id)
  reply.clearCookie(COOKIE, { path: '/' })
}

export interface MemberSession {
  session: SessionRow
  panelUserId: number
  embyUserId: string | null
  name: string
}

/** 读取成员会话；管理员访问成员接口也放行（方便自查） */
export async function requireMember(req: FastifyRequest, reply: FastifyReply): Promise<MemberSession | null> {
  const s = readSession(req)
  if (!s) {
    await reply.code(401).send({ error: '请先登录' })
    return null
  }
  if (s.role === 'admin') {
    return { session: s, panelUserId: 0, embyUserId: null, name: '管理员' }
  }
  if (!s.user_id) {
    await reply.code(401).send({ error: '会话已失效，请重新登录' })
    return null
  }
  const row = db.prepare('SELECT id, name, emby_user_id, expires_at, disabled FROM panel_users WHERE id = ?').get(s.user_id) as
    | { id: number; name: string; emby_user_id: string | null; expires_at: string | null; disabled: number }
    | undefined
  if (!row) {
    await reply.code(401).send({ error: '账号不存在' })
    return null
  }
  if (row.disabled || (row.expires_at && new Date(row.expires_at).getTime() < Date.now())) {
    await reply.code(403).send({ error: '账号已停用或已过期，请联系管理员' })
    return null
  }
  return { session: s, panelUserId: row.id, embyUserId: row.emby_user_id, name: row.name }
}

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  const s = readSession(req)
  if (!s || s.role !== 'admin') {
    await reply.code(401).send({ error: '需要管理员登录' })
  }
}