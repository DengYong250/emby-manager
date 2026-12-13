import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { config } from './config.js'

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS invites (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  code TEXT NOT NULL UNIQUE,',
  '  max_uses INTEGER NOT NULL DEFAULT 1,',
  '  used_count INTEGER NOT NULL DEFAULT 0,',
  '  expires_at TEXT,',
  '  note TEXT,',
  '  revoked_at TEXT,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\'))',
  ');',
  'CREATE TABLE IF NOT EXISTS panel_users (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  emby_user_id TEXT UNIQUE,',
  '  name TEXT NOT NULL,',
  '  role TEXT NOT NULL DEFAULT \'member\',',
  '  invite_code TEXT,',
  '  invite_note TEXT,',
  '  expires_at TEXT,',
  '  disabled INTEGER NOT NULL DEFAULT 0,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\')),',
  '  last_seen_at TEXT',
  ');',
  'CREATE TABLE IF NOT EXISTS panel_avatars (',
  '  owner_id INTEGER PRIMARY KEY,',
  '  member_id INTEGER UNIQUE REFERENCES panel_users(id) ON DELETE CASCADE,',
  '  preset TEXT,',
  '  image_id TEXT UNIQUE,',
  '  png BLOB,',
  '  CHECK (owner_id = COALESCE(member_id, 0)),',
  '  CHECK ((preset IS NOT NULL AND image_id IS NULL AND png IS NULL) OR',
  '         (preset IS NULL AND image_id IS NOT NULL AND png IS NOT NULL))',
  ');',
  'CREATE TABLE IF NOT EXISTS sessions (',
  '  id TEXT PRIMARY KEY,',
  '  user_id INTEGER,',
  '  role TEXT NOT NULL,',
  '  expires_at TEXT NOT NULL,',
  '  ip TEXT,',
  '  ua TEXT,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\'))',
  ');',
  'CREATE TABLE IF NOT EXISTS play_records (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  emby_user_id TEXT NOT NULL,',
  '  user_name TEXT,',
  '  item_id TEXT,',
  '  item_name TEXT,',
  '  item_type TEXT,',
  '  series_name TEXT,',
  '  series_id TEXT,',
  '  work_key TEXT,',
  '  season INTEGER,',
  '  episode INTEGER,',
  '  started_at TEXT NOT NULL,',
  '  ended_at TEXT,',
  '  deleted_at TEXT,',
  '  duration_sec INTEGER DEFAULT 0,',
  '  position_sec INTEGER DEFAULT 0,',
  '  method TEXT,',
  '  device TEXT,',
  '  client TEXT,',
  '  ip TEXT,',
  '  session_id TEXT',
  ');',
  'CREATE INDEX IF NOT EXISTS idx_play_user ON play_records(emby_user_id, started_at DESC);',
  'CREATE TABLE IF NOT EXISTS watch_marks (',
  '  emby_user_id TEXT NOT NULL,',
  '  item_key TEXT NOT NULL,',
  '  status TEXT NOT NULL,',
  '  updated_at TEXT NOT NULL DEFAULT (datetime(\'now\')),',
  '  PRIMARY KEY (emby_user_id, item_key)',
  ');',
  'CREATE TABLE IF NOT EXISTS media_requests (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  user_id INTEGER,',
  '  user_name TEXT,',
  '  title TEXT NOT NULL,',
  '  year TEXT,',
  '  link TEXT,',
  '  note TEXT,',
  '  status TEXT NOT NULL DEFAULT \'pending\',',
  '  admin_note TEXT,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\')),',
  '  updated_at TEXT',
  ');',
  'CREATE TABLE IF NOT EXISTS media_request_supporters (',
  '  request_id INTEGER NOT NULL,',
  '  actor TEXT NOT NULL,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\')),',
  '  PRIMARY KEY (request_id, actor)',
  ');',
  'CREATE TABLE IF NOT EXISTS media_request_nudges (',
  '  request_id INTEGER NOT NULL,',
  '  actor TEXT NOT NULL,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\')),',
  '  PRIMARY KEY (request_id, actor)',
  ');',
  'CREATE TABLE IF NOT EXISTS media_request_events (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  request_id INTEGER NOT NULL,',
  '  kind TEXT NOT NULL,',
  '  status TEXT,',
  '  message TEXT,',
  '  actor TEXT,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\'))',
  ');',
  'CREATE INDEX IF NOT EXISTS idx_req_events ON media_request_events(request_id, id DESC);',
  'CREATE TABLE IF NOT EXISTS settings (',
  '  key TEXT PRIMARY KEY,',
  '  value TEXT',
  ');',
  'CREATE TABLE IF NOT EXISTS audit_log (',
  '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
  '  actor TEXT,',
  '  action TEXT NOT NULL,',
  '  target TEXT,',
  '  detail TEXT,',
  '  created_at TEXT NOT NULL DEFAULT (datetime(\'now\'))',
  ');',
].join('\n')

const dbPath = path.join(config.dataDir, 'panel.db')
if (config.localPreview) {
  if (!existsSync(dbPath)) throw new Error('本地预览找不到原项目的数据库，请检查 DATA_DIR')
} else {
  mkdirSync(config.dataDir, { recursive: true })
}
export const db = new DatabaseSync(dbPath, { readOnly: config.localPreview })
if (!config.localPreview) initializeSchema()

export function writeTransaction(write: () => void): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    write()
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

// SQLite 的 ADD COLUMN 不支持 IF NOT EXISTS。
function ensureColumn(table: string, column: string, decl: string): boolean {
  const cols = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string }>
  if (cols.some((c) => c.name === column)) return false
  db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + decl)
  return true
}
function initializeSchema() {
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(SCHEMA)
  ensureColumn('play_records', 'series_id', 'TEXT')
  ensureColumn('play_records', 'deleted_at', 'TEXT')
  ensureColumn('play_records', 'work_key', 'TEXT')
  ensureColumn('media_requests', 'catalog_key', 'TEXT')
  ensureColumn('media_requests', 'original', 'TEXT')
  ensureColumn('media_requests', 'kind', 'TEXT')
  ensureColumn('media_requests', 'poster', 'TEXT')
  ensureColumn('media_requests', 'version', 'INTEGER NOT NULL DEFAULT 1')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_media_catalog ON media_requests(catalog_key) WHERE catalog_key IS NOT NULL')

  // 升级时只回填一次，且不把后来重用同一码的备注归到旧用户上。
  writeTransaction(() => {
    if (!ensureColumn('panel_users', 'invite_note', 'TEXT')) return
    db.exec(`
      UPDATE panel_users
      SET invite_note = NULLIF(TRIM(invites.note), '')
      FROM invites
      WHERE invites.code = panel_users.invite_code AND invites.note IS NOT NULL
        AND julianday(invites.created_at) <= julianday(panel_users.created_at)
    `)
  })
}

export function audit(actor: string, action: string, target: string, detail: unknown) {
  if (config.localPreview) return
  db.prepare('INSERT INTO audit_log (actor, action, target, detail) VALUES (?, ?, ?, ?)').run(
    actor, action, target, typeof detail === 'string' ? detail : JSON.stringify(detail ?? null),
  )
}

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function setSetting(key: string, value: string) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}