import type { DatabaseSync } from 'node:sqlite'
import type { Context, MiddlewareHandler } from 'hono'
import type { CloudDevice, CloudUserProfile } from '../../../src/shared/contracts/sync.js'
import { dayKey } from '../db/runtime.js'
import { ApiError } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv, Principal } from '../types.js'
import { verifyAccess } from './credentials.js'

export const profileColumns = `u.id, u.email, u.display_name AS displayName, u.role, u.status,
  u.storage_quota_bytes AS storageQuotaBytes, u.ai_daily_quota AS aiDailyQuota, u.created_at AS createdAt,
  COALESCE((SELECT sum(size_bytes) FROM user_assets WHERE user_id = u.id), 0) AS storageUsedBytes,
  COALESCE((SELECT request_count FROM ai_usage_daily WHERE user_id = u.id AND day_key = ?), 0) AS aiDailyUsed`

export function profile(db: DatabaseSync, userId: string, now: number): CloudUserProfile {
  const row = db.prepare(`SELECT ${profileColumns} FROM users u WHERE id = ? AND deleted_at IS NULL`)
    .get(dayKey(now), userId)
  if (!row) throw new ApiError(404, '用户不存在')
  return row as unknown as CloudUserProfile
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

export function requireLogin(services: Services): MiddlewareHandler<CloudEnv> {
  return async (c, next) => {
    const principal = authenticate(c, services)
    c.set('principal', principal)
    const { db, now } = services
    const time = now()
    // Coalesce activity writes during large sync bursts.
    db.prepare(`UPDATE devices SET last_seen_at = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND last_seen_at <= ?`).run(time, time, principal.deviceId, time - 60_000)
    db.prepare(`UPDATE users SET last_active_at = ?, updated_at = ?, revision = revision + 1
      WHERE id = ? AND last_active_at <= ?`).run(time, time, principal.userId, time - 60_000)
    await next()
  }
}
