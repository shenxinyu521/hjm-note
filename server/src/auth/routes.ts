import type { Hono } from 'hono'
import {
  loginRequestSchema, refreshRequestSchema, registerRequestSchema,
  type AuthSessionResponse, type LoginRequest
} from '../../../src/shared/contracts/sync.js'
import { toMicros, transaction } from '../db/schema.js'
import { ApiError, jsonBody, legacyJson } from '../middleware/http.js'
import { rateLimit } from '../middleware/rateLimit.js'
import type { Services } from '../services.js'
import type { CloudEnv, CloudOptions } from '../types.js'
import { device, listDevices, parseAppVersionHeader, profile, requireLogin, revoke } from './accounts.js'
import { issueAccess, newRefresh, refreshHash } from './credentials.js'

function session(s: Services, userId: string, deviceId: string, refreshToken: string, now: number): AuthSessionResponse {
  const user = profile(s.db, userId, now)
  if (user.status !== 'active') throw new ApiError(403, '账号已被封禁')
  return {
    user, device: device(s.db, deviceId), refreshToken,
    ...issueAccess(userId, deviceId, user.role, now, s.config.jwtSecret)
  }
}

function newDevice(s: Services, id: string, input: LoginRequest, time: number, appVersion: string | null): AuthSessionResponse {
  const token = newRefresh()
  const row = s.db.prepare(`INSERT INTO devices
    (user_id, name, platform, app_version, refresh_token_hash, last_seen_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
    .get(id, input.deviceName, input.platform, appVersion, refreshHash(token), time, time, time)!
  return session(s, id, String(row.id), token, time)
}

export function authRoutes(api: Hono<CloudEnv>, s: Services, limits: CloudOptions['rateLimits']): void {
  const { db, config, runtime, now } = s

  api.get('/health', c => {
    const { registrationMode, aiProxyEnabled } = runtime.read()
    return c.json({ ok: true, version: legacyJson(c) ? '1.3.0' : '1.4.0', registrationMode, aiProxyEnabled })
  })

  api.post('/auth/register', rateLimit('register', now, limits), async c => {
    const input = await jsonBody(c, registerRequestSchema)
    const mode = runtime.read().registrationMode
    if (mode === 'closed') throw new ApiError(403, '服务器已暂停注册')
    if (mode === 'invite_only' && !input.inviteCode) throw new ApiError(403, '请填写邀请码')
    const passwordHash = await s.passwords.hash(input.password)
    // Registration policy and invitation capacity may change while deriving the hash.
    const result = transaction(db, () => {
      const time = now()
      const settings = runtime.read()
      if (settings.registrationMode === 'closed') throw new ApiError(403, '服务器已暂停注册')
      if (settings.registrationMode === 'invite_only') {
        const redeemed = db.prepare(`UPDATE invite_codes SET used_count = used_count + 1,
          updated_at = ?, revision = revision + 1 WHERE code = ? AND revoked_at IS NULL
          AND used_count < max_uses AND (expires_at IS NULL OR expires_at > ?)`)
          .run(time, input.inviteCode ?? '', time)
        if (!redeemed.changes) throw new ApiError(403, '请填写有效且未用尽的邀请码')
      }
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(input.email)) {
        throw new ApiError(409, '该邮箱已注册')
      }
      const role = config.adminEmails.has(input.email) ? 'admin' : 'user'
      const name = input.displayName ?? input.email.split('@')[0]!.slice(0, 64)
      const user = db.prepare(`INSERT INTO users (email, password_hash, display_name, role,
        storage_quota_bytes, ai_daily_quota, ai_daily_token_quota, ai_credit_balance_micros, created_at, updated_at, last_active_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .get(input.email, passwordHash, name, role, settings.defaultStorageQuotaBytes,
          settings.aiDefaultDailyQuota, settings.aiDefaultDailyTokenQuota,
          toMicros(settings.aiDefaultCreditBalance), time, time, time)!
      return newDevice(s, String(user.id), input, time, parseAppVersionHeader(c))
    })
    return c.json(result)
  })

  api.post('/auth/login', rateLimit('login', now, limits), async c => {
    const input = await jsonBody(c, loginRequestSchema)
    const row = db.prepare('SELECT id, password_hash FROM users WHERE email = ? AND deleted_at IS NULL')
      .get(input.email)
    const invalid = new ApiError(401, '邮箱或密码不正确')
    if (!await s.passwords.matches(input.password, row?.password_hash as string | undefined) || !row) throw invalid
    return c.json(transaction(db, () => {
      // A password reset must also invalidate a verification already in flight.
      const current = db.prepare('SELECT status, role FROM users WHERE id = ? AND password_hash = ? AND deleted_at IS NULL')
        .get(String(row.id), String(row.password_hash))
      if (!current) throw invalid
      if (current.status !== 'active') throw new ApiError(403, '账号已被封禁')
      const time = now()
      const role = config.adminEmails.has(input.email) ? 'admin' : String(current.role)
      db.prepare(`UPDATE users SET role = ?, updated_at = ?, last_active_at = ?, revision = revision + 1
        WHERE id = ?`).run(role, time, time, String(row.id))
      return newDevice(s, String(row.id), input, time, parseAppVersionHeader(c))
    }))
  })

  api.post('/auth/refresh', rateLimit('refresh', now, limits), async c => {
    const { refreshToken } = await jsonBody(c, refreshRequestSchema)
    const appVersion = parseAppVersionHeader(c)
    return c.json(transaction(db, () => {
      const time = now()
      const replacement = newRefresh()
      const row = db.prepare(`UPDATE devices SET refresh_token_hash = ?, last_seen_at = ?,
        app_version = COALESCE(?, app_version), updated_at = ?, revision = revision + 1
        WHERE refresh_token_hash = ? AND revoked_at IS NULL
        AND EXISTS (SELECT 1 FROM users WHERE id = devices.user_id AND status = 'active' AND deleted_at IS NULL)
        RETURNING id, user_id`).get(refreshHash(replacement), time, appVersion, time, refreshHash(refreshToken))
      if (!row) throw new ApiError(401, '刷新令牌已失效，请重新登录')
      db.prepare(`UPDATE users SET last_active_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`)
        .run(time, time, String(row.user_id))
      return session(s, String(row.user_id), String(row.id), replacement, time)
    }))
  })

  // Only the four routes above are public. All later API routes require a live device.
  api.use('*', requireLogin(s))

  api.get('/auth/me', c => {
    const { userId, deviceId } = c.get('principal')
    return c.json({ user: profile(db, userId, now()), device: device(db, deviceId) })
  })
  api.post('/auth/logout', c => {
    const { userId, deviceId } = c.get('principal')
    revoke(db, userId, now(), deviceId)
    return c.json({ ok: true })
  })
  api.get('/devices', c => {
    const { userId, deviceId } = c.get('principal')
    return c.json(listDevices(db, userId, deviceId))
  })
  api.delete('/devices/:deviceId', c => {
    revoke(db, c.get('principal').userId, now(), c.req.param('deviceId'))
    return c.json({ ok: true })
  })
}
