import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { config } from './config.js'
import { getSetting, setSetting } from './db.js'

const USER_KEY = 'admin_user'
const HASH_KEY = 'admin_password_hash'

/** scrypt 哈希，格式：scrypt$saltHex$hashHex */
export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 64)
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex')
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const salt = Buffer.from(parts[1] ?? '', 'hex')
  const expected = Buffer.from(parts[2] ?? '', 'hex')
  if (salt.length === 0 || expected.length === 0) return false
  const actual = scryptSync(password, salt, expected.length)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** 面板管理员账号：优先数据库（面板里初始化的），否则回落到 .env 的 ADMIN_USER */
export function adminUsername(): string {
  return getSetting(USER_KEY) || config.adminUser
}

/** 已经初始化过（库里存了密码），或者老部署还在用 .env 的 ADMIN_PASSWORD */
export function setupDone(): boolean {
  return Boolean(getSetting(HASH_KEY) || config.adminPassword)
}

export function saveAdminCredentials(username: string, password: string): void {
  setSetting(USER_KEY, username)
  setSetting(HASH_KEY, hashPassword(password))
}

export function verifyAdmin(username: string, password: string): boolean {
  if (username.toLowerCase() !== adminUsername().toLowerCase()) return false
  const stored = getSetting(HASH_KEY)
  if (stored) return verifyPassword(password, stored)
  // 兼容老部署：还没在面板里初始化时，认 .env 里的明文密码
  return Boolean(config.adminPassword) && password === config.adminPassword
}
