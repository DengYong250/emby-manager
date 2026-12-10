// Run from the repository root: node --import tsx --test scripts/avatars.test.mjs
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inflateSync } from 'node:zlib'

const require = createRequire(new URL('../apps/server/package.json', import.meta.url))
const Fastify = require('fastify')
const cookie = require('@fastify/cookie')
const rateLimit = require('@fastify/rate-limit')
const nativeFetch = globalThis.fetch
const embyOrigin = 'http://avatar-test.invalid'
const bytes = 256 * 256 * 4
let dataDir, db, app, presets, calls, ip = 0

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'emby-avatar-test-'))
  // Start from a database that already has a member but no avatar table.
  const filename = path.join(dataDir, 'panel.db')
  const existing = new DatabaseSync(filename)
  try {
    existing.exec(`
      CREATE TABLE panel_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, emby_user_id TEXT UNIQUE, name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member', invite_code TEXT, expires_at TEXT,
        disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')), last_seen_at TEXT
      );
      INSERT INTO panel_users (id, emby_user_id, name) VALUES (1, 'north-emby', '小北');
    `)
  } finally { existing.close() }
  Object.assign(process.env, { DATA_DIR: dataDir, EMBY_BASE_URL: embyOrigin, EMBY_API_KEY: 'test-only' })
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    calls.push([init?.method, url.href])
    if (url.origin === embyOrigin && init?.method === 'GET') {
      if (url.pathname === '/emby/Users') return Response.json([
        { Id: 'north-emby', Name: '小北', Policy: {} },
        { Id: 'south-emby', Name: '小南', Policy: {} },
        { Id: 'emby-admin', Name: '小北', Policy: { IsAdministrator: true } },
        { Id: 'disabled-emby', Name: '停用成员', Policy: { IsDisabled: true } },
      ])
      if (url.pathname === '/emby/Sessions') return Response.json([])
      if (url.pathname === '/emby/System/Info') return Response.json({ Version: '4.8' })
    }
    throw new Error('Only fixture Emby reads are allowed')
  }
  ;({ db } = await import('../apps/server/src/db.ts'))
  ;({ AVATAR_PRESETS: presets } = await import('../apps/server/src/avatar-presets.ts'))
  assert.equal(db.prepare('PRAGMA database_list').get().file, filename)
  db.exec(`
    INSERT INTO panel_users (id, emby_user_id, name, disabled) VALUES
      (2, 'south-emby', '小南', 0), (3, 'disabled-emby', '停用成员', 1);
    INSERT INTO media_requests (user_id, user_name, title) VALUES (1, '小北', '成员求片'), (NULL, '管理员', '管理员求片');
  `)
  const session = db.prepare('INSERT INTO sessions (id, user_id, role, expires_at) VALUES (?, ?, ?, ?)')
  const future = new Date(Date.now() + 86_400_000).toISOString()
  session.run('north', 1, 'member', future)
  session.run('south', 2, 'member', future)
  session.run('disabled', 3, 'member', future)
  session.run('admin', null, 'admin', future)
  const { avatarRoutes } = await import('../apps/server/src/routes/avatars.ts')
  const { authRoutes } = await import('../apps/server/src/routes/auth.ts')
  const { requestRoutes } = await import('../apps/server/src/routes/requests.ts')
  const { userRoutes } = await import('../apps/server/src/routes/users.ts')
  app = Fastify()
  await app.register(cookie)
  await app.register(rateLimit, { global: false })
  await app.register(avatarRoutes)
  await authRoutes(app)
  await requestRoutes(app)
  await userRoutes(app)
  await app.ready()
})

beforeEach(() => {
  calls = []
  ip++
  db.exec('DELETE FROM panel_avatars')
})

after(async () => {
  try { await app?.close() } finally {
    db?.close()
    globalThis.fetch = nativeFetch
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  }
})

function request(method, url, session, payload, type) {
  const headers = session ? { cookie: `ep_session=${session}` } : {}
  if (type || Buffer.isBuffer(payload)) headers['content-type'] = type ?? 'application/octet-stream'
  return app.inject({ method, url, remoteAddress: '127.0.0.' + ip, headers, payload })
}

const get = (url, session) => request('GET', url, session)
const put = (payload, session = 'north', type) => request('PUT', '/api/me/avatar', session, payload, type)
const preset = (id) => ({ src: `/avatars/${id}.svg`, preset: id })
const pixels = () => Buffer.alloc(bytes).fill(Buffer.from([30, 110, 180, 200]))

async function body(reply, status = 200) {
  const response = await reply
  assert.equal(response.statusCode, status, response.body)
  return response.json()
}

test('existing accounts keep their names and use the initial by default', async () => {
  assert.deepEqual(await body(get('/api/me', 'north')), { loggedIn: true, role: 'member', name: '小北', avatar: null })
  assert.equal((await body(get('/api/admin/me', 'admin'))).avatar, null)
})

