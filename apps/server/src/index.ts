import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import fastifyStatic from '@fastify/static'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { config, PKG_ROOT } from './config.js'
import { inviteRoutes } from './routes/invites.js'
import { registerRoutes } from './routes/register.js'
import { authRoutes } from './routes/auth.js'
import { avatarRoutes } from './routes/avatars.js'
import { userRoutes, sweepExpired } from './routes/users.js'
import { playRoutes, pollSessions } from './routes/plays.js'
import { requestRoutes } from './routes/requests.js'
import { libraryRoutes } from './routes/library.js'
import { settingsRoutes } from './routes/settings.js'
import { setupRoutes } from './routes/setup.js'
import { setupDone } from './admin.js'
import { emby } from './emby.js'

if (!setupDone()) {
  if (config.localPreview) throw new Error('本地预览需要原项目已初始化的面板数据，请检查 DATA_DIR')
  console.warn('[setup] 面板还没有初始化：浏览器打开面板，按向导设置管理员账号、Emby 地址和 API Key')
}
if (config.localPreview && !emby.apiKey.trim()) {
  throw new Error('原项目没有已保存的 Emby API Key，请检查配置后再启动预览')
}

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  trustProxy: !config.localPreview,
})

if (config.localPreview) {
  const authPaths = new Set(['/api/login', '/api/logout', '/api/admin/logout'])
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD') return
    if (req.method === 'POST' && authPaths.has(req.url.split('?')[0] ?? '')) return
    return reply.code(405).send({ error: '本地预览为只读，不能修改真实数据' })
  })
}

await app.register(cookie)
await app.register(rateLimit, {
  max: Number(process.env.RATE_LIMIT_MAX || 1200),
  timeWindow: process.env.RATE_LIMIT_WINDOW || '1 minute',
  errorResponseBuilder: (_req, context) => {
    const wait = Math.max(1, Math.ceil(context.ttl / 1000))
    const message = '操作太频繁，请 ' + wait + ' 秒后再试'
    return { statusCode: 429, error: message, message }
  },
})

app.get('/api/health', async () => {
  let ok = false
  let version: string | null = null
  let name: string | null = null
  try {
    const info = await emby.systemInfo()
    ok = true
    version = info.Version
    name = info.ServerName
  } catch {}
  return { ok: true, emby: ok, version, name, time: new Date().toISOString() }
})

// Emby 的 Webhook 插件以 multipart/form-data 提交，这里把 body 里的 JSON 片段取出来
app.addContentTypeParser(
  ['multipart/form-data', 'application/x-www-form-urlencoded'],
  { parseAs: 'buffer' },
  (_req, body, done) => {
    const text = body.toString('utf8')
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) return done(null, {})
    try {
      done(null, JSON.parse(text.slice(start, end + 1)))
    } catch {
      done(null, {})
    }
  },
)

await authRoutes(app)
await app.register(avatarRoutes)
await inviteRoutes(app)
await registerRoutes(app)
await userRoutes(app)
await playRoutes(app)
await requestRoutes(app)
await libraryRoutes(app)
await settingsRoutes(app)
await setupRoutes(app)

const webDist = path.resolve(PKG_ROOT, '../web/dist')
if (existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist, index: false })
  // @fastify/static 在 index:false 时会把 / 当成目录请求返回 403，这里显式给出首页
  app.get('/', (_req, reply) => reply.type('text/html; charset=utf-8').sendFile('index.html'))
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api')) return reply.code(404).send({ error: 'Not Found' })
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply.code(404).send({ error: 'Not Found' })
    return reply.sendFile('index.html')
  })
} else {
  app.log.warn('未找到前端构建产物 ' + webDist + '，开发模式请使用 vite (5173)')
}

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  app.log.error({ err }, 'request failed')
  if (reply.sent) return
  const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500
  reply.code(status).send({ error: status === 500 ? '服务器内部错误' : err.message })
})

process.on('SIGINT', async () => { await app.close(); process.exit(0) })
process.on('SIGTERM', async () => { await app.close(); process.exit(0) })

await app.listen({ port: config.port, host: config.host })

if (!config.localPreview) {
  // 每 5 分钟扫一次到期成员，把过期账号在 Emby 里停用
  const sweep = () => sweepExpired()
    .then((n) => { if (n > 0) app.log.info('已停用 ' + n + ' 个到期账号') })
    .catch((e) => app.log.error({ err: e }, 'sweepExpired failed'))
  sweep()
  setInterval(sweep, 5 * 60_000).unref()

  // 兜底轮询：Webhook 漏事件时也能补上观影记录
  const poll = () => pollSessions().catch((e) => app.log.error({ err: e }, 'pollSessions failed'))
  setTimeout(poll, 5000)
  setInterval(poll, 60_000).unref()
}
app.log.info((config.localPreview ? '真实数据只读预览' : 'Emby 面板') + '已启动: http://127.0.0.1:' + config.port)