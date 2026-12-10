// Run from the repository root: node --import tsx scripts/play-posters.test.mjs
import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../apps/server/package.json', import.meta.url))
const Fastify = require('fastify')
const cookie = require('@fastify/cookie')
const mockOrigin = 'http://play-posters.invalid'
const envKeys = ['DATA_DIR', 'EMBY_BASE_URL', 'EMBY_API_KEY', 'TMDB_API_KEY', 'TMDB_READ_TOKEN']
const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
const originalFetch = globalThis.fetch
let dataDir
let db
let app
let pollSessions
let sessions = []
let failBatch = 0
let metadata = { Items: [] }
let metadataFailure = null
let calls = []
let unexpected = []

before(async () => {
  // Set DATA_DIR before any application import: db.ts opens SQLite at import time.
  dataDir = await mkdtemp(path.join(tmpdir(), 'play-posters-'))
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
        if (failBatch && calls.filter((u) => u.pathname === '/emby/Items').length === failBatch) return new Response('Unavailable', { status: 503 })
        body = { Items: (metadata.Items || []).filter((item) => url.searchParams.get('Ids').split(',').includes(item.Id)).reverse() }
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
  db.prepare('INSERT INTO panel_users (id, emby_user_id, name) VALUES (?, ?, ?)').run(2, 'silent-test', 'No Plays')
  const insert = db.prepare('INSERT INTO sessions (id, user_id, role, expires_at) VALUES (?, ?, ?, ?)')
  const expires = new Date(Date.now() + 86400_000).toISOString()
  insert.run('admin-test', null, 'admin', expires)
  insert.run('member-test', 1, 'member', expires)
  const plays = await import('../apps/server/src/routes/plays.ts')
  pollSessions = plays.pollSessions
  app = Fastify({ logger: false })
  await app.register(cookie)
  await app.register(plays.playRoutes)
  await app.ready()
})

