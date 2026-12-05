import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { audit, setSetting } from '../db.js'
import { EmbyClient, EmbyError, resetEmbyCache } from '../emby.js'
import { createSession, setSessionCookie } from '../session.js'
import { saveAdminCredentials, setupDone } from '../admin.js'
import { effectiveApiKey, effectiveBaseUrl } from './settings.js'

const httpUrl = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((v) => /^https?:\/\//i.test(v), '地址需要以 http:// 或 https:// 开头')

const setupBody = z.object({
  username: z.string().trim().min(2, '管理员账号至少 2 个字符').max(32, '管理员账号最多 32 个字符'),
  password: z.string().min(8, '密码至少 8 位').max(128, '密码最多 128 位'),
  baseUrl: httpUrl.optional(),
  apiKey: z.string().trim().max(300).optional(),
})

const probeBody = z.object({
  baseUrl: httpUrl.optional(),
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

export async function setupRoutes(app: FastifyInstance) {
  // 前端靠它决定是否跳初始化向导
  app.get('/api/setup/status', async () => {
    if (setupDone()) return { needsSetup: false }
    return {
      needsSetup: true,
      adminUser: '',
      emby: { baseUrl: effectiveBaseUrl(), apiKeySet: Boolean(effectiveApiKey()) },
    }
  })

  // 初始化前可以先试连，别把错 Key 存进去
  app.post(
    '/api/setup/test',
    { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } },
    async (req, reply) => {
      if (setupDone()) return reply.code(409).send({ error: '面板已经初始化过了，Emby 连接请到「设置」页改' })
      const parsed = probeBody.safeParse(req.body ?? {})
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数不合法' })
      const baseUrl = (parsed.data.baseUrl || effectiveBaseUrl()).replace(/\/+$/, '')
      const apiKey = (parsed.data.apiKey || '').trim() || effectiveApiKey()
      if (!apiKey) return reply.code(400).send({ error: '还没有 API Key，先在 Emby 后台生成一个' })
      try {
        const info = await new EmbyClient(baseUrl, apiKey).systemInfo()
        return { ok: true, baseUrl, name: info.ServerName, version: info.Version, os: info.OperatingSystem }
      } catch (e) {
        app.log.warn({ err: e instanceof EmbyError ? e.body : String(e) }, 'setup.test failed')
        return reply.code(502).send({ error: describeError(e) })
      }
    },
  )

  app.post(
    '/api/setup',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (req, reply) => {
      if (setupDone()) return reply.code(409).send({ error: '面板已经初始化过了，直接登录即可' })
      const parsed = setupBody.safeParse(req.body ?? {})
      if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || '参数不合法' })
      const { username, password } = parsed.data
      const baseUrl = (parsed.data.baseUrl || '').replace(/\/+$/, '')
      const apiKey = (parsed.data.apiKey || '').trim()

      saveAdminCredentials(username, password)
      if (baseUrl) setSetting('emby_base_url', baseUrl)
      if (apiKey) setSetting('emby_api_key', apiKey)
      resetEmbyCache()
      audit('admin', 'panel.setup', req.ip, { baseUrl: baseUrl || null, keySet: Boolean(apiKey) })

      const sid = createSession('admin', null, req)
      setSessionCookie(reply, sid)

      // 连不上也照存，把结果告诉前端；后面还能在设置页改
      let connected = false
      let detail = ''
      const key = effectiveApiKey()
      if (baseUrl && key) {
        try {
          const info = await new EmbyClient(baseUrl, key).systemInfo()
          connected = true
          detail = info.ServerName + ' · ' + info.Version
        } catch (e) {
          detail = describeError(e)
        }
      } else {
        detail = '还没填 Emby 连接信息，登录后到「设置」页补上'
      }
      return { ok: true, connected, detail }
    },
  )
}
