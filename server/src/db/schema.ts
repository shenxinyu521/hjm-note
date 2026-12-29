import { randomUUIDv7 } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { InitialConfig, ServerConfig } from '../config.js'

// Composite protocol keys stay unique independently of the internal UUID.
const metadata = `
  id TEXT NOT NULL UNIQUE DEFAULT (uuidv7()),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)`

export const CREDIT_MICROS_PER_UNIT = 1_000_000
export function toMicros(amount: number): number {
  return Math.max(0, Math.round(amount * CREDIT_MICROS_PER_UNIT))
}
export function fromMicros(micros: number): number {
  return Number((micros / CREDIT_MICROS_PER_UNIT).toFixed(6))
}

// Keep fresh installs and individual ALTERs on exactly the same column definitions.
const meteringColumns = {
  users: [
    'ai_daily_token_quota INTEGER NOT NULL DEFAULT 100000 CHECK (ai_daily_token_quota >= 0)',
    'ai_bonus_tokens INTEGER NOT NULL DEFAULT 0 CHECK (ai_bonus_tokens >= 0)',
    'ai_unlimited INTEGER NOT NULL DEFAULT 0 CHECK (ai_unlimited IN (0, 1))',
    'ai_credit_balance_micros INTEGER NOT NULL DEFAULT 5000000 CHECK (ai_credit_balance_micros >= 0)',
    'ai_credit_spent_micros INTEGER NOT NULL DEFAULT 0 CHECK (ai_credit_spent_micros >= 0)'
  ],
  runtime_config: [
    'ai_default_daily_token_quota INTEGER NOT NULL DEFAULT 100000',
    'ai_output_token_weight REAL NOT NULL DEFAULT 1.0',
    'ai_input_price_per_million_cny REAL NOT NULL DEFAULT 2.0',
    'ai_cache_hit_price_per_million REAL NOT NULL DEFAULT 0.04',
    'ai_output_price_per_million_cny REAL NOT NULL DEFAULT 8.0',
    'ai_max_steps_per_run INTEGER NOT NULL DEFAULT 12',
    "ai_billing_currency TEXT NOT NULL DEFAULT 'CNY' CHECK (ai_billing_currency IN ('CNY','USD'))",
    'ai_default_credit_balance_micros INTEGER NOT NULL DEFAULT 5000000 CHECK (ai_default_credit_balance_micros >= 0)',
    "ai_providers_json TEXT NOT NULL DEFAULT '[]'",
    "ai_models_json TEXT NOT NULL DEFAULT '[]'"
  ],
  ai_usage_daily: [
    'input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0)',
    'cached_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cached_input_tokens >= 0)',
    'output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0)',
    'billed_tokens INTEGER NOT NULL DEFAULT 0 CHECK (billed_tokens >= 0)',
    'bonus_tokens_spent INTEGER NOT NULL DEFAULT 0 CHECK (bonus_tokens_spent >= 0)',
    'estimated_cost_cny REAL NOT NULL DEFAULT 0 CHECK (estimated_cost_cny >= 0)'
  ]
}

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
    ${meteringColumns.users.join(',\n    ')},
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
    ai_default_daily_quota INTEGER NOT NULL,
    ${meteringColumns.runtime_config.join(',\n    ')}
  ) STRICT;

  CREATE TABLE ai_usage_daily (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    day_key TEXT NOT NULL,
    request_count INTEGER NOT NULL CHECK (request_count >= 0),
    ${meteringColumns.ai_usage_daily.join(',\n    ')},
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
`

const ledgerSchema = `
  CREATE TABLE IF NOT EXISTS ai_usage_ledger (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    day_key TEXT NOT NULL,
    run_id TEXT,
    step_index INTEGER NOT NULL DEFAULT 0,
    model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
    cached_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cached_input_tokens >= 0),
    output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
    billed_tokens INTEGER NOT NULL CHECK (billed_tokens >= 0),
    bonus_tokens_spent INTEGER NOT NULL CHECK (bonus_tokens_spent >= 0),
    estimated_cost_cny REAL NOT NULL CHECK (estimated_cost_cny >= 0),
    estimated INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)),
    PRIMARY KEY (id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS ai_ledger_by_user_day ON ai_usage_ledger(user_id, day_key, created_at);
  CREATE INDEX IF NOT EXISTS ai_ledger_by_run ON ai_usage_ledger(user_id, run_id);
`

const communitySchema = `
  CREATE TABLE IF NOT EXISTS feedback_tickets (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    category TEXT NOT NULL CHECK (category IN ('bug','feature','ux','other')),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
    client_version TEXT,
    os_info TEXT,
    admin_reply TEXT,
    replied_by TEXT,
    replied_at INTEGER,
    PRIMARY KEY (id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS feedback_by_user ON feedback_tickets(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS feedback_by_status ON feedback_tickets(status, updated_at DESC);

  CREATE TABLE IF NOT EXISTS feedback_attachments (
    ${metadata},
    ticket_id TEXT NOT NULL REFERENCES feedback_tickets(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    storage_name TEXT NOT NULL UNIQUE,
    PRIMARY KEY (id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS feedback_attachments_by_ticket ON feedback_attachments(ticket_id);

  CREATE TABLE IF NOT EXISTS notifications (
    ${metadata},
    scope TEXT NOT NULL CHECK (scope IN ('broadcast','user')),
    target_user_id TEXT REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('announcement','release','feedback_reply','billing','system')),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    action_type TEXT NOT NULL DEFAULT 'none'
      CHECK (action_type IN ('none','open_update','open_feedback','open_ai_settings','open_url')),
    action_payload TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','recalled')),
    expires_at INTEGER,
    created_by TEXT,
    PRIMARY KEY (id),
    CHECK ((scope = 'user') = (target_user_id IS NOT NULL))
  ) STRICT;
  CREATE INDEX IF NOT EXISTS notifications_active ON notifications(scope, status, created_at DESC);
  CREATE INDEX IF NOT EXISTS notifications_by_user ON notifications(target_user_id, status, created_at DESC);

  CREATE TABLE IF NOT EXISTS notification_reads (
    ${metadata},
    user_id TEXT NOT NULL REFERENCES users(id),
    notification_id TEXT NOT NULL REFERENCES notifications(id),
    read_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, notification_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS notification_reads_by_notification ON notification_reads(notification_id)
    WHERE deleted_at IS NULL;
`

function addMissingColumns(db: DatabaseSync, initial: InitialConfig): void {
  // Only seed settings that didn't exist yet. Saved settings always win on restart.
  const defaults: Record<string, number | string> = {
    ai_default_daily_token_quota: initial.aiDefaultDailyTokenQuota,
    ai_output_token_weight: initial.aiOutputTokenWeight,
    ai_input_price_per_million_cny: initial.aiInputPricePerMillionCny,
    ai_cache_hit_price_per_million: initial.aiCacheHitPricePerMillion,
    ai_output_price_per_million_cny: initial.aiOutputPricePerMillionCny,
    ai_max_steps_per_run: initial.aiMaxStepsPerRun,
    ai_billing_currency: initial.aiBillingCurrency,
    ai_default_credit_balance_micros: toMicros(initial.aiDefaultCreditBalance)
  }
  const tables: Record<string, string[]> = {
    ...meteringColumns,
    ai_usage_ledger: [
      'cached_input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cached_input_tokens >= 0)'
    ]
  }
  for (const [table, definitions] of Object.entries(tables)) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all()
    if (!info.length) continue
    const existing = new Set(info.map(row => row.name))
    for (const definition of definitions) {
      const name = definition.split(' ', 1)[0]!
      if (existing.has(name)) continue
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`)
      if (table === 'runtime_config' && name in defaults) {
        db.prepare(`UPDATE runtime_config SET ${name} = ? WHERE singleton = 1`).run(defaults[name]!)
      }
      if (table === 'users' && name === 'ai_credit_balance_micros') {
        db.prepare('UPDATE users SET ai_credit_balance_micros = ?').run(toMicros(initial.aiDefaultCreditBalance))
      }
    }
  }
}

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

// A pre-v4 restore with v5 tables needs a v4-compatible repair first.
// Tag that mixed layout only in an unused application_id. It survives restarts
// until community services finish the migration, even if someone edits user_version.
const restoredV4 = 0x484a4d34 // HJM4

function migrateCommunity(db: DatabaseSync): void {
  const deviceColumns = db.prepare('PRAGMA table_info(devices)').all()
  if (!deviceColumns.some(column => String(column.name).toLowerCase() === 'app_version')) {
    db.exec('ALTER TABLE devices ADD COLUMN app_version TEXT')
  }
  db.exec(communitySchema)
  if (db.prepare('PRAGMA user_version').get()?.user_version !== 5) db.exec('PRAGMA user_version = 5')
}

export function enableCommunity(db: DatabaseSync): void {
  if (db.prepare('PRAGMA user_version').get()?.user_version !== 4) return
  transaction(db, () => {
    migrateCommunity(db)
    if (db.prepare('PRAGMA application_id').get()?.application_id === restoredV4) db.exec('PRAGMA application_id = 0')
  })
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
      else if (version === 1 || version === 2 || version === 3 || version === 4 || version === 5) {
        db.exec(ledgerSchema)
        addMissingColumns(db, config.initial)
      }
      else throw new Error('无法打开不兼容的 cloud.db 版本')
      db.exec(ledgerSchema)
      const appId = db.prepare('PRAGMA application_id').get()?.application_id
      const restored = version > 0 && version < 4 && appId === 0 &&
        db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'feedback_tickets'").get()
      if (restored || appId === restoredV4) {
        if (version === 5) throw new Error('无法打开不兼容的 cloud.db 版本')
        if (restored) db.exec(`PRAGMA application_id = ${restoredV4}`)
        if (version !== 4) db.exec('PRAGMA user_version = 4')
      } else {
        migrateCommunity(db)
      }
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
