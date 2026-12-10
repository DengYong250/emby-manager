// Run with: node --import tsx --test scripts/emby-latency.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measureEmbyLatency } from '../apps/web/src/embyLatency.ts'

const address = 'https://video.example.test'
const info = { Id: 'demo', Version: '4.9.0.0' }

for (const [suffix, path] of [
  ['', '/emby/System/Info/Public'],
  ['/media/', '/media/emby/System/Info/Public'],
  ['/media/emby/', '/media/emby/System/Info/Public'],
]) {
  test(`measures three direct uncached responses for ${suffix || '/'}`, async (t) => {
    const timestamps = [0, 500, 600, 620, 700, 805]
    t.mock.method(performance, 'now', () => timestamps.shift())
    const calls = []
    const signal = new AbortController().signal
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      calls.push({ url: new URL(url), init })
      return Response.json(info)
    })

    assert.equal(await measureEmbyLatency(address + suffix, signal), 105, 'median, not the first or average sample')
    assert.equal(calls.length, 3)
    assert.equal(new Set(calls.map(({ url }) => url.searchParams.get('_latency'))).size, 3)
    for (const { url, init } of calls) {
      assert.equal(url.origin, address)
      assert.equal(url.pathname, path)
      assert.deepEqual([...url.searchParams.keys()], ['_latency'])
      assert.deepEqual(init, {
        mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal,
      })
    }
  })
}

test('does not accept failed HTTP requests or a proxy landing page as Emby', async (t) => {
  const signal = new AbortController().signal
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('Forbidden', { status: 403 }))
  await assert.rejects(measureEmbyLatency(address, signal), /HTTP 403/)
  fetch.mock.mockImplementation(async () => new Response('<html>Proxy</html>'))
  await assert.rejects(measureEmbyLatency(address, signal), /未收到有效的 Emby 响应/)
  fetch.mock.mockImplementation(async () => Response.json({ Id: 'not-a-server' }))
  await assert.rejects(measureEmbyLatency(address, signal), /未收到有效的 Emby 响应/)
  fetch.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(measureEmbyLatency(address, signal), /无法直连 Emby/)
  assert.equal(fetch.mock.callCount(), 4, 'stop sampling on the first failure')
})

test('rejects non-HTTP addresses and embedded credentials before calling fetch', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(info))
  const signal = new AbortController().signal
  for (const url of ['/emby', 'ftp://video.example.test', 'https://user:pass@video.example.test', address + '?api_key=key', address + '#web']) {
    await assert.rejects(measureEmbyLatency(url, signal), /视频地址/)
  }
  assert.equal(fetch.mock.callCount(), 0)
})
