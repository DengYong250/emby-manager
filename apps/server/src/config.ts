import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const PKG_ROOT = path.resolve(here, '..')
export const REPO_ROOT = path.resolve(PKG_ROOT, '../..')

function loadEnvFile(file: string) {
  if (!existsSync(file)) return
  const text = readFileSync(file, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!m) continue
    const key = m[1]
    if (process.env[key] !== undefined) continue
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    process.env[key] = v
  }
}

loadEnvFile(path.join(REPO_ROOT, '.env'))
loadEnvFile(path.join(PKG_ROOT, '.env'))

const env = process.env
const localPreview = process.argv.includes('--local-preview')

export const config = {
  localPreview,
  port: Number(env.PORT || 8989),
  host: localPreview ? '127.0.0.1' : env.HOST || '0.0.0.0',
  dataDir: env.DATA_DIR || path.join(PKG_ROOT, 'data'),
  embyBaseUrl: (env.EMBY_BASE_URL || 'http://127.0.0.1:8096').replace(/\/$/, ''),
  embyPublicUrl: (env.EMBY_PUBLIC_URL || '').trim(),
  embyApiKey: env.EMBY_API_KEY || '',
  embyTemplateUser: env.EMBY_TEMPLATE_USER || '',
  adminUser: (env.ADMIN_USER || 'dy').trim(),
  adminPassword: env.ADMIN_PASSWORD || '',
  tmdbToken: (env.TMDB_READ_TOKEN || '').trim(),
  tmdbApiKey: (env.TMDB_API_KEY || '').trim(),
  tmdbBase: (env.TMDB_API_BASE || 'https://api.tmdb.org/3/').trim(),
  panelSecret: env.PANEL_SECRET || 'dev-secret-change-me',
  publicUrl: (env.PANEL_PUBLIC_URL || 'http://127.0.0.1:8989').replace(/\/$/, ''),
  sessionDays: Number(env.SESSION_DAYS || 7),
  defaultInviteDays: Number(env.DEFAULT_INVITE_DAYS || 7),
  cookieSecure: env.COOKIE_SECURE === '1',
}

export function assertConfig() {
  const missing: string[] = []
  if (!config.embyApiKey) missing.push('EMBY_API_KEY')
  if (!config.adminPassword) missing.push('ADMIN_PASSWORD')
  if (!config.adminUser) missing.push('ADMIN_USER')
  if (config.panelSecret === 'dev-secret-change-me') console.warn('[config] PANEL_SECRET 未设置，使用默认值，仅适合本地调试')
  return missing
}