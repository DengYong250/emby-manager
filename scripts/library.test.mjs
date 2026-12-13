// Run from the repository root: node --import tsx --test scripts/library.test.mjs
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../apps/server/package.json', import.meta.url))
const Fastify = require('fastify')
const cookie = require('@fastify/cookie')
const embyOrigin = 'http://library.invalid'
const nativeFetch = globalThis.fetch
const folders = [{ ItemId: 'films', Name: '电影库', CollectionType: 'movies' }, { ItemId: 'series', Name: '剧集库', CollectionType: 'tvshows' }]
const film = { Id: 'movie1', Name: '流浪地球', Type: 'Movie', ProductionYear: 2019, PremiereDate: '2019-02-05T00:00:00Z', DateCreated: '2026-12-12T09:30:00.0000000Z', ImageTags: { Primary: 'art' }, ProviderIds: { Tmdb: '535167' } }
const series = { Id: 'series1', Name: '剧集样本', Type: 'Series', LocationType: 'Remote', ProviderIds: { TMDB: '123' } }
const virtual = { ...film, Id: 'virtual1', Name: '虚拟电影', LocationType: 'Virtual' }
let dataDir, db, app, setSetting
let calls, unexpected, results, upstreamFailed

before(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'emby-library-test-'))
  Object.assign(process.env, { DATA_DIR: dataDir, EMBY_BASE_URL: embyOrigin, EMBY_API_KEY: 'test-only', TMDB_API_KEY: 'test-only', TMDB_READ_TOKEN: '' })
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    calls.push(url)
    if (url.origin === embyOrigin && init?.method === 'GET') {
      if (url.pathname === '/emby/Library/VirtualFolders') return Response.json(folders)
      if (url.pathname === '/emby/Items') return upstreamFailed ? new Response('', { status: 503 }) : Response.json(results)
    }
    unexpected.push(url.href)
    throw new Error('Only fixture Emby reads are allowed')
  }
  ;({ db, setSetting } = await import('../apps/server/src/db.ts'))
  assert.equal(db.prepare('PRAGMA database_list').get().file, path.join(dataDir, 'panel.db'))
  db.prepare('INSERT INTO panel_users (id, emby_user_id, name) VALUES (?, ?, ?)').run(1, 'viewer', '测试成员')
  const session = db.prepare('INSERT INTO sessions (id, user_id, role, expires_at) VALUES (?, ?, ?, ?)')
  const expires = new Date(Date.now() + 86_400_000).toISOString()
  session.run('admin-test', null, 'admin', expires)
  session.run('member-test', 1, 'member', expires)
  const { libraryRoutes } = await import('../apps/server/src/routes/library.ts')
  app = Fastify({ logger: false })
  await app.register(cookie)
  await app.register(libraryRoutes)
  await app.ready()
})

beforeEach(() => {
  calls = []
  unexpected = []
  results = { Items: [], TotalRecordCount: 0 }
  upstreamFailed = false
  setSetting('library_poster_source', 'emby')
})

after(async () => {
  try { await app?.close() } finally {
    db?.close()
    globalThis.fetch = nativeFetch
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  }
})

function get(role = 'member', query = '', session = role) {
  return app.inject({ url: `/api/${role === 'admin' ? 'admin/' : ''}library${query ? '?' + query : ''}`,
    headers: session ? { cookie: `ep_session=${session}-test` } : {} })
}

for (const role of ['member', 'admin']) {
  test(`${role}: only existing Emby movies/series, retaining remote/STRM entries and useful poster version`, async () => {
    results = { Items: [
      { ...film, Id: 'duplicate', ImageTags: {} }, film, series, virtual,
      { ...film, Id: 'placeholder1', Name: '占位', IsPlaceHolder: true },
      { ...series, Id: 'missing1', Name: '缺失', IsMissing: true },
      { ...film, Id: '', Name: '未入库' }, { Id: 'e1', Name: '单集', Type: 'Episode' },
    ], TotalRecordCount: 8 }
    const reply = await get(role)
    assert.equal(reply.statusCode, 200, reply.body)
    const body = reply.json()
    assert.deepEqual(body.items.map((item) => item.id), [film.Id, series.Id])
    assert.equal(body.items[0].addedAt, '2026-12-12')
    assert.equal(body.items[0].poster, '/api/img/movie1?h=320')
    assert.deepEqual(body.libraries.map((lib) => lib.id), ['films', 'series'])
    assert.equal(body.total, 2)
    assert.equal(body.nextStart, 8)
    assert.deepEqual(calls.map((url) => url.pathname), ['/emby/Library/VirtualFolders', '/emby/Items'])
    assert.equal(calls[1].searchParams.get('IsPlaceHolder'), 'false')
    assert.equal(calls[1].searchParams.get('IncludeItemTypes'), 'Movie,Series')
    assert.deepEqual(unexpected, [])
  })
}

