import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { AVATAR_PRESETS, type AvatarPresetId } from '../avatar-presets.js'
import { AVATAR_PIXEL_BYTES, getAvatarImage, setAvatarImage, setAvatarPreset } from '../avatars.js'
import { requireMember } from '../session.js'

const allowedPresets = new Set<string>(AVATAR_PRESETS)
const presetBody = z.object({
  preset: z.string().refine((id): id is AvatarPresetId => allowedPresets.has(id)).nullable(),
}).strict()
const imageId = z.string().uuid()

export async function avatarRoutes(app: FastifyInstance) {
  // 只在此插件接收二进制，避免影响 Emby 的 Webhook 解析器。
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body))

  app.put('/api/me/avatar', {
    bodyLimit: AVATAR_PIXEL_BYTES,
    config: { rateLimit: { max: 12, timeWindow: '1 minute' } },
  }, async (req, reply) => {
    const m = await requireMember(req, reply)
    if (!m) return
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length !== AVATAR_PIXEL_BYTES) return reply.code(400).send({ error: '图片数据不完整，请重新选择图片' })
      return { avatar: setAvatarImage(m.panelUserId, req.body) }
    }
    const parsed = presetBody.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: '请选择有效的头像' })
    return { avatar: setAvatarPreset(m.panelUserId, parsed.data.preset) }
  })

  app.get('/api/avatars/:id', async (req, reply) => {
    if (!await requireMember(req, reply)) return
    const id = imageId.safeParse((req.params as { id: string }).id)
    const png = id.success ? getAvatarImage(id.data) : null
    if (!png) return reply.code(404).send({ error: '头像不存在' })
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .header('X-Content-Type-Options', 'nosniff')
      .type('image/png')
      .send(png)
  })
}
