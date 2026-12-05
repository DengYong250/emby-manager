import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { config } from '../config.js'
import { audit, db, getSetting, setSetting } from '../db.js'
import { EmbyClient, EmbyError, resetEmbyCache } from '../emby.js'
import { requireAdmin } from '../session.js'
import { adminUsername, saveAdminCredentials, verifyAdmin } from '../admin.js'
import {
  TMDB_API_KEY_SETTING,
  TMDB_READ_TOKEN_SETTING,
  effectiveTmdbApiKey,
  effectiveTmdbReadToken,
  tmdbConfigured,
  tmdbSource,
} from '../tmdbAuth.js'

/** 面板设置优先，其次 .env */
export function effectiveBaseUrl() {
  return (getSetting('emby_base_url') || config.embyBaseUrl).replace(/\/+$/, '')
}

export function effectiveApiKey() {
  return getSetting('emby_api_key') || config.embyApiKey
}

function maskKey(key: string) {
  if (!key) return ''
  if (key.length <= 10) return '••••••••'
  return key.slice(0, 4) + '••••' + key.slice(-4)
}

function tmdbState() {
  const key = effectiveTmdbApiKey()
  const token = effectiveTmdbReadToken()
  return {
    configured: Boolean(key || token),
    source: tmdbSource(),
    apiKeySet: Boolean(key),
    apiKeyMasked: maskKey(key),
    readTokenSet: Boolean(token),
    readTokenMasked: maskKey(token),
  }
}

const baseSchema = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((v) => /^https?:\/\//i.test(v), '地址需要以 http:// 或 https:// 开头')

const saveBody = z.object({
  baseUrl: baseSchema,
  apiKey: z.string().trim().max(300).optional(),
})

const testBody = z.object({
  baseUrl: baseSchema.optional(),
  apiKey: z.string().trim().max(300).optional(),
})

const tmdbBody = z.object({
  apiKey: z.string().trim().max(200).optional(),
  readToken: z.string().trim().max(1000).optional(),
  clear: z.boolean().optional(),
})

const accountBody = z.object({
  currentPassword: z.string().min(1, '请输入当前密码'),
  username: z.string().trim().min(2, '账号至少 2 个字符').max(32, '账号最多 32 个字符').optional(),
  newPassword: z.string().min(8, '新密码至少 8 位').max(128, '新密码最多 128 位').optional(),
})

function describeError(e: unknown) {
  if (e instanceof EmbyError) {
    if (e.status === 401 || e.status === 403) return 'Emby 拒绝了这次请求，API Key 可能不对'
    if (e.status === 404) return '这个地址上没有 Emby 接口（404）'
    return 'Emby 返回 ' + e.status + '：' + e.body.slice(0, 120)
  }
  const msg = e instanceof Error ? e.message : '未知错误'
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|timeout|aborted/i.test(msg)) return '连不上这个地址，请检查域名、端口和反向代理'
  return msg
}

export async function settingsRoutes(app: FastifyInstance) {
  // 改管理员账号 / 密码（需要在面板里初始化过，或者老部署的 .env 密码）
  app.post(
    '/api/admin/account',
    { preHandler: requireAdmin, config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const parsed = accountBody.safeParse(req.body ?? {})
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数不合法' })
      const { currentPassword, username, newPassword } = parsed.data
      if (!verifyAdmin(adminUsername(), currentPassword)) {
        return reply.code(403).send({ error: '当前密码不对' })
      }
      if (!username && !newPassword) return reply.code(400).send({ error: '没有要修改的内容' })
      // 只改账号名时，把当前密码重新哈希存一遍，密码保持不变
      saveAdminCredentials((username || adminUsername()).trim(), newPassword || currentPassword)
      audit('admin', 'admin.account.update', req.ip, { username: (username || adminUsername()).trim(), passwordChanged: Boolean(newPassword) })
      return { ok: true, adminUser: adminUsername() }
    },
  )

  app.get('/api/admin/settings', { preHandler: requireAdmin }, async () => {
    const key = effectiveApiKey()
    return {
      baseUrl: effectiveBaseUrl(),
      baseUrlSource: getSetting('emby_base_url') ? 'panel' : 'env',
      apiKeySet: Boolean(key),
      apiKeyMasked: maskKey(key),
      apiKeySource: getSetting('emby_api_key') ? 'panel' : 'env',
      panelUrl: config.publicUrl,
      adminUser: adminUsername(),
      tmdbConfigured: tmdbConfigured(),
      tmdb: tmdbState(),
    }
  })

  // TMDB 凭据：求片搜索用，v3 API Key 或 v4 Read Token 二选一
  app.post('/api/admin/settings/tmdb', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = tmdbBody.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数不合法' })
    const { apiKey, readToken, clear } = parsed.data

    if (clear) {
      db.prepare('DELETE FROM settings WHERE key IN (?, ?)').run(TMDB_API_KEY_SETTING, TMDB_READ_TOKEN_SETTING)
      audit('admin', 'settings.update', 'tmdb', { cleared: true })
    } else {
      if (!apiKey && !readToken) return reply.code(400).send({ error: '填一个 API Key 或 Read Token' })
      if (apiKey) setSetting(TMDB_API_KEY_SETTING, apiKey)
      if (readToken) setSetting(TMDB_READ_TOKEN_SETTING, readToken)
      audit('admin', 'settings.update', 'tmdb', { apiKeyChanged: Boolean(apiKey), readTokenChanged: Boolean(readToken) })
    }

    return { ok: true, ...tmdbState() }
  })

  // 先试连，再决定保不保存
  app.post('/api/admin/settings/test', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = testBody.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数不合法' })
    const baseUrl = (parsed.data.baseUrl || effectiveBaseUrl()).replace(/\/+$/, '')
    const apiKey = (parsed.data.apiKey || '').trim() || effectiveApiKey()
    if (!apiKey) return reply.code(400).send({ error: '还没有 API Key，先在 Emby 后台生成一个' })
    try {
      const info = await new EmbyClient(baseUrl, apiKey).systemInfo()
      return { ok: true, baseUrl, name: info.ServerName, version: info.Version, os: info.OperatingSystem }
    } catch (e) {
      app.log.warn({ err: e instanceof EmbyError ? e.body : String(e) }, 'settings.test failed')
      return reply.code(502).send({ error: describeError(e) })
    }
  })

  app.post('/api/admin/settings', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = saveBody.safeParse(req.body ?? {})
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数不合法' })
    const baseUrl = parsed.data.baseUrl.replace(/\/+$/, '')
    const newKey = (parsed.data.apiKey || '').trim()

    setSetting('emby_base_url', baseUrl)
    if (newKey) setSetting('emby_api_key', newKey)
    resetEmbyCache()
    audit('admin', 'settings.update', 'emby', { baseUrl, keyChanged: Boolean(newKey) })

    // 保存后再试一次，连不上也照存，只把结果告诉前端
    let connected = true
    let detail = ''
    try {
      const info = await new EmbyClient(baseUrl, effectiveApiKey()).systemInfo()
      detail = info.ServerName + ' · ' + info.Version
    } catch (e) {
      connected = false
      detail = describeError(e)
    }

    return {
      ok: true,
      baseUrl,
      connected,
      detail,
      keyChanged: Boolean(newKey),
      apiKeyMasked: maskKey(effectiveApiKey()),
      baseUrlSource: 'panel',
      apiKeySource: 'panel',
    }
  })
}
