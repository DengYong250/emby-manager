CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  note TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS panel_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  emby_user_id TEXT UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  invite_code TEXT,
  invite_note TEXT,
  expires_at TEXT,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);
CREATE TABLE IF NOT EXISTS panel_avatars (
  owner_id INTEGER PRIMARY KEY,
  member_id INTEGER UNIQUE REFERENCES panel_users(id) ON DELETE CASCADE,
  preset TEXT,
  image_id TEXT UNIQUE,
  png BLOB,
  CHECK (owner_id = COALESCE(member_id, 0)),
  CHECK ((preset IS NOT NULL AND image_id IS NULL AND png IS NULL) OR
         (preset IS NULL AND image_id IS NOT NULL AND png IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER,
  role TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  ua TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS play_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  emby_user_id TEXT NOT NULL,
  user_name TEXT,
  item_id TEXT,
  item_name TEXT,
  item_type TEXT,
  series_name TEXT,
  series_id TEXT,
  work_key TEXT,
  season INTEGER,
  episode INTEGER,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  deleted_at TEXT,
  duration_sec INTEGER DEFAULT 0,
  position_sec INTEGER DEFAULT 0,
  method TEXT,
  device TEXT,
  client TEXT,
  ip TEXT,
  session_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_play_user ON play_records(emby_user_id, started_at DESC);
CREATE TABLE IF NOT EXISTS watch_marks (
  emby_user_id TEXT NOT NULL,
  item_key TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (emby_user_id, item_key)
);
CREATE TABLE IF NOT EXISTS media_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  user_name TEXT,
  title TEXT NOT NULL,
  year TEXT,
  link TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS media_request_supporters (
  request_id INTEGER NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (request_id, actor)
);
CREATE TABLE IF NOT EXISTS media_request_nudges (
  request_id INTEGER NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (request_id, actor)
);
CREATE TABLE IF NOT EXISTS media_request_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  status TEXT,
  message TEXT,
  actor TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_req_events ON media_request_events(request_id, id DESC);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
