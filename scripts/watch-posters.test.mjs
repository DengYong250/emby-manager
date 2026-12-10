// Run from the repository root: node --import tsx scripts/watch-posters.test.mjs
import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../apps/server/package.json', import.meta.url))
const Fastify = require('fastify')
const cookie = require('@fastify/cookie')
const mockOrigin = 'http://watch-posters.invalid'
const envKeys = ['DATA_DIR', 'EMBY_BASE_URL', 'EMBY_API_KEY', 'TMDB_API_KEY', 'TMDB_READ_TOKEN']
const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
const originalFetch = globalThis.fetch
let dataDir
let db
let app
let sessions = []
let metadata = { Items: [] }
let metadataFailure = null
let calls = []
let unexpected = []

before(async () => {
  // Set DATA_DIR before any application import: db.ts opens SQLite at import time.
  dataDir = await mkdtemp(path.join(tmpdir(), 'watch-posters-'))
  Object.assign(process.env, {
    DATA_DIR: dataDir,
    EMBY_BASE_URL: mockOrigin,
    EMBY_API_KEY: 'test-only-key',
    TMDB_API_KEY: '',
    TMDB_READ_TOKEN: '',
  })
  // No branch delegates to real fetch, including unexpected requests.
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input))
    calls.push(url)
    if (url.origin !== mockOrigin || init?.method !== 'GET') {
      unexpected.push(url.href)
      throw new Error('Unexpected network request: ' + url.href)
    }
    let body
    switch (url.pathname) {
      case '/emby/System/Info':
        body = { Version: 'test', ServerName: 'Mock Emby', OperatingSystem: 'test', Id: 'server-test' }
        break
      case '/emby/Sessions': body = sessions; break
      case '/emby/Items/Counts': body = { MovieCount: 1, SeriesCount: 2 }; break
      case '/emby/Library/VirtualFolders': body = []; break
      case '/emby/Items':
        if (metadataFailure === 'network') throw new Error('Mock metadata network failure')
        if (metadataFailure === 'http') return new Response('Mock unavailable', { status: 503 })
        body = metadata
        break
      default:
        unexpected.push(url.href)
        throw new Error('Unexpected network request: ' + url.href)
    }
    return Response.json(body)
  }
  const database = await import('../apps/server/src/db.ts')
  db = database.db
  const { config } = await import('../apps/server/src/config.ts')
  assert.equal(config.dataDir, dataDir)
  assert.equal(db.prepare('PRAGMA database_list').get().file, path.join(dataDir, 'panel.db'))
  db.prepare('INSERT INTO panel_users (id, emby_user_id, name) VALUES (?, ?, ?)').run(1, 'member-test', 'Test Member')
  const insert = db.prepare('INSERT INTO sessions (id, user_id, role, expires_at) VALUES (?, ?, ?, ?)')
  const expires = new Date(Date.now() + 86400_000).toISOString()
  insert.run('admin-test', null, 'admin', expires)
  insert.run('member-test', 1, 'member', expires)
  const { libraryRoutes } = await import('../apps/server/src/routes/library.ts')
  app = Fastify({ logger: false })
  await app.register(cookie)
  await app.register(libraryRoutes)
  await app.ready()
})

beforeEach(() => {
  sessions = []
  metadata = { Items: [] }
  metadataFailure = null
  calls = []
  unexpected = []
})

afterEach(() => {
  assert.deepEqual(unexpected, [], 'every network request must match the local mock')
})

after(async () => {
  try {
    await app?.close()
  } finally {
    db?.close()
    globalThis.fetch = originalFetch
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key]
      else process.env[key] = previousEnv[key]
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  }
})

function playing(id, item, overrides = {}) {
  return {
    Id: id,
    UserId: 'member-test',
    UserName: 'Test Member',
    NowPlayingItem: { Name: 'Episode title', RunTimeTicks: 12_000_000_000, ...item },
    PlayState: { PositionTicks: 3_000_000_000, IsPaused: false },
    ...overrides,
  }
}

function metadataCalls() {
  return calls.filter((url) => url.pathname === '/emby/Items')
}

async function dashboard(role) {
  const response = await app.inject({
    method: 'GET',
    url: role === 'admin' ? '/api/admin/dashboard' : '/api/dashboard',
    cookies: { ep_session: role + '-test' },
  })
  assert.equal(response.statusCode, 200, response.body)
  const body = response.json()
  assert.equal(body.online, true)
  assert.deepEqual(calls.filter((url) => url.pathname !== '/emby/Items').map((url) => url.pathname).sort(), [
    '/emby/Items/Counts', '/emby/Library/VirtualFolders', '/emby/Sessions', '/emby/System/Info',
  ])
  return body
}

