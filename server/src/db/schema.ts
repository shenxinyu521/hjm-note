import { randomUUIDv7 } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ServerConfig } from '../config.js'

// Composite protocol keys stay unique independently of the internal UUID.
const metadata = `
  id TEXT NOT NULL UNIQUE DEFAULT (uuidv7()),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)`

const schema = `
  CREATE TABLE users (
    ${metadata},
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user','admin')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','banned')),
    storage_quota_bytes INTEGER NOT NULL CHECK (storage_quota_bytes >= 0),
    ai_daily_quota INTEGER NOT NULL CHECK (ai_daily_quota >= 0),
    last_active_at INTEGER,
    PRIMARY KEY (id)
  ) STRICT;

  CREATE TABLE devices (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    platform TEXT NOT NULL CHECK (platform IN ('darwin','win32','linux','web')),
    refresh_token_hash TEXT NOT NULL UNIQUE,
    revoked_at INTEGER,
    last_seen_at INTEGER NOT NULL,
    PRIMARY KEY (id)
  ) STRICT;
  CREATE INDEX devices_by_user ON devices(user_id, revoked_at, last_seen_at);

  CREATE TABLE sync_entities (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    vault_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    sync_seq INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    base_revision INTEGER NOT NULL,
    client_revision INTEGER NOT NULL,
    PRIMARY KEY (user_id, vault_id, entity_type, entity_id)
  ) STRICT;
  CREATE UNIQUE INDEX sync_pull ON sync_entities(user_id, vault_id, sync_seq);

  CREATE TABLE sync_counters (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    vault_id TEXT NOT NULL,
    last_seq INTEGER NOT NULL,
    PRIMARY KEY (user_id, vault_id)
  ) STRICT;

  CREATE TABLE blobs (
    ${metadata},
    sha256 TEXT PRIMARY KEY,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    mime_type TEXT NOT NULL
  ) STRICT;

  CREATE TABLE user_assets (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    sha256 TEXT NOT NULL REFERENCES blobs(sha256),
    filename TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    mime_type TEXT NOT NULL,
    PRIMARY KEY (user_id, sha256)
  ) STRICT;
  CREATE INDEX asset_owners ON user_assets(sha256);

  CREATE TABLE invite_codes (
    ${metadata},
    code TEXT PRIMARY KEY,
    created_by TEXT NOT NULL REFERENCES users(id),
    max_uses INTEGER NOT NULL,
    used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count BETWEEN 0 AND max_uses),
    expires_at INTEGER,
    revoked_at INTEGER
  ) STRICT;

  CREATE TABLE runtime_config (
    ${metadata},
    singleton INTEGER PRIMARY KEY DEFAULT 1 CHECK (singleton = 1),
    registration_mode TEXT NOT NULL CHECK (registration_mode IN ('open','invite_only','closed')),
    default_storage_quota_bytes INTEGER NOT NULL,
    max_asset_size_bytes INTEGER NOT NULL,
    ai_proxy_enabled INTEGER NOT NULL CHECK (ai_proxy_enabled IN (0,1)),
    ai_upstream_base_url TEXT NOT NULL,
    ai_upstream_model TEXT NOT NULL,
    ai_key_encrypted TEXT NOT NULL,
    ai_default_daily_quota INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE ai_usage_daily (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    day_key TEXT NOT NULL,
    request_count INTEGER NOT NULL CHECK (request_count >= 0),
    PRIMARY KEY (user_id, day_key)
  ) STRICT;
  CREATE INDEX usage_by_day ON ai_usage_daily(day_key);

  CREATE TABLE audit_logs (
    ${metadata},
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    detail TEXT NOT NULL,
    PRIMARY KEY (id)
  ) STRICT;
  CREATE INDEX recent_audit ON audit_logs(created_at DESC);
  PRAGMA user_version = 1;
`

/** No asynchronous work while the single writer lock is held. */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export function openDatabase(config: ServerConfig, now: number): DatabaseSync {
  for (const subdir of ['blobs', 'backups']) {
    mkdirSync(join(config.dataDir, subdir), { recursive: true, mode: 0o700 })
  }
  const db = new DatabaseSync(join(config.dataDir, 'cloud.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    db.function('uuidv7', () => randomUUIDv7())
    transaction(db, () => {
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 0) db.exec(schema)
      else if (version !== 1) throw new Error('无法打开不兼容的 cloud.db 版本')
      const promote = db.prepare(`UPDATE users SET role = 'admin', updated_at = ?, revision = revision + 1
        WHERE email = ? AND role <> 'admin' AND deleted_at IS NULL`)
      for (const email of config.adminEmails) promote.run(now, email)
    })
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
