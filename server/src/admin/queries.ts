import { statfsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { userStatuses, type AdminOverviewStats, type AdminUserRow } from '../../../src/shared/contracts/sync.js'
import { profileColumns } from '../auth/accounts.js'
import { dayKey, dayMs } from '../db/runtime.js'
import type { Services } from '../services.js'

export function overview(s: Services): AdminOverviewStats {
  const time = s.now()
  const dir = s.config.dataDir
  const stats = s.db.prepare(`SELECT count(*) AS totalUsers,
    count(*) FILTER (WHERE status = 'active' AND last_active_at >= ?) AS activeUsers7d,
    count(*) FILTER (WHERE status = 'banned') AS bannedUsers,
    (SELECT count(*) FROM devices WHERE revoked_at IS NULL) AS totalDevices,
    (SELECT count(*) FROM sync_entities WHERE deleted_at IS NULL) AS totalSyncedEntities,
    (SELECT count(*) FROM user_assets) AS totalAssetsCount,
    COALESCE((SELECT sum(size_bytes) FROM user_assets), 0) AS totalStorageUsedBytes,
    COALESCE((SELECT sum(size_bytes) FROM blobs), 0) AS deduplicatedBlobBytes,
    COALESCE((SELECT sum(request_count) FROM ai_usage_daily WHERE day_key = ?), 0) AS aiRequestsToday,
    COALESCE((SELECT sum(request_count) FROM ai_usage_daily WHERE day_key BETWEEN ? AND ?), 0) AS aiRequests7d
    FROM users WHERE deleted_at IS NULL`)
    .get(time - 7 * dayMs, dayKey(time), dayKey(time - 6 * dayMs), dayKey(time))!
  let diskFreeBytes = null
  let diskTotalBytes = null
  try {
    const disk = statfsSync(dir)
    diskFreeBytes = disk.bavail * disk.bsize
    diskTotalBytes = disk.blocks * disk.bsize
  } catch {
    // Some network filesystems do not expose capacity.
  }
  return {
    totalUsers: Number(stats.totalUsers), activeUsers7d: Number(stats.activeUsers7d),
    bannedUsers: Number(stats.bannedUsers), totalDevices: Number(stats.totalDevices),
    totalSyncedEntities: Number(stats.totalSyncedEntities), totalAssetsCount: Number(stats.totalAssetsCount),
    totalStorageUsedBytes: Number(stats.totalStorageUsedBytes), deduplicatedBlobBytes: Number(stats.deduplicatedBlobBytes),
    aiRequestsToday: Number(stats.aiRequestsToday), aiRequests7d: Number(stats.aiRequests7d),
    diskFreeBytes, diskTotalBytes, uptimeSeconds: Math.max(0, Math.floor((time - s.startedAt) / 1000)),
    dbSizeBytes: statSync(join(dir, 'cloud.db')).size
  }
}

export const userQuery = z.strictObject({
  q: z.string().trim().max(180).default(''),
  status: z.union([z.enum(userStatuses), z.literal(''), z.literal('all')]).default(''),
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20)
})

const userSelect = `SELECT ${profileColumns}, u.last_active_at AS lastActiveAt,
  (SELECT count(*) FROM devices WHERE user_id = u.id AND revoked_at IS NULL) AS deviceCount,
  (SELECT count(*) FROM sync_entities WHERE user_id = u.id AND deleted_at IS NULL) AS entityCount
  FROM users u WHERE u.deleted_at IS NULL`

export function users(db: DatabaseSync, now: number, query: z.infer<typeof userQuery>) {
  const { q, page, pageSize } = query
  const status = query.status === 'all' ? '' : query.status
  const filter = ` AND (? = '' OR u.status = ?) AND
    (instr(lower(u.email), lower(?)) > 0 OR instr(lower(u.display_name), lower(?)) > 0)`
  const params = [status, status, q, q]
  const total = db.prepare('SELECT count(*) AS n FROM users u WHERE u.deleted_at IS NULL' + filter).get(...params)!
  const rows = db.prepare(userSelect + filter + ' ORDER BY u.created_at DESC, u.rowid DESC LIMIT ? OFFSET ?')
    .all(dayKey(now), ...params, pageSize, (page - 1) * pageSize)
  return { total: Number(total.n), items: rows as unknown as AdminUserRow[] }
}

export function userRow(db: DatabaseSync, now: number, id: string): AdminUserRow {
  return db.prepare(userSelect + ' AND u.id = ?').get(dayKey(now), id) as unknown as AdminUserRow
}
