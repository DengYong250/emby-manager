// Local verification: serve the built app while preventing Emby mutations.
process.env.HOST = '127.0.0.1'
process.env.PORT = '8989'
const { config } = await import('../apps/server/dist/config.js')
const embyOrigin = new URL(config.embyBaseUrl).origin
const originalFetch = globalThis.fetch
 globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase()
  const login = url.pathname.endsWith('/Users/AuthenticateByName')
  if (url.origin === embyOrigin && !['GET', 'HEAD'].includes(method) && !login) {
    throw new Error('Local preview blocks Emby mutations: ' + method + ' ' + url.pathname)
  }
  return originalFetch(input, init)
}
await import('../apps/server/dist/index.js')
