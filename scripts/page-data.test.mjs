// Run with: node --import tsx --test scripts/page-data.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PageDataCache } from '../apps/web/src/pageData.ts'

const plays = '/api/admin/plays'
const all = `${plays}?limit=500`
const viewer = `${all}&user=emma`

function mockRequests(t) {
  const calls = []
  t.mock.method(globalThis, 'fetch', (path, { signal }) => new Promise((resolve) => {
    // Ignore the abort in the mock to also check that late replies can't win.
    calls.push({ path, signal, reply: (body, status = 200) => resolve(Response.json(body, { status })) })
  }))
  return calls
}

test('deduplicates a pending load and reuses even an empty successful list', async (t) => {
  const calls = mockRequests(t)
  const cache = new PageDataCache(() => assert.fail('unexpected 401'))
  let now = 0
  t.mock.method(Date, 'now', () => now)
  const first = cache.load(all, 30_000)
  await cache.load(all, 30_000)
  assert.equal(calls.length, 1)
  calls[0].reply({ items: [] })
  await first

  now = 29_999
  await cache.load(all, 30_000)
  assert.equal(calls.length, 1)
  assert.deepEqual(cache.read(all).data, { items: [] })

  now = 30_000
  const stale = cache.load(all, 30_000)
  assert.deepEqual(cache.read(all), { data: { items: [] }, error: '', fetching: true })
  calls[1].reply({ error: '记录暂不可用' }, 500)
  await stale
  assert.deepEqual(cache.read(all), { data: { items: [] }, error: '记录暂不可用', fetching: false })

  const refresh = cache.load(all)
  calls[2].reply({ items: ['更新后的记录'] })
  await refresh
  assert.deepEqual(cache.read(all).data, { items: ['更新后的记录'] })
})

test('invalidating a list drops inactive filter variants and supersedes an active fetch', async (t) => {
  const calls = mockRequests(t)
  const cache = new PageDataCache(() => assert.fail('unexpected 401'))
  const initial = [cache.load(all), cache.load(viewer)]
  calls[0].reply({ items: [1, 2] })
  calls[1].reply({ items: [2] })
  await Promise.all(initial)
  const unsubscribe = cache.subscribe(viewer, () => {})
  const old = cache.load(viewer)
  const refreshed = cache.invalidate(plays)
  assert.equal(calls[2].signal.aborted, true)
  assert.equal(calls[3].path, viewer)
  assert.equal(cache.read(all).data, undefined)
  assert.deepEqual(cache.read(viewer).data, { items: [2] })
  calls[3].reply({ items: [] })
  await refreshed
  calls[2].reply({ items: [2] })
  await old
  assert.deepEqual(cache.read(viewer).data, { items: [] })
  unsubscribe()
})

test('a saved settings patch retains the rest of the view and supersedes an older read', async (t) => {
  const calls = mockRequests(t)
  const cache = new PageDataCache(() => assert.fail('unexpected 401'))
  const path = '/api/admin/settings'
  const initial = cache.load(path)
  calls[0].reply({ libraryPosterSource: 'emby', apiKeySet: true })
  await initial

  const stale = cache.load(path)
  cache.patch(path, { libraryPosterSource: 'tmdb' })
  assert.equal(calls[1].signal.aborted, true)
  calls[1].reply({ libraryPosterSource: 'emby', apiKeySet: true })
  await stale
  assert.deepEqual(cache.read(path), {
    data: { libraryPosterSource: 'tmdb', apiKeySet: true }, fetching: false, error: '',
  })

  await cache.load(path, 30_000)
  assert.equal(calls.length, 2)
})

test('ending the session clears all data and cancels outstanding reads', async (t) => {
  const calls = mockRequests(t)
  const cache = new PageDataCache(() => assert.fail('unexpected 401'))
  const initial = cache.load(all)
  calls[0].reply({ items: [1] })
  await initial
  const pending = cache.load(viewer)
  cache.close()
  assert.equal(calls[1].signal.aborted, true)
  calls[1].reply({ items: [1] })
  await pending
  await cache.load(all)
  assert.equal(calls.length, 2)
  assert.equal(cache.read(all).data, undefined)
  assert.equal(cache.read(viewer).data, undefined)
})

for (const status of [401, 403]) {
  test(`does not serve old private data after HTTP ${status}`, async (t) => {
    const calls = mockRequests(t)
    const unauthorized = t.mock.fn()
    const cache = new PageDataCache(unauthorized)
    const initial = [cache.load(all), cache.load(viewer)]
    calls[0].reply({ items: [1] })
    calls[1].reply({ items: [1] })
    await Promise.all(initial)
    const denied = cache.load(all)
    calls[2].reply({ error: '无法访问' }, status)
    await denied
    assert.equal(cache.read(all).data, undefined)
    assert.equal(cache.read(viewer).data, undefined)
    assert.equal(unauthorized.mock.callCount(), status === 401 ? 1 : 0)
    if (status === 403) assert.equal(cache.read(all).error, '无法访问')
  })
}
