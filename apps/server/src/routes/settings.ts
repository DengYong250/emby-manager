import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { config } from '../config.js'
import { audit, getSetting, setSetting } from '../db.js'
import { EmbyClient, EmbyError, resetEmbyCache } from '../emby.js'
import { requireAdmin } from '../session.js'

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
  app.get('/api/admin/settings', { preHandler: requireAdmin }, async () => {
    const key = effectiveApiKey()
    return {
      baseUrl: effectiveBaseUrl(),
      baseUrlSource: getSetting('emby_base_url') ? 'panel' : 'env',
      apiKeySet: Boolean(key),
      apiKeyMasked: maskKey(key),
      apiKeySource: getSetting('emby_api_key') ? 'panel' : 'env',
      panelUrl: config.publicUrl,
      tmdbConfigured: Boolean(config.tmdbToken || config.tmdbApiKey),
    }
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
