import { statfsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { z } from 'zod'
import { userStatuses, type AdminOverviewStats, type AdminUserRow } from '../../../src/shared/contracts/sync.js'
import { profileColumns, profileFrom, profileFromRow } from '../auth/accounts.js'
import { dayKey, dayMs } from '../db/runtime.js'
import type { Services } from '../services.js'

const usageTotals = `COALESCE(sum(request_count), 0) AS requestCount,
  COALESCE(sum(input_tokens), 0) AS inputTokens, COALESCE(sum(cached_input_tokens), 0) AS cachedInputTokens,
  COALESCE(sum(output_tokens), 0) AS outputTokens,
  COALESCE(sum(billed_tokens), 0) AS billedTokens, round(total(estimated_cost_cny), 6) AS estimatedCostCny`

function aiStats(db: DatabaseSync, time: number, currency: 'CNY' | 'USD') {
  const day = dayKey(time)
  const start = dayKey(time - 6 * dayMs)
  const totals = db.prepare(`SELECT ${usageTotals} FROM ai_usage_daily WHERE day_key BETWEEN ? AND ?`)
  const today = totals.get(day, day)!
  const week = totals.get(start, day)!
  const top = db.prepare(`SELECT u.id, u.email, u.display_name, ${usageTotals}
    FROM ai_usage_daily d JOIN users u ON u.id = d.user_id
    WHERE d.day_key BETWEEN ? AND ? AND u.deleted_at IS NULL
    GROUP BY d.user_id HAVING billedTokens > 0 ORDER BY estimatedCostCny DESC, billedTokens DESC, u.id LIMIT 8`).all(start, day)
  return {
    aiBillingCurrency: currency,
    aiRequestsToday: Number(today.requestCount), aiRequests7d: Number(week.requestCount),
    aiInputTokensToday: Number(today.inputTokens), aiCachedInputTokensToday: Number(today.cachedInputTokens),
    aiOutputTokensToday: Number(today.outputTokens),
    aiBilledTokensToday: Number(today.billedTokens), aiEstimatedCostCnyToday: Number(today.estimatedCostCny),
    aiInputTokens7d: Number(week.inputTokens), aiCachedInputTokens7d: Number(week.cachedInputTokens),
    aiOutputTokens7d: Number(week.outputTokens),
    aiBilledTokens7d: Number(week.billedTokens), aiEstimatedCostCny7d: Number(week.estimatedCostCny),
    aiTopConsumers7d: top.map(row => ({
      userId: String(row.id), email: String(row.email), displayName: String(row.display_name),
      inputTokens: Number(row.inputTokens), cachedInputTokens: Number(row.cachedInputTokens),
      outputTokens: Number(row.outputTokens),
      billedTokens: Number(row.billedTokens), estimatedCostCny: Number(row.estimatedCostCny),
      requestCount: Number(row.requestCount)
    }))
  }
}

export function overview(s: Services): Required<AdminOverviewStats> {
  const time = s.now()
  const dir = s.config.dataDir
  const stats = s.db.prepare(`SELECT count(*) AS totalUsers,
    count(*) FILTER (WHERE status = 'active' AND last_active_at >= ?) AS activeUsers7d,
    count(*) FILTER (WHERE status = 'banned') AS bannedUsers,
    (SELECT count(*) FROM devices WHERE revoked_at IS NULL) AS totalDevices,
    (SELECT count(*) FROM sync_entities WHERE deleted_at IS NULL) AS totalSyncedEntities,
    (SELECT count(*) FROM user_assets) AS totalAssetsCount,
    COALESCE((SELECT sum(size_bytes) FROM user_assets), 0) AS totalStorageUsedBytes,
    COALESCE((SELECT sum(size_bytes) FROM blobs), 0) AS deduplicatedBlobBytes
    FROM users WHERE deleted_at IS NULL`)
    .get(time - 7 * dayMs)!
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
    ...aiStats(s.db, time, s.runtime.read().aiBillingCurrency),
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
  COALESCE(today.input_tokens, 0) AS aiInputTokensToday,
  COALESCE(today.cached_input_tokens, 0) AS aiCachedInputTokensToday,
  COALESCE(today.output_tokens, 0) AS aiOutputTokensToday,
  (SELECT round(total(estimated_cost_cny), 6) FROM ai_usage_daily
    WHERE user_id = u.id AND day_key BETWEEN ? AND ?) AS aiEstimatedCostCny7d,
  (SELECT count(*) FROM devices WHERE user_id = u.id AND revoked_at IS NULL) AS deviceCount,
  (SELECT count(*) FROM sync_entities WHERE user_id = u.id AND deleted_at IS NULL) AS entityCount
  ${profileFrom}`

function adminUser(row: Record<string, SQLOutputValue>): Required<AdminUserRow> {
  return {
    ...profileFromRow(row), lastActiveAt: row.lastActiveAt === null ? null : Number(row.lastActiveAt),
    deviceCount: Number(row.deviceCount), entityCount: Number(row.entityCount),
    aiInputTokensToday: Number(row.aiInputTokensToday),
    aiCachedInputTokensToday: Number(row.aiCachedInputTokensToday),
    aiOutputTokensToday: Number(row.aiOutputTokensToday),
    aiEstimatedCostCny7d: Number(row.aiEstimatedCostCny7d)
  }
}

export function users(db: DatabaseSync, now: number, query: z.infer<typeof userQuery>) {
  const { q, page, pageSize } = query
  const status = query.status === 'all' ? '' : query.status
  const filter = ` AND (? = '' OR u.status = ?) AND
    (instr(lower(u.email), lower(?)) > 0 OR instr(lower(u.display_name), lower(?)) > 0)`
  const params = [status, status, q, q]
  const total = db.prepare('SELECT count(*) AS n FROM users u WHERE u.deleted_at IS NULL' + filter).get(...params)!
  const rows = db.prepare(userSelect + filter + ' ORDER BY u.created_at DESC, u.rowid DESC LIMIT ? OFFSET ?')
    .all(dayKey(now - 6 * dayMs), dayKey(now), dayKey(now), ...params, pageSize, (page - 1) * pageSize)
  return { total: Number(total.n), items: rows.map(adminUser) }
}

export function userRow(db: DatabaseSync, now: number, id: string): Required<AdminUserRow> {
  return adminUser(db.prepare(userSelect + ' AND u.id = ?').get(dayKey(now - 6 * dayMs), dayKey(now), dayKey(now), id)!)
}