test('bundled presets are available and settings are isolated by account', async () => {
  assert.equal(presets.length, 24)
  assert.equal(new Set(presets).size, presets.length)
  for (const id of ['projector', 'clapper', 'moon', 'mountain', 'wave', 'planet']) assert.ok(presets.includes(id))
  await Promise.all(presets.map((id) => access(new URL(`../apps/web/public/avatars/${id}.svg`, import.meta.url))))
  for (const id of ['adventurer-clover', 'pixel-mika', 'peeps-mika', 'planet']) {
    assert.deepEqual(await body(put({ preset: id })), { avatar: preset(id) })
  }
  assert.deepEqual(await body(put({ preset: 'moon' }, 'admin')), { avatar: preset('moon') })
  assert.deepEqual((await body(get('/api/me', 'north'))).avatar, preset('planet'))
  assert.equal((await body(get('/api/me', 'south'))).avatar, null)
  assert.deepEqual(calls, [], 'avatar changes and member profile do not call Emby')
  assert.deepEqual((await body(get('/api/admin/me', 'admin'))).avatar, preset('moon'))

  const users = await body(get('/api/admin/users', 'admin'))
  assert.deepEqual(users.find((user) => user.id === 'north-emby').avatar, preset('planet'))
  assert.equal(users.find((user) => user.id === 'emby-admin').avatar, null)
  const { rows } = await body(get('/api/requests', 'south'))
  assert.deepEqual(rows.find((row) => row.requester === '小北').requesterAvatar, preset('planet'))
  assert.deepEqual(rows.find((row) => row.requester === '管理员').requesterAvatar, preset('moon'))
  assert.deepEqual(await body(put({ preset: null })), { avatar: null })
  assert.equal((await body(get('/api/me', 'north'))).avatar, null)
})

test('a fixed-size upload persists as a PNG and is served only to signed-in users', async () => {
  const rgba = pixels()
  const { avatar } = await body(put(rgba))
  assert.match(avatar.src, /^\/api\/avatars\/[a-f0-9-]{36}$/)
  assert.equal(avatar.preset, null)
  assert.deepEqual((await body(get('/api/me', 'north'))).avatar, avatar)
  assert.equal((await get(avatar.src)).statusCode, 401)
  assert.equal((await get(avatar.src, 'disabled')).statusCode, 403)
  const response = await get(avatar.src, 'south')
  assert.equal(response.statusCode, 200)
  assert.equal(response.headers['content-type'], 'image/png')
  assert.equal(response.headers['cache-control'], 'private, no-store')
  assert.equal(response.headers['x-content-type-options'], 'nosniff')
  const png = response.rawPayload
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), 256)
  assert.equal(png.readUInt32BE(20), 256)
  const scanlines = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)))
  for (let y = 0; y < 256; y++) {
    assert.equal(scanlines[y * 1025], 0)
    assert.deepEqual(scanlines.subarray(y * 1025 + 1, (y + 1) * 1025), rgba.subarray(y * 1024, (y + 1) * 1024))
  }
  assert.deepEqual(calls, [])
})

test('invalid formats, dimensions, presets and unauthorized writes do not replace the avatar', async () => {
  await body(put({ preset: 'wave' }))
  assert.equal((await put({ preset: 'wave' }, null)).statusCode, 401)
  assert.equal((await put({ preset: 'wave' }, 'disabled')).statusCode, 403)
  assert.equal((await put({ preset: 'wave', ownerId: 0 })).statusCode, 400)
  assert.equal((await put({ preset: 'not-a-preset' })).statusCode, 400)
  assert.equal((await put(Buffer.alloc(bytes - 1))).statusCode, 400)
  assert.equal((await put(Buffer.alloc(bytes + 1))).statusCode, 413)
  assert.equal((await put(Buffer.from('not an image'), 'north', 'image/svg+xml')).statusCode, 415)
  assert.deepEqual((await body(get('/api/me', 'north'))).avatar, preset('wave'))
  assert.deepEqual(calls, [])
})

test('replacing, resetting and deleting a member remove the old image URL', async () => {
  const first = (await body(put(pixels()))).avatar
  const second = (await body(put(pixels()))).avatar
  assert.notEqual(second.src, first.src)
  assert.equal((await get(first.src, 'admin')).statusCode, 404)
  assert.deepEqual(await body(put({ preset: null })), { avatar: null })
  assert.equal((await get(second.src, 'admin')).statusCode, 404)
  const third = (await body(put(pixels(), 'south'))).avatar
  db.prepare('DELETE FROM panel_users WHERE id = ?').run(2)
  assert.equal((await get(third.src, 'admin')).statusCode, 404)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM panel_avatars').get().count, 0)
})

test('avatar updates are rate limited', async () => {
  for (let i = 0; i < 12; i++) assert.equal((await put({ preset: 'wave' })).statusCode, 200)
  assert.equal((await put({ preset: 'moon' })).statusCode, 429)
})
