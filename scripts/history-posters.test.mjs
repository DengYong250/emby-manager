// Posters must survive an Emby library rescan (item ids are re-created).
// Run from the repository root: node --import tsx scripts/history-posters.test.mjs
import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../apps/server/package.json', import.meta.url))
const Fastify = require('fastify')
const cookie = require('@fastify/cookie')
const mockOrigin = 'http://history-posters.invalid'
const envKeys = ['DATA_DIR', 'EMBY_BASE_URL', 'EMBY_API_KEY', 'TMDB_API_KEY', 'TMDB_READ_TOKEN']
const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
const originalFetch = globalThis.fetch
const posterPath = (media, id) => new RegExp('^/api/tmdb/artwork/' + media + '/' + id + '/poster\\?sig=[\\w-]{43}$')

let dataDir
let db
let app
let pollSessions
let sessions = []
let metadata = { Items: [] }
let searchable = []
let tmdbResults = []
let calls = []
let unexpected = []

before(async () => {
  // Set DATA_DIR before any application import: db.ts opens SQLite at import time.
  dataDir = await mkdtemp(path.join(tmpdir(), 'history-posters-'))
  Object.assign(process.env, {
    DATA_DIR: dataDir,
    EMBY_BASE_URL: mockOrigin,
    EMBY_API_KEY: 'test-only-key',
    TMDB_API_KEY: 'test-only-key',
    TMDB_READ_TOKEN: '',
  })
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input))
    calls.push(url)
    if (url.origin === 'https://api.tmdb.org') {
      if (url.pathname !== '/3/search/multi' || (init?.method ?? 'GET') !== 'GET') {
        unexpected.push(url.href)
        throw new Error('Unexpected network request: ' + url.href)
      }
      return Response.json({ results: tmdbResults })
    }
    if (url.origin !== mockOrigin || (init?.method ?? 'GET') !== 'GET') {
      unexpected.push(url.href)
      throw new Error('Unexpected network request: ' + url.href)
    }
    let body
    switch (url.pathname) {
      case '/emby/System/Info':
        body = { Version: 'test', ServerName: 'Mock Emby', OperatingSystem: 'test', Id: 'server-test' }
        break
      case '/emby/Sessions': body = sessions; break
      case '/emby/Items/Counts': body = { MovieCount: 0, SeriesCount: 0 }; break
      case '/emby/Library/VirtualFolders': body = []; break
      case '/emby/Items': {
        const term = url.searchParams.get('SearchTerm')
        if (term !== null) {
          const types = (url.searchParams.get('IncludeItemTypes') || '').split(',')
          body = { Items: searchable.filter((item) => !types.length || types.includes(item.Type)) }
          break
        }
        const ids = (url.searchParams.get('Ids') || '').split(',')
        body = { Items: (metadata.Items || []).filter((item) => ids.includes(item.Id)) }
        break
      }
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
  db.prepare('INSERT INTO panel_users (id, emby_user_id, name) VALUES (?, ?, ?)').run(1, 'member-test', 'Test Member')
  const insert = db.prepare('INSERT INTO sessions (id, user_id, role, expires_at) VALUES (?, ?, ?, ?)')
  const expires = new Date(Date.now() + 86400_000).toISOString()
  insert.run('member-session', 1, 'member', expires)
  insert.run('admin-session', null, 'admin', expires)
  const plays = await import('../apps/server/src/routes/plays.ts')
  pollSessions = plays.pollSessions
  app = Fastify({ logger: false })
  await app.register(cookie)
  await app.register(plays.playRoutes)
  await app.ready()
})