for (const role of ['admin', 'member']) {
  test(role + ': movie uses its own poster; session SeriesId uses whole-series poster without metadata lookup', async () => {
    sessions = [
      playing('movie-session', { Id: 'movie-1', Type: 'Movie', SeriesId: 'ignore-movie-series' }),
      playing('episode-session', {
        Id: 'episode-1', Type: 'Episode', SeriesId: 'series-1', SeriesName: 'Whole Series',
        ParentIndexNumber: 2, IndexNumber: 3, BackdropImageTags: ['backdrop-tag'],
      }),
      { Id: 'idle-session' },
    ]
    const body = await dashboard(role)
    assert.equal(body.watching.length, 2)
    assert.equal(body.watching[0].poster, '/api/img/movie-1?h=360')
    assert.equal(body.watching[0].seriesId, null)
    const row = body.watching[1]
    assert.equal(row.poster, '/api/img/series-1?h=360')
    assert.equal(row.itemId, 'episode-1')
    assert.equal(row.seriesId, 'series-1')
    assert.equal(row.title, 'Episode title')
    assert.equal(row.series, 'Whole Series')
    assert.equal(row.season, 2)
    assert.equal(row.episode, 3)
    assert.equal(row.positionSec, 300)
    assert.equal(row.runtimeSec, 1200)
    assert.equal(row.runtimeMin, 20)
    assert.equal(row.percent, 25)
    assert.equal(row.backdrop, '/api/img/episode-1?type=backdrop&h=720')
    assert.deepEqual(body.sessions, { total: 3, watching: 2, paused: 0, transcoding: 0 })
    assert.equal(metadataCalls().length, 0)
  })

  test(role + ': resolves missing SeriesId in one deduplicated batch and matches response by item ID', async () => {
    sessions = [
      playing('a', { Id: 'episode-a', Type: 'Episode' }),
      playing('b', { Id: 'episode-b', Type: 'Episode' }),
      playing('duplicate-a', { Id: 'episode-a', Type: 'Episode' }),
      playing('known', { Id: 'episode-known', Type: 'Episode', SeriesId: 'series-known' }),
      playing('movie', { Id: 'movie-2', Type: 'Movie' }),
    ]
    metadata = { Items: [
      { Id: 'episode-b', SeriesId: 'series-b' },
      { Id: 'episode-a', SeriesId: 'series-a' },
      { Id: 'episode-known', SeriesId: 'wrong-series' },
    ] }
    const body = await dashboard(role)
    assert.deepEqual(body.watching.map((row) => row.poster), [
      '/api/img/series-a?h=360', '/api/img/series-b?h=360', '/api/img/series-a?h=360',
      '/api/img/series-known?h=360', '/api/img/movie-2?h=360',
    ])
    const batch = metadataCalls()
    assert.equal(batch.length, 1)
    assert.deepEqual(batch[0].searchParams.get('Ids').split(','), ['episode-a', 'episode-b'])
    assert.equal(batch[0].searchParams.get('Fields'), 'SeriesId')
    assert.equal(calls.length, 5)
  })

  test(role + ': missing or empty metadata never falls back to an episode poster', async () => {
    sessions = [
      playing('missing', { Id: 'episode-missing', Type: 'Episode' }),
      playing('empty', { Id: 'episode-empty', Type: 'Episode', SeriesId: '' }),
      playing('no-field', { Id: 'episode-no-field', Type: 'Episode' }),
    ]
    metadata = { Items: [{ Id: 'episode-empty', SeriesId: '' }, { Id: 'episode-no-field' }] }
    const body = await dashboard(role)
    assert.deepEqual(body.watching.map((row) => [row.poster, row.seriesId]), [
      [null, null], [null, null], [null, null],
    ])
    assert.equal(metadataCalls().length, 1)
  })

  for (const failure of ['http', 'network']) {
    test(role + ': ' + failure + ' metadata failure keeps dashboard available with null unresolved posters', async () => {
      sessions = [
        playing('missing', { Id: 'episode-failed', Type: 'Episode' }),
        playing('known', { Id: 'episode-known', Type: 'Episode', SeriesId: 'series-known' }),
        playing('movie', { Id: 'movie-ok', Type: 'Movie' }),
      ]
      metadataFailure = failure
      const body = await dashboard(role)
      assert.deepEqual(body.watching.map((row) => row.poster), [
        null, '/api/img/series-known?h=360', '/api/img/movie-ok?h=360',
      ])
      assert.equal(body.watching[0].seriesId, null)
      assert.equal(metadataCalls().length, 1)
    })
  }
}
