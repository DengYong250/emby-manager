// This runs in the viewer's browser, never through the panel API.
export async function measureEmbyLatency(address: string, signal: AbortSignal): Promise<number> {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    throw new Error('视频地址无效，请检查 Emby 设置。')
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请使用不含账号、查询参数或片段的 Emby 视频地址。')
  }
  const basePath = url.pathname.replace(/\/+$/, '')
  url.pathname = basePath + (/\/emby$/i.test(basePath) ? '' : '/emby') + '/System/Info/Public'

  const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  const times: number[] = []
  for (let i = 0; i < 3; i++) {
    url.searchParams.set('_latency', `${nonce}-${i}`)
    const start = performance.now()
    let response: Response
    try {
      response = await fetch(url, {
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      })
    } catch {
      if (globalThis.location?.protocol === 'https:' && url.protocol === 'http:') {
        throw new Error('HTTPS 面板可能无法访问 HTTP 视频地址，请改用 HTTPS。')
      }
      throw new Error('无法直连 Emby，请检查视频地址、HTTPS 或跨域设置。')
    }
    if (!response.ok) throw new Error(`Emby 测试接口返回 HTTP ${response.status}，请检查视频地址。`)
    const info: { Id?: unknown; Version?: unknown } | null = await response.json().catch(() => null)
    if (typeof info?.Id !== 'string' || !info.Id || typeof info.Version !== 'string' || !info.Version) {
      throw new Error('未收到有效的 Emby 响应，请检查视频地址。')
    }
    times.push(performance.now() - start)
  }
  return Math.max(1, Math.round(times.sort((a, b) => a - b)[1]))
}