beforeEach(() => {
  db.exec('DELETE FROM play_records; DELETE FROM watch_marks; DELETE FROM audit_log')
  failBatch = 0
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

function seed(id, type = 'Episode', user = 'member-test', options = {}) {
  const now = new Date().toISOString()
  const info = db.prepare(`INSERT INTO play_records (emby_user_id, user_name, item_id, item_name, item_type,
    series_name, series_id, season, episode, started_at, ended_at, position_sec, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(user, options.userName ?? user, id, id, type, options.title ?? null, options.series ?? null, options.season ?? null,
      options.episode ?? null, options.started ?? now, options.active ? null : now, 600, options.session ?? null)
  return Number(info.lastInsertRowid)
}
async function history(role, query = '') {
  const result = await app.inject({ method: 'GET', url: role === 'admin' ? '/api/admin/plays?limit=500' + query : '/api/me/plays', headers: { cookie: 'ep_session=' + role + '-test' } })
  assert.equal(result.statusCode, 200, result.body)
  return result.json()
}
for (const role of ['admin', 'member']) {
  test(role + ': series and film TMDB IDs, poster fallback, progress and duplicate grouping', async () => {
    seed('episode'); seed('episode'); seed('episode-b'); seed('movie', 'Movie'); seed('missing'); seed(null); seed('private', 'Movie', 'other-user')
    metadata.Items = [
      { Id: 'episode', SeriesId: 'series', RunTimeTicks: 12_000_000_000, ProviderIds: { Tmdb: '111' } },
      { Id: 'episode-b', SeriesId: 'series' },
      { Id: 'series', ProviderIds: { Tmdb: 146339 } },
      { Id: 'movie', RunTimeTicks: 24_000_000_000, ProviderIds: { TMDB: ' 1291595 ' } },
      { Id: 'private', ProviderIds: { Tmdb: '0' } },
    ]
    const body = await history(role)
    const episode = body.items.find((x) => x.itemId === 'episode')
    assert.equal(episode.poster, '/api/img/series?h=200'); assert.equal(episode.plays, 2)
    assert.equal(episode.runtimeSec, 1200); assert.equal(episode.percent, 50)
    assert.equal(episode.tmdbId, '146339')
    assert.equal(body.items.find((x) => x.itemId === 'episode-b').tmdbId, '146339')
    const movie = body.items.find((x) => x.itemId === 'movie')
    assert.equal(movie.poster, '/api/img/movie?h=200')
    assert.equal(movie.tmdbId, '1291595')
    assert.equal(body.items.find((x) => x.itemId === 'missing').poster, null)
    assert.equal(body.items.find((x) => x.itemId === 'missing').tmdbId, null)
    assert.equal(body.items.find((x) => x.itemId === null).poster, null)
    if (role === 'member') assert.ok(!body.items.some((x) => x.itemId === 'private'))
    else assert.equal(body.items.find((x) => x.itemId === 'private').tmdbId, null)
    const queries = calls.filter((u) => u.pathname === '/emby/Items').map((u) => u.searchParams)
    assert.equal(queries.length, 2)
    assert.equal(queries[0].get('Fields'), 'RunTimeTicks,SeriesId,ProviderIds')
    assert.equal(new Set(queries[0].get('Ids').split(',')).size, queries[0].get('Ids').split(',').length)
    if (role === 'member') assert.ok(!queries[0].get('Ids').split(',').includes('private'))
    assert.equal(queries[1].get('Fields'), 'ProviderIds')
    assert.equal(queries[1].get('Ids'), 'series', 'deduplicate the series metadata request')
  })
  test(role + ': reuses series already in history and ignores invalid/non-TMDB metadata', async () => {
    seed('episode'); seed('series', 'Series'); seed('invalid', 'Movie')
    metadata.Items = [
      { Id: 'episode', SeriesId: 'series', ProviderIds: { Tmdb: '123' } },
      { Id: 'series', ProviderIds: { imdb: 'tt0123456' } },
      { Id: 'invalid', ProviderIds: { Tmdb: 'movie:456' } },
    ]
    const body = await history(role)
    assert.ok(body.items.every((x) => x.tmdbId === null))
    assert.equal(calls.length, 1)
  })
  test(role + ': a failed series TMDB lookup keeps the series poster and progress', async () => {
    seed('episode'); seed('movie', 'Movie')
    metadata.Items = [
      { Id: 'episode', SeriesId: 'series', RunTimeTicks: 12_000_000_000, ProviderIds: { Tmdb: '111' } },
      { Id: 'series', ProviderIds: { Tmdb: '222' } },
      { Id: 'movie', ProviderIds: { Tmdb: '333' } },
    ]
    failBatch = 2
    const body = await history(role)
    const episode = body.items.find((x) => x.itemId === 'episode')
    assert.equal(episode.tmdbId, null)
    assert.equal(episode.poster, '/api/img/series?h=200')
    assert.equal(episode.percent, 50)
    assert.equal(body.items.find((x) => x.itemId === 'movie').tmdbId, '333')
  })
  for (const failure of ['network', 'http']) test(role + ': ' + failure + ' failure keeps history and movie poster', async () => {
    seed('episode'); seed('movie', 'Movie'); metadataFailure = failure
    const body = await history(role)
    assert.equal(body.items.find((x) => x.itemId === 'episode').poster, null)
    assert.equal(body.items.find((x) => x.itemId === 'episode').runtimeSec, null)
    assert.equal(body.items.find((x) => x.itemId === 'movie').poster, '/api/img/movie?h=200')
  })
  test(role + ': more than 80 items resolved in bounded batches', async () => {
    for (let i = 0; i < 85; i++) {
      seed('ep-' + i)
      metadata.Items.push({ Id: 'ep-' + i, SeriesId: 'series-' + i, RunTimeTicks: 12_000_000_000 },
        { Id: 'series-' + i, ProviderIds: { Tmdb: String(1000 + i) } })
    }
    const body = await history(role)
    assert.equal(body.items.length, 85)
    for (const item of body.items) {
      assert.equal(item.poster, '/api/img/series-' + item.itemId.slice(3) + '?h=200')
      assert.equal(item.tmdbId, String(1000 + Number(item.itemId.slice(3))))
      assert.equal(item.percent, 50)
    }
    assert.deepEqual(calls.map((u) => u.searchParams.get('Ids').split(',').length), [80, 5, 80, 5])
  })
  test(role + ': failed first batch does not prevent resolving later batches', async () => {
    for (let i = 0; i < 85; i++) { seed('ep-' + i); metadata.Items.push({ Id: 'ep-' + i, SeriesId: 'series-' + i }) }
    failBatch = 1
    const body = await history(role)
    assert.equal(body.items.filter((x) => x.poster === null).length, 80)
    assert.equal(body.items.filter((x) => x.poster !== null).length, 5)
  })
}

function action(role, payload, session = role) {
  return app.inject({ method: 'POST', url: `/api/${role === 'admin' ? 'admin' : 'me'}/plays/action`,
    headers: session ? { cookie: `ep_session=${session}-test` } : {}, payload })
}

const marks = () => db.prepare('SELECT emby_user_id AS user, item_key AS key, status FROM watch_marks ORDER BY user, key').all()
  .map((row) => [row.user, row.key, row.status])
const visible = () => db.prepare('SELECT id FROM play_records WHERE deleted_at IS NULL ORDER BY id').all().map((row) => row.id)

test('admin users: do not merge identical items across owners; filter before limiting; include viewers without records', async () => {
  const first = seed('same-movie', 'Movie', 'member-test', { started: '2025-01-01T00:00:00.000Z' })
  const other = seed('same-movie', 'Movie', 'other-test', { userName: 'Another Viewer' })
  const all = await history('admin')
  assert.deepEqual(new Set(all.items.map((item) => item.recordId)), new Set([first, other]))
  assert.equal(new Set(all.items.map((item) => item.key)).size, 2)
  assert.ok(all.viewers.some((viewer) => viewer.id === 'silent-test' && viewer.name === 'No Plays'))
  assert.ok(all.viewers.some((viewer) => viewer.id === 'other-test' && viewer.name === 'Another Viewer'))
  const response = await app.inject({ url: '/api/admin/plays?limit=1&user=member-test', headers: { cookie: 'ep_session=admin-test' } })
  assert.equal(response.statusCode, 200, response.body)
  assert.deepEqual(response.json().items.map((item) => item.recordId), [first])
  assert.equal((await history('admin', '&user=silent-test')).items.length, 0)
  const mark = await action('admin', { recordId: first, action: 'mark', scope: 'item', status: 'watching' })
  assert.equal(mark.statusCode, 200, mark.body)
  assert.equal((await history('member')).items[0].status, 'watching')
  assert.equal((await history('admin', '&user=other-test')).items[0].status, 'done')
})

test('history actions reject anonymous requests, wrong account, wrong role and forged ownership', async () => {
  const foreign = seed('private', 'Movie', 'other-test')
  const own = seed('own', 'Movie')
  const payload = { recordId: foreign, action: 'delete', scope: 'item' }
  assert.equal((await action('member', payload, null)).statusCode, 401)
  assert.equal((await action('member', payload)).statusCode, 404)
  assert.equal((await action('admin', payload, 'member')).statusCode, 401)
  assert.equal((await action('member', { ...payload, userId: 'other-test' })).statusCode, 400)
  assert.equal((await action('member', { ...payload, recordId: own, scope: 'series' })).statusCode, 400)
  assert.deepEqual(visible(), [foreign, own])
  assert.deepEqual(marks(), [])
  assert.equal(calls.length, 0)
})

for (const role of ['admin', 'member']) {
  test(`${role}: mark a special season and delete the exact series, not another user's records or an identically named show`, async () => {
    const option = { title: 'Shared Title', series: 'show-a', season: 0, episode: 1 }
    const anchor = seed('episode-1', 'Episode', 'member-test', option)
    seed('episode-1', 'Episode', 'member-test', option)
    seed('legacy-episode', 'Episode', 'member-test', { title: option.title, season: null })
    seed('next-season', 'Episode', 'member-test', { ...option, season: 1 })
    seed('show-a', 'Series', 'member-test', { title: option.title })
    const identicalName = seed('other-show', 'Episode', 'member-test', { ...option, series: 'show-b' })
    const foreign = seed('episode-1', 'Episode', 'other-test', option)
    const film = seed('film', 'Movie', 'member-test', { title: option.title })
    metadata.Items = [{ Id: 'legacy-episode', SeriesId: 'show-a', ParentIndexNumber: 0 }]
    const mark = await action(role, { recordId: anchor, action: 'mark', scope: 'season', status: 'done' })
    assert.equal(mark.statusCode, 200, mark.body)
    assert.equal(mark.json().affected, 2)
    assert.deepEqual(marks(), [['member-test', 'episode-1', 'done'], ['member-test', 'legacy-episode', 'done']])
    const deleted = await action(role, { recordId: anchor, action: 'delete', scope: 'series' })
    assert.equal(deleted.statusCode, 200, deleted.body)
    assert.equal(deleted.json().affected, 5)
    assert.deepEqual(visible(), [identicalName, foreign, film])
    assert.deepEqual(marks(), [])
    assert.deepEqual(calls.map((url) => url.searchParams.get('Ids')), ['legacy-episode', 'legacy-episode'])
  })
}

test('scope lookup failures cannot partially modify or delete records', async () => {
  const own = seed('old-episode', 'Episode', 'member-test', { title: 'Shared Title' })
  const known = seed('known-episode', 'Episode', 'member-test', { title: 'Shared Title', series: 'show' })
  const payload = { recordId: own, action: 'delete', scope: 'series' }
  assert.equal((await action('member', payload)).statusCode, 409)
  metadataFailure = 'http'
  assert.equal((await action('member', { ...payload, recordId: known })).statusCode, 503)
  assert.deepEqual(visible(), [own, known])
})

test('deleted active playback does not reappear on poll or duplicate stop; a new playback can be recorded', async () => {
  const first = seed('movie', 'Movie', 'member-test', { active: true, session: 'session-1' })
  const response = await action('member', { recordId: first, action: 'delete', scope: 'item' })
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.json().affected, 1)
  assert.equal((await history('member')).total, 0)
  sessions = [{ Id: 'session-1', UserId: 'member-test', NowPlayingItem: { Id: 'movie', Name: 'Movie', Type: 'Movie' } }]
  await pollSessions()
  assert.deepEqual(visible(), [])
  const hook = (await app.inject({ url: '/api/admin/webhook', headers: { cookie: 'ep_session=admin-test' } })).json().url
  for (const Event of ['playback.stop', 'playback.stop', 'playback.start']) {
    const item = await app.inject({ method: 'POST', url: hook, payload: { Event, User: { Id: 'member-test' }, Item: { Id: 'movie', Type: 'Movie' }, Session: { Id: 'session-1' } } })
    assert.equal(item.statusCode, 200)
    assert.equal(visible().length, Event.endsWith('start') ? 1 : 0)
  }
  assert.notEqual(visible()[0], first)
})
