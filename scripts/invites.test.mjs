// Run from the repository root: node --import tsx scripts/invites.test.mjs
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../apps/server/package.json', import.meta.url))
const Fastify = require('fastify')
const cookie = require('@fastify/cookie')

const envKeys = ['DATA_DIR', 'PANEL_PUBLIC_URL']
const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
let dataDir
let db
let app

before(async () => {
  // DATA_DIR must exist before the app imports db.ts, which opens SQLite eagerly.
  dataDir = await mkdtemp(path.join(tmpdir(), 'invites-'))
  Object.assign(process.env, { DATA_DIR: dataDir, PANEL_PUBLIC_URL: 'http://fallback.example' })
  const database = await import('../apps/server/src/db.ts')
  db = database.db
  db.prepare('INSERT INTO sessions (id, user_id, role, expires_at) VALUES (?, NULL, ?, ?)')
    .run('admin-test', 'admin', new Date(Date.now() + 86400_000).toISOString())
  const { inviteRoutes } = await import('../apps/server/src/routes/invites.ts')
  app = Fastify({ logger: false })
  await app.register(cookie)
  await app.register(inviteRoutes)
  await app.ready()
})

after(async () => {
  try {
    await app?.close()
  } finally {
    db?.close()
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key]
      else process.env[key] = previousEnv[key]
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  }
})

async function createInvite(headers = {}) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/admin/invites',
    headers,
    cookies: { ep_session: 'admin-test' },
    payload: { maxUses: 1, expiresInDays: 7 },
  })
  assert.equal(response.statusCode, 200, response.body)
  return response.json()
}

test('invite links follow the address the admin is using', async () => {
  const created = await createInvite({ host: 'panel.example.com' })
  assert.equal(created.url, 'http://panel.example.com/join/' + created.code)

  const listed = await app.inject({
    method: 'GET',
    url: '/api/admin/invites',
    headers: { host: '10.0.0.8:8989' },
    cookies: { ep_session: 'admin-test' },
  })
  assert.equal(listed.statusCode, 200, listed.body)
  const row = listed.json().find((invite) => invite.code === created.code)
  assert.equal(row.url, 'http://10.0.0.8:8989/join/' + created.code)
})

test('invite links keep the proxy scheme and host headers', async () => {
  const created = await createInvite({ host: 'internal:8989', 'x-forwarded-host': 'emby.example.com', 'x-forwarded-proto': 'https' })
  assert.equal(created.url, 'https://emby.example.com/join/' + created.code)
})