beforeEach(() => {
  db.exec('DELETE FROM play_records; DELETE FROM watch_marks; DELETE FROM audit_log')
  sessions = []
  metadata = { Items: [] }
  searchable = []
  tmdbResults = []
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

function seed(id, type = 'Movie', options = {}) {
  const now = new Date().toISOString()
  const info = db.prepare(`INSERT INTO play_records (emby_user_id, user_name, item_id, item_name, item_type,
    series_name, series_id, season, episode, started_at, ended_at, position_sec, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run('member-test', 'Test Member', id, options.name ?? id, type, options.seriesName ?? null, options.seriesId ?? null,
      options.season ?? null, options.episode ?? null, now, now, 600, options.session ?? null)
  return Number(info.lastInsertRowid)
}

async function history() {
  const result = await app.inject({ method: 'GET', url: '/api/me/plays', headers: { cookie: 'ep_session=member-session' } })
  assert.equal(result.statusCode, 200, result.body)
  return result.json()
}

const searches = () => calls.filter((url) => url.pathname === '/emby/Items' && url.searchParams.get('SearchTerm') !== null)
const tmdbSearches = () => calls.filter((url) => url.origin === 'https://api.tmdb.org')

test('a rescan keeps the poster of a play recorded while the item still existed', async () => {
  sessions = [{
    Id: 'session-1', UserId: 'member-test', UserName: 'Test Member', Client: 'Emby', DeviceName: 'TV',
    NowPlayingItem: { Id: 'movie-old', Name: '流浪地球', Type: 'Movie', RunTimeTicks: 72_000_000_000, ProviderIds: { Tmdb: '535167' } },
  }]
  await pollSessions()
  const stored = db.prepare('SELECT work_key FROM play_records WHERE item_id = ?').get('movie-old')
  assert.equal(stored.work_key, 'movie:535167')

  // The library is deleted and re-scraped: the item and its metadata are gone.
  sessions = []
  metadata = { Items: [] }
  db.prepare('UPDATE play_records SET ended_at = ?').run(new Date().toISOString())

  const body = await history()
  assert.equal(body.items.length, 1)
  assert.equal(body.items[0].tmdbId, '535167')
  assert.match(body.items[0].poster, posterPath('movie', '535167'))
  assert.equal(searches().length, 0, 'a stored work key needs no title search')
})

test('an older record recovers its poster by exact title and remembers the result', async () => {
  const id = seed('movie-gone', 'Movie', { name: '敦刻尔克' })
  metadata = { Items: [] }
  searchable = [
    { Id: 'movie-new', Name: '敦刻尔克', Type: 'Movie', ProviderIds: { Tmdb: '374720' } },
    { Id: 'movie-other', Name: '敦刻尔克：另一个', Type: 'Movie', ProviderIds: { Tmdb: '999' } },
  ]

  const body = await history()
  assert.equal(body.items[0].tmdbId, '374720')
  assert.match(body.items[0].poster, posterPath('movie', '374720'))
  assert.equal(db.prepare('SELECT work_key FROM play_records WHERE id = ?').get(id).work_key, 'movie:374720')
  const params = searches()[0].searchParams
  assert.equal(params.get('SearchTerm'), '敦刻尔克')
  assert.equal(params.get('IncludeItemTypes'), 'Movie')
  assert.equal(tmdbSearches().length, 0, 'Emby answered first, so TMDB is not asked')

  calls = []
  const again = await history()
  assert.match(again.items[0].poster, posterPath('movie', '374720'))
  assert.equal(searches().length, 0, 'the recovered key is stored on the record')
})

test('an ambiguous title match leaves the poster empty instead of guessing', async () => {
  const id = seed('movie-ambiguous', 'Movie', { name: '沙丘' })
  metadata = { Items: [] }
  searchable = [
    { Id: 'movie-a', Name: '沙丘', Type: 'Movie', ProviderIds: { Tmdb: '438631' } },
    { Id: 'movie-b', Name: '沙丘', Type: 'Movie', ProviderIds: { Tmdb: '841' } },
  ]
  tmdbResults = [
    { id: 438631, media_type: 'movie', title: '沙丘', original_title: 'Dune', release_date: '2021-09-15', poster_path: null },
    { id: 841, media_type: 'movie', title: '沙丘', original_title: 'Dune', release_date: '1984-12-14', poster_path: null },
  ]

  const body = await history()
  assert.equal(body.items[0].poster, null)
  assert.equal(db.prepare('SELECT work_key FROM play_records WHERE id = ?').get(id).work_key, null)
})

test('episode records recover through their series, with and without live metadata', async () => {
  seed('episode-live', 'Episode', { name: '第一集', seriesName: '漫长的季节', seriesId: 'series-old' })
  metadata = { Items: [
    { Id: 'episode-live', SeriesId: 'series-old', ProviderIds: { Tmdb: '111' } },
    { Id: 'series-old', Type: 'Series', ProviderIds: { Tmdb: '100088' } },
  ] }
  const live = await history()
  assert.match(live.items[0].poster, posterPath('tv', '100088'))
  assert.equal(searches().length, 0, 'live series metadata wins over a title search')

  db.exec('DELETE FROM play_records')
  const id = seed('episode-gone', 'Episode', { name: '第一集', seriesName: '漫长的季节', seriesId: 'series-old' })
  metadata = { Items: [] }
  searchable = [{ Id: 'series-new', Name: '漫长的季节', Type: 'Series', ProviderIds: { Tmdb: '100088' } }]
  const body = await history()
  assert.equal(body.items[0].tmdbId, '100088')
  assert.match(body.items[0].poster, posterPath('tv', '100088'))
  assert.equal(searches()[0].searchParams.get('IncludeItemTypes'), 'Series')
  assert.equal(db.prepare('SELECT work_key FROM play_records WHERE id = ?').get(id).work_key, 'tv:100088')
})

test('a title removed from Emby still gets its poster from TMDB by exact title', async () => {
  const movie = seed('movie-deleted', 'Movie', { name: '封神第一部：朝歌风云' })
  const episode = seed('episode-deleted', 'Episode', { name: '第 51 集', seriesName: '光阴之外' })
  metadata = { Items: [] }
  searchable = []
  tmdbResults = [
    { id: 856289, media_type: 'movie', title: '封神第一部：朝歌风云', release_date: '2023-07-20', poster_path: null },
    { id: 281233, media_type: 'tv', name: '光阴之外', first_air_date: '2025-01-10', poster_path: null },
    { id: 620249, media_type: 'movie', title: '封神第一部', release_date: '2023-07-20', poster_path: null },
  ]

  const body = await history()
  const film = body.items.find((item) => item.itemId === 'movie-deleted')
  assert.equal(film.tmdbId, '856289')
  assert.match(film.poster, posterPath('movie', '856289'))
  const show = body.items.find((item) => item.itemId === 'episode-deleted')
  assert.equal(show.tmdbId, '281233')
  assert.match(show.poster, posterPath('tv', '281233'))
  assert.equal(tmdbSearches().length, 2, 'one search per distinct title')
  assert.equal(db.prepare('SELECT work_key FROM play_records WHERE id = ?').get(movie).work_key, 'movie:856289')
  assert.equal(db.prepare('SELECT work_key FROM play_records WHERE id = ?').get(episode).work_key, 'tv:281233')
})
