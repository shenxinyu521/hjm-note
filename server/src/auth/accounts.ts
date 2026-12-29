import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import type { Context, MiddlewareHandler } from 'hono'
import type { AiBillingCurrency, CloudDevice, CloudUserProfile } from '../../../src/shared/contracts/sync.js'
import { dayKey } from '../db/runtime.js'
import { fromMicros } from '../db/schema.js'
import { ApiError } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv, Principal } from '../types.js'
import { verifyAccess } from './credentials.js'

export const profileColumns = `u.id, u.email, u.display_name AS displayName, u.role, u.status,
  u.storage_quota_bytes AS storageQuotaBytes, u.ai_daily_quota AS aiDailyQuota, u.created_at AS createdAt,
  COALESCE((SELECT sum(size_bytes) FROM user_assets WHERE user_id = u.id), 0) AS storageUsedBytes,
  u.ai_daily_token_quota AS aiDailyTokenQuota, u.ai_bonus_tokens AS aiBonusTokens, u.ai_unlimited AS aiUnlimited,
  u.ai_credit_balance_micros AS aiCreditBalanceMicros, u.ai_credit_spent_micros AS aiCreditSpentMicros,
  (SELECT ai_billing_currency FROM runtime_config WHERE singleton = 1) AS aiBillingCurrency,
  COALESCE(today.request_count, 0) AS aiDailyUsed, COALESCE(today.billed_tokens, 0) AS aiDailyTokensUsed`

export const profileFrom = `FROM users u LEFT JOIN ai_usage_daily today
  ON today.user_id = u.id AND today.day_key = ? WHERE u.deleted_at IS NULL`

export function profileFromRow(row: Record<string, SQLOutputValue>): Required<CloudUserProfile> {
  return {
    id: String(row.id), email: String(row.email), displayName: String(row.displayName),
    role: row.role as CloudUserProfile['role'], status: row.status as CloudUserProfile['status'],
    storageQuotaBytes: Number(row.storageQuotaBytes), storageUsedBytes: Number(row.storageUsedBytes),
    aiDailyQuota: Number(row.aiDailyQuota), aiDailyUsed: Number(row.aiDailyUsed),
    aiDailyTokenQuota: Number(row.aiDailyTokenQuota), aiDailyTokensUsed: Number(row.aiDailyTokensUsed),
    aiBonusTokens: Number(row.aiBonusTokens),
    aiBillingCurrency: (row.aiBillingCurrency === 'USD' ? 'USD' : 'CNY') as AiBillingCurrency,
    aiCreditBalance: fromMicros(Number(row.aiCreditBalanceMicros)),
    aiCreditSpentTotal: fromMicros(Number(row.aiCreditSpentMicros)),
    aiUnlimited: Boolean(row.aiUnlimited),
    createdAt: Number(row.createdAt)
  }
}

export function profile(db: DatabaseSync, userId: string, now: number): Required<CloudUserProfile> {
  const row = db.prepare(`SELECT ${profileColumns} ${profileFrom} AND u.id = ?`)
    .get(dayKey(now), userId)
  if (!row) throw new ApiError(404, '用户不存在')
  return profileFromRow(row)
}

const deviceColumns = 'id, name, platform, last_seen_at AS lastSeenAt, created_at AS createdAt'
export function device(db: DatabaseSync, deviceId: string): CloudDevice {
  const row = db.prepare(`SELECT ${deviceColumns} FROM devices WHERE id = ? AND revoked_at IS NULL`)
    .get(deviceId)
  if (!row) throw new ApiError(401, '设备已退出登录')
  return { ...row as unknown as CloudDevice, isCurrent: true }
}

export function listDevices(db: DatabaseSync, userId: string, currentId: string): CloudDevice[] {
  const rows = db.prepare(`SELECT ${deviceColumns} FROM devices
    WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC, rowid DESC`).all(userId)
  return (rows as unknown as CloudDevice[]).map(row => ({ ...row, isCurrent: row.id === currentId }))
}

export function revoke(db: DatabaseSync, userId: string, now: number, deviceId?: string): void {
  const { changes } = db.prepare(`UPDATE devices SET revoked_at = ?, deleted_at = ?, updated_at = ?, revision = revision + 1
    WHERE user_id = ? AND revoked_at IS NULL AND (? IS NULL OR id = ?)`)
    .run(now, now, now, userId, deviceId ?? null, deviceId ?? null)
  if (deviceId && !changes) throw new ApiError(404, '未找到该设备')
}

export function authenticate(c: Context<CloudEnv>, services: Services): Principal {
  const { db, config, now } = services
  const { sub, deviceId } = verifyAccess(c.req.header('authorization'), now(), config.jwtSecret)
  // Always resolve role and status from SQLite. A signed claim can predate a ban or a demotion.
  const row = db.prepare(`SELECT u.email, u.role FROM users u JOIN devices d ON d.user_id = u.id
    WHERE u.id = ? AND d.id = ? AND u.status = 'active' AND u.deleted_at IS NULL AND d.revoked_at IS NULL`)
    .get(sub, deviceId)
  if (!row) throw new ApiError(401, '账号或设备已停用，请重新登录')
  return { userId: sub, deviceId, email: String(row.email), role: row.role as Principal['role'] }
}

export function parseAppVersionHeader(c: Context<CloudEnv>): string | null {
  const raw = c.req.header('x-hjm-app-version')?.trim()
  if (!raw || raw.length > 64 || !/^[0-9A-Za-z._+-]+$/.test(raw)) return null
  return raw
}

export function requireLogin(services: Services): MiddlewareHandler<CloudEnv> {
  return async (c, next) => {
    const principal = authenticate(c, services)
    c.set('principal', principal)
    const { db, now } = services
    const time = now()
    const appVersion = parseAppVersionHeader(c)
    // Coalesce activity writes during large sync bursts while recording newly reported client versions immediately.
    if (appVersion) {
      db.prepare(`UPDATE devices SET last_seen_at = ?, app_version = ?, updated_at = ?, revision = revision + 1
        WHERE id = ? AND (last_seen_at <= ? OR COALESCE(app_version, '') != ?)`)
        .run(time, appVersion, time, principal.deviceId, time - 60_000, appVersion)
    } else {
      db.prepare(`UPDATE devices SET last_seen_at = ?, updated_at = ?, revision = revision + 1
        WHERE id = ? AND last_seen_at <= ?`).run(time, time, principal.deviceId, time - 60_000)
    }
    db.prepare(`UPDATE users SET last_active_at = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND last_active_at <= ?`).run(time, time, principal.userId, time - 60_000)
    await next()
  }
}
