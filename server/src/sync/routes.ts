import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { Hono } from 'hono'
import {
  syncPullQuerySchema, syncPushRequestSchema, type SyncEntityType, type SyncMutation,
  type SyncPullResponse, type SyncPushRequest, type SyncPushResponse
} from '../../../src/shared/contracts/sync.js'
import { authenticate } from '../auth/accounts.js'
import { transaction } from '../db/schema.js'
import { ApiError, jsonBody, parse } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'

const maxBatchBytes = 30 * 1024 ** 2

type Stored = {
  revision: number
  sync_seq: number
  base_revision: number
  client_revision: number
  updated_at: number
  deleted_at: number | null
  payload_json: string
}

function titleOf(mutation: SyncMutation, remote: SyncMutation['payload']): string {
  for (const field of [mutation.payload.title, remote.title, mutation.payload.name, remote.name]) {
    if (typeof field === 'string' && field.trim()) return field.trim().slice(0, 160)
  }
  return mutation.entityId
}

function isReplay(stored: Stored, mutation: SyncMutation): boolean {
  return stored.base_revision === mutation.baseRevision && stored.client_revision === mutation.clientRevision &&
    stored.updated_at === mutation.updatedAt && stored.deleted_at === mutation.deletedAt &&
    isDeepStrictEqual(JSON.parse(stored.payload_json), mutation.payload)
}

function push(db: DatabaseSync, userId: string, input: SyncPushRequest, time: number): SyncPushResponse {
  const scope = [userId, input.vaultId]
  const find = db.prepare(`SELECT revision, sync_seq, base_revision, client_revision, updated_at,
    deleted_at, payload_json FROM sync_entities
    WHERE user_id = ? AND vault_id = ? AND entity_type = ? AND entity_id = ?`)
  const write = db.prepare(`INSERT INTO sync_entities (user_id, vault_id, entity_type, entity_id, revision,
    sync_seq, base_revision, client_revision, created_at, updated_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, vault_id, entity_type, entity_id) DO UPDATE SET
      revision = excluded.revision, sync_seq = excluded.sync_seq, base_revision = excluded.base_revision,
      client_revision = excluded.client_revision, updated_at = excluded.updated_at,
      deleted_at = excluded.deleted_at, payload_json = excluded.payload_json`)

  return transaction(db, () => {
    const counter = db.prepare('SELECT last_seq FROM sync_counters WHERE user_id = ? AND vault_id = ?').get(...scope)
    const cursor = Number(counter?.last_seq ?? 0)
    const result: SyncPushResponse = { cursor, applied: [], conflicts: [] }
    let conflictBytes = 0
    for (const mutation of input.mutations) {
      const { entityType, entityId, clientRevision, baseRevision, updatedAt, deletedAt, payload } = mutation
      const key = [...scope, entityType, entityId]
      const remote = find.get(...key) as Stored | undefined
      if (remote && isReplay(remote, mutation)) {
        // A lost acknowledgement must not increment the revision or move the cursor.
        result.applied.push({ entityType, entityId, revision: remote.revision, syncSeq: remote.sync_seq })
        continue
      }
      if (remote && remote.revision !== baseRevision) {
        conflictBytes += Buffer.byteLength(remote.payload_json)
        if (conflictBytes > maxBatchBytes) throw new ApiError(413, '冲突内容过多，请分批同步')
        const remotePayload: SyncMutation['payload'] = JSON.parse(remote.payload_json)
        result.conflicts.push({
          entityType, entityId, title: titleOf(mutation, remotePayload),
          baseRevision, localRevision: clientRevision, remoteRevision: remote.revision,
          localUpdatedAt: updatedAt, remoteUpdatedAt: remote.updated_at,
          localPayload: payload, remotePayload
        })
        continue
      }
      const revision = remote ? remote.revision + 1 : Math.max(1, clientRevision)
      if (!Number.isSafeInteger(revision)) throw new ApiError(400, '版本号超出范围')
      const syncSeq = ++result.cursor
      write.run(...key, revision, syncSeq, baseRevision, clientRevision, time, updatedAt, deletedAt, JSON.stringify(payload))
      result.applied.push({ entityType, entityId, revision, syncSeq })
    }
    if (result.cursor !== cursor) {
      db.prepare(`INSERT INTO sync_counters (user_id, vault_id, last_seq, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, vault_id) DO UPDATE SET
        last_seq = excluded.last_seq, updated_at = excluded.updated_at, revision = revision + 1`)
        .run(...scope, result.cursor, time, time)
    }
    return result
  })
}

export function syncRoutes(api: Hono<CloudEnv>, s: Services): void {
  api.post('/sync/push', async c => {
    const input = await jsonBody(c, syncPushRequestSchema, maxBatchBytes)
    const { userId } = authenticate(c, s)
    return c.json(push(s.db, userId, input, s.now()))
  })

  api.get('/sync/pull', c => {
    const query = c.req.query()
    const integer = (value?: string) => value === undefined ? undefined : /^\d+$/.test(value) ? Number(value) : NaN
    const { vaultId, since, limit } = parse(syncPullQuerySchema, {
      ...query, since: integer(query.since), limit: integer(query.limit)
    })
    const rows = s.db.prepare(`SELECT sync_seq, entity_type, entity_id, revision, updated_at, deleted_at, payload_json
      FROM sync_entities WHERE user_id = ? AND vault_id = ? AND sync_seq > ?
      ORDER BY sync_seq ASC LIMIT ?`).iterate(c.get('principal').userId, vaultId, since, limit + 1)
    const result: SyncPullResponse = { cursor: since, hasMore: false, changes: [] }
    let bytes = 0
    for (const row of rows) {
      const payload = String(row.payload_json)
      bytes += Buffer.byteLength(payload)
      if (result.changes.length === limit || (bytes > maxBatchBytes && result.changes.length > 0)) {
        result.hasMore = true
        break
      }
      result.cursor = Number(row.sync_seq)
      result.changes.push({
        syncSeq: result.cursor, entityType: row.entity_type as SyncEntityType, entityId: String(row.entity_id),
        revision: Number(row.revision), updatedAt: Number(row.updated_at), deletedAt: row.deleted_at as number | null,
        payload: JSON.parse(payload)
      })
    }
    return c.json(result)
  })
}
