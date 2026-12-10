import { randomUUID } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'
import type { AvatarPresetId } from './avatar-presets.js'
import { db } from './db.js'
const AVATAR_SIZE = 256
export const AVATAR_PIXEL_BYTES = AVATAR_SIZE ** 2 * 4

function describeAvatar(preset: string | null, imageId: string | null) {
  if (preset) return { src: `/avatars/${preset}.svg`, preset }
  return imageId ? { src: `/api/avatars/${imageId}`, preset: null } : null
}

/** ownerId 是成员的面板 ID；0 是与 Emby 账号独立的面板管理员。 */
export function getAvatar(ownerId: number) {
  const row = db.prepare('SELECT preset, image_id FROM panel_avatars WHERE owner_id = ?').get(ownerId) as
    | { preset: string | null; image_id: string | null }
    | undefined
  return row ? describeAvatar(row.preset, row.image_id) : null
}

export function getAvatarImage(imageId: string): Buffer | null {
  const row = db.prepare('SELECT png FROM panel_avatars WHERE image_id = ?').get(imageId) as { png: Uint8Array } | undefined
  return row ? Buffer.from(row.png) : null
}

function storeAvatar(ownerId: number, preset: string | null, imageId: string | null, png: Buffer | null) {
  db.prepare(`
    INSERT INTO panel_avatars (owner_id, member_id, preset, image_id, png) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET preset = excluded.preset, image_id = excluded.image_id, png = excluded.png
  `).run(ownerId, ownerId || null, preset, imageId, png)
  return describeAvatar(preset, imageId)
}

export function setAvatarPreset(ownerId: number, preset: AvatarPresetId | null) {
  if (preset) return storeAvatar(ownerId, preset, null, null)
  db.prepare('DELETE FROM panel_avatars WHERE owner_id = ?').run(ownerId)
  return null
}

function pngChunk(name: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(name, 4, 'ascii')
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length)
  return chunk
}

/** 浏览器上传裁剪后的 RGBA 像素。服务器生成 PNG，不存原文件、文件名或元数据。 */
export function setAvatarImage(ownerId: number, pixels: Buffer) {
  if (pixels.length !== AVATAR_PIXEL_BYTES) throw new RangeError('Invalid avatar pixel length')
  const rowBytes = AVATAR_SIZE * 4
  const scanlines = Buffer.alloc((rowBytes + 1) * AVATAR_SIZE)
  for (let y = 0; y < AVATAR_SIZE; y++) {
    // PNG 每行的第一个字节为过滤器类型，0 表示无过滤。
    pixels.copy(scanlines, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(AVATAR_SIZE, 0)
  header.writeUInt32BE(AVATAR_SIZE, 4)
  header[8] = 8 // 每通道 8 位
  header[9] = 6 // RGBA
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
  return storeAvatar(ownerId, null, randomUUID(), png)
}
