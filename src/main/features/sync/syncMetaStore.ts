import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  DEFAULT_CLOUD_SERVER_URL, type CloudDevice, type CloudUserProfile,
  type SyncConflictRecord, type SyncEntityType
} from '../../../shared/contracts/sync'
import { Connection } from '../../db/connection'
import { directory, stat } from '../desktop/extensionFiles'
import { conflictSchema, deviceSchema, profileSchema, serverAddress } from './cloudClient'

const conflictRecord = conflictSchema.extend({
  id: z.uuidv7(), detectedAt: z.int().nonnegative(), localPreviewText: z.string(), remotePreviewText: z.string()
})

export interface EntityState {
  syncedRevision: number
  syncedHash: string
}

export interface SyncAccount {
  serverUrl: string
  user: CloudUserProfile | null
  device: CloudDevice | null
}

export function entityKey(type: SyncEntityType, id: string) { return type + ':' + id }

const schema = `
  CREATE TABLE IF NOT EXISTS account (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), server_url TEXT NOT NULL, user_json TEXT, device_json TEXT
  );
  CREATE TABLE IF NOT EXISTS checkpoints (
    scope TEXT PRIMARY KEY, cursor INTEGER NOT NULL DEFAULT 0, last_synced_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS entity_sync_state (
    scope TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
    synced_revision INTEGER NOT NULL, synced_hash TEXT NOT NULL,
    PRIMARY KEY(scope, entity_type, entity_id)
  );
  CREATE TABLE IF NOT EXISTS sync_conflicts (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
    detected_at INTEGER NOT NULL, record_json TEXT NOT NULL, UNIQUE(scope, entity_type, entity_id)
  );
  CREATE TABLE IF NOT EXISTS synced_assets (
    scope TEXT NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY(scope, sha256)
  );`

/** One WAL sidecar per local vault. Re-login resumes only the same server/user/vault tuple. */
export class SyncMetaStore {
  private readonly db: Connection
  private scope = ''

  constructor(vaultRoot: string, private readonly vaultId: string) {
    const path = join(directory(vaultRoot, '.hjmnote'), 'sync-meta.db')
    for (const suffix of ['', '-shm', '-wal', '-journal']) {
      const file = stat(path + suffix)
      if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('同步状态文件路径无效')
    }
    if (!stat(path)) writeFileSync(path, '', { flag: 'wx', mode: 0o600 })
    this.db = new Connection(path)
    try {
      this.db.transaction(() => this.db.exec(schema))
      this.selectScope(this.account)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private selectScope(account: SyncAccount) {
    this.scope = JSON.stringify([account.serverUrl, account.user?.id ?? null, this.vaultId])
  }

  get account(): SyncAccount {
    const row = this.db.get<{ server_url: string; user_json: string | null; device_json: string | null }>(
      'SELECT * FROM account WHERE singleton=1')
    return {
      serverUrl: serverAddress(row?.server_url ?? DEFAULT_CLOUD_SERVER_URL),
      user: row?.user_json ? profileSchema.parse(JSON.parse(row.user_json)) : null,
      device: row?.device_json ? deviceSchema.parse(JSON.parse(row.device_json)) : null
    }
  }

  saveAccount(account: SyncAccount) {
    const { serverUrl, user, device } = account
    this.db.run('INSERT OR REPLACE INTO account VALUES (1, ?, ?, ?)', serverAddress(serverUrl),
      user && JSON.stringify(profileSchema.parse(user)), device && JSON.stringify(deviceSchema.parse(device)))
    this.selectScope(account)
  }

  get checkpoint() {
    return this.db.get<{ cursor: number; lastSyncedAt: number | null }>(
      'SELECT cursor, last_synced_at AS lastSyncedAt FROM checkpoints WHERE scope=?', this.scope)
      ?? { cursor: 0, lastSyncedAt: null }
  }

  completePull(cursor: number, now: number) {
    this.db.run(`INSERT INTO checkpoints VALUES (?, ?, ?) ON CONFLICT(scope)
      DO UPDATE SET cursor=excluded.cursor, last_synced_at=excluded.last_synced_at`, this.scope, cursor, now)
  }

  states() {
    const rows = this.db.all<EntityState & { type: SyncEntityType; id: string }>(`SELECT entity_type AS type,
      entity_id AS id, synced_revision AS syncedRevision, synced_hash AS syncedHash
      FROM entity_sync_state WHERE scope=?`, this.scope)
    return new Map(rows.map(row => [entityKey(row.type, row.id), row]))
  }

  state(type: SyncEntityType, id: string) {
    return this.db.get<EntityState>(`SELECT synced_revision AS syncedRevision, synced_hash AS syncedHash
      FROM entity_sync_state WHERE scope=? AND entity_type=? AND entity_id=?`, this.scope, type, id)
  }

  acknowledge(type: SyncEntityType, id: string, revision: number, hash: string) {
    this.db.run(`INSERT INTO entity_sync_state VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(scope, entity_type, entity_id) DO UPDATE SET
      synced_revision=excluded.synced_revision, synced_hash=excluded.synced_hash`,
    this.scope, type, id, revision, hash)
  }

  confirmedAssets() {
    return new Set(this.db.all<{ sha256: string }>(
      'SELECT sha256 FROM synced_assets WHERE scope=?', this.scope).map(row => row.sha256))
  }

  confirmAsset(hash: string) {
    this.db.run('INSERT OR IGNORE INTO synced_assets VALUES (?, ?)', this.scope, hash)
  }

  get conflictCount() {
    return this.db.get<{ n: number }>('SELECT count(*) AS n FROM sync_conflicts WHERE scope=?', this.scope)!.n
  }

  conflictKeys() {
    return new Set(this.db.all<{ type: SyncEntityType; id: string }>(
      'SELECT entity_type AS type, entity_id AS id FROM sync_conflicts WHERE scope=?', this.scope)
      .map(row => entityKey(row.type, row.id)))
  }

  listConflicts(): SyncConflictRecord[] {
    return this.db.all<{ record_json: string }>(
      'SELECT record_json FROM sync_conflicts WHERE scope=? ORDER BY detected_at, id', this.scope)
      .map(row => conflictRecord.parse(JSON.parse(row.record_json)))
  }

  saveConflict(record: SyncConflictRecord) {
    this.db.run(`INSERT INTO sync_conflicts VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(scope, entity_type, entity_id) DO UPDATE SET
      id=excluded.id, detected_at=excluded.detected_at, record_json=excluded.record_json`,
    record.id, this.scope, record.entityType, record.entityId, record.detectedAt, JSON.stringify(record))
  }

  removeConflict(type: SyncEntityType, id: string) {
    this.db.run('DELETE FROM sync_conflicts WHERE scope=? AND entity_type=? AND entity_id=?', this.scope, type, id)
  }

  transaction<T>(operation: () => T) { return this.db.transaction(operation) }
  close() { this.db.close() }
}