test('multiple versions of one film count once in the library and in dashboard stats', async () => {
  const renamed = { ...film, Id: 'movie1-edition', Name: '流浪地球 导演剪辑版', ImageTags: {} }
  results = { Items: [film, renamed, series], TotalRecordCount: 3 }
  const library = (await get('member')).json()
  assert.equal(library.total, 2)
  assert.deepEqual(library.items.map((item) => item.id), [film.Id, series.Id])
  const dashboard = (await app.inject({ url: '/api/dashboard', headers: { cookie: 'ep_session=member-test' } })).json()
  assert.equal(dashboard.library.movies, 1)
  assert.equal(dashboard.library.series, 1)
})

test('folder/type/title filters are handled by Emby before paging', async () => {
  results = { Items: [film, series], TotalRecordCount: 100 }
  const response = await get('admin', 'library=films&kind=movie&start=24&limit=12&q=' + encodeURIComponent('流浪'))
  assert.equal(response.statusCode, 200)
  const params = calls[1].searchParams
  assert.equal(params.get('ParentId'), 'films')
  assert.equal(params.get('IncludeItemTypes'), 'Movie')
  assert.equal(params.get('SearchTerm'), '流浪')
  assert.equal(params.get('StartIndex'), '24')
  assert.equal(params.get('Limit'), '12')
  assert.equal(params.has('SortBy'), false)
  assert.deepEqual(response.json().items.map((item) => item.id), [film.Id])
  assert.equal(response.json().nextStart, 26)
})

test('TMDB ID is an exact filter on Emby only; optional TMDB poster signing cannot add entries', async () => {
  setSetting('library_poster_source', 'tmdb')
  results = { Items: [film, series, virtual], TotalRecordCount: 3 }
  const response = await get('member', 'tmdb=535167')
  assert.equal(response.statusCode, 200)
  assert.equal(calls[1].searchParams.get('AnyProviderIdEquals'), 'tmdb.535167')
  assert.match(calls[1].searchParams.get('Fields'), /ProviderIds/)
  const body = response.json()
  assert.equal(body.posterSource, 'tmdb')
  assert.deepEqual(body.items.map((item) => item.id), [film.Id])
  assert.match(body.items[0].poster, /^\/api\/library\/poster\/movie\/535167\?sig=[\w-]{43}$/)
  assert.deepEqual((await get('member', 'tmdb=99999999')).json().items, [])
  assert.deepEqual(unexpected, [])
})

test('raw offsets advance across a full page of excluded entries, even with unknown total', async () => {
  results = { Items: Array.from({ length: 12 }, () => virtual), TotalRecordCount: 0 }
  const page = (await get('member', 'limit=12')).json()
  assert.deepEqual(page.items, [])
  assert.equal(page.hasMore, true)
  assert.equal(page.nextStart, 12)
  results = { Items: [film], TotalRecordCount: 13 }
  const next = (await get('member', 'limit=12&start=12')).json()
  assert.equal(next.hasMore, false)
  assert.equal(next.nextStart, 13)
  assert.deepEqual(next.items.map((item) => item.id), [film.Id])
})

test('reject unauthenticated/invalid requests and report upstream failure instead of searching elsewhere', async () => {
  assert.equal((await get('member', '', null)).statusCode, 401)
  assert.equal((await get('admin', '', 'member')).statusCode, 401)
  for (const query of ['tmdb=bad', 'tmdb=11&q=a', 'kind=Episode']) assert.equal((await get('member', query)).statusCode, 400)
  assert.equal(calls.length, 0)
  assert.equal((await get('member', 'library=unknown')).statusCode, 404)
  assert.equal(calls.length, 1)
  upstreamFailed = true
  assert.equal((await get()).statusCode, 502)
  assert.deepEqual(unexpected, [])
})
