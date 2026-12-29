import { randomBytes } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  adminCreateInvitesSchema, adminResetPasswordSchema, adminUpdateRuntimeConfigSchema,
  adminUpdateUserSchema, aiCloudProviderIds, inviteCodeSchema, type AdminAuditEntry, type AdminInviteCode,
  type AdminUpdateUserInput, type AdminUserRow
} from '../../../src/shared/contracts/sync.js'
import { collectBlobs } from '../assets/gc.js'
import { authenticate, listDevices, profile, revoke } from '../auth/accounts.js'
import { dayMs } from '../db/runtime.js'
import { toMicros, transaction } from '../db/schema.js'
import { adminFeedbackRoutes } from '../feedback/index.js'
import { ApiError, jsonBody, parse } from '../middleware/http.js'
import { adminNotificationRoutes } from '../notifications/index.js'
import type { Services } from '../services.js'
import type { CloudEnv, Principal } from '../types.js'
import { adminUpdateRoutes } from '../updates/index.js'
import { backup } from './backup.js'
import { overview, userQuery, userRow, users } from './queries.js'

function requireAdmin(actor: Principal): void {
  if (actor.role !== 'admin') throw new ApiError(403, '该账号没有管理员权限')
}

function userChanges(patch: AdminUpdateUserInput, result: Required<AdminUserRow>): string {
  const {
    aiCreditBalance, aiCreditBalanceDelta, aiDailyTokenQuota, aiBonusTokens, aiBonusTokensDelta, aiUnlimited, ...other
  } = patch
  const symbol = result.aiBillingCurrency === 'USD' ? '$' : '¥'
  const changes = []
  if (aiCreditBalance !== undefined) changes.push(`AI 余额设为 ${symbol}${aiCreditBalance.toFixed(2)}`)
  if (aiCreditBalanceDelta !== undefined) {
    const sign = aiCreditBalanceDelta > 0 ? '+' : '-'
    changes.push(`AI 余额调整 ${sign}${symbol}${Math.abs(aiCreditBalanceDelta).toFixed(2)}，当前余额 ${symbol}${result.aiCreditBalance.toFixed(2)}`)
  }
  if (aiDailyTokenQuota !== undefined) changes.push(`每日 Token 额度设为 ${aiDailyTokenQuota}`)
  if (aiBonusTokens !== undefined) changes.push(`加油包设为 ${aiBonusTokens} Token`)
  if (aiBonusTokensDelta !== undefined) {
    const delta = aiBonusTokensDelta > 0 ? '+' + aiBonusTokensDelta : String(aiBonusTokensDelta)
    changes.push(`加油包调整 ${delta} Token，余额 ${result.aiBonusTokens} Token`)
  }
  if (aiUnlimited !== undefined) changes.push(`${aiUnlimited ? '开启' : '关闭'} AI 无上限`)
  if (Object.keys(other).length || !changes.length) changes.push(JSON.stringify(other))
  return changes.join('，')
}

const inviteColumns = `code, created_by AS createdBy, max_uses AS maxUses, used_count AS usedCount,
  expires_at AS expiresAt, revoked_at AS revokedAt, created_at AS createdAt`

export function adminRoutes(api: Hono<CloudEnv>, s: Services): void {
  const admin = new Hono<CloudEnv>()
  const { db, runtime, now, config } = s
  admin.use('*', async (c, next) => {
    requireAdmin(c.get('principal'))
    await next()
  })

  function audit(actor: Principal, action: string, type: string, id: string | null, detail: string) {
    const time = now()
    db.prepare(`INSERT INTO audit_logs (actor_email, action, target_type, target_id, detail, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(actor.email, action, type, id, detail, time, time)
  }

  function write<T>(c: Context<CloudEnv>, action: string, type: string, id: string | null,
    detail: string | ((result: T) => string),
    mutation: (actor: Principal, time: number) => T): T {
    return transaction(db, () => {
      const actor = authenticate(c, s)
      requireAdmin(actor)
      const result = mutation(actor, now())
      audit(actor, action, type, id, typeof detail === 'string' ? detail : detail(result))
      return result
    })
  }

  admin.get('/overview', c => c.json(overview(s)))
  admin.get('/users', c => c.json(users(db, now(), parse(userQuery, c.req.query()))))

  admin.patch('/users/:userId', async c => {
    const id = parse(z.uuidv7(), c.req.param('userId'))
    const patch = await jsonBody(c, adminUpdateUserSchema)
    const detail = (row: Required<AdminUserRow>) => userChanges(patch, row)
    return c.json(write(c, 'user.update', 'user', id, detail, (actor, time) => {
      if (id === actor.userId && patch.status === 'banned') throw new ApiError(400, '不能封禁当前管理员')
      const prev = profile(db, id, time)
      const user = { ...prev, ...patch }
      const bonus = Math.max(0, user.aiBonusTokens + (patch.aiBonusTokensDelta ?? 0))
      if (!Number.isSafeInteger(bonus)) throw new ApiError(400, '加油包余额超出范围')
      const baseMicros = toMicros(patch.aiCreditBalance !== undefined ? patch.aiCreditBalance : user.aiCreditBalance)
      const deltaMicros = Math.round((patch.aiCreditBalanceDelta ?? 0) * 1_000_000)
      const creditMicros = Math.max(0, baseMicros + deltaMicros)
      if (!Number.isSafeInteger(creditMicros) || creditMicros > 1_000_000 * 1_000_000) {
        throw new ApiError(400, 'AI 账户余额超出范围')
      }
      db.prepare(`UPDATE users SET status = ?, storage_quota_bytes = ?, ai_daily_quota = ?,
        ai_daily_token_quota = ?, ai_bonus_tokens = ?, ai_credit_balance_micros = ?, ai_unlimited = ?,
        display_name = ?, role = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`)
        .run(user.status, user.storageQuotaBytes, user.aiDailyQuota, user.aiDailyTokenQuota, bonus,
          creditMicros, Number(user.aiUnlimited), user.displayName, user.role, time, id)
      if (user.status === 'banned') revoke(db, id, time)
      const updated = userRow(db, time, id)
      if (s.notifications) {
        const symbol = updated.aiBillingCurrency === 'USD' ? '$' : '¥'
        if ((patch.aiCreditBalanceDelta ?? 0) > 0) {
          s.notifications.notifySystemEvent({
            userId: id, kind: 'billing', title: 'AI 账户余额已充值',
            body: `管理员已为你充值 ${symbol}${patch.aiCreditBalanceDelta!.toFixed(2)}，当前可用余额 ${symbol}${updated.aiCreditBalance.toFixed(2)}。`,
            actionType: 'open_ai_settings', actorUserId: null
          })
        } else if (patch.aiUnlimited === true && !prev.aiUnlimited) {
          s.notifications.notifySystemEvent({
            userId: id, kind: 'billing', title: '已为你开通 AI 无限额度',
            body: '管理员已为你的账号开启 AI 无限额度权限，可在 HJM·Agent 中畅享云端模型。',
            actionType: 'open_ai_settings', actorUserId: null
          })
        }
      }
      return updated
    }))
  })

  admin.post('/users/:userId/reset-password', async c => {
    const id = parse(z.uuidv7(), c.req.param('userId'))
    const { newPassword } = await jsonBody(c, adminResetPasswordSchema)
    const passwordHash = await s.passwords.hash(newPassword)
    return c.json(write(c, 'user.reset_password', 'user', id, '重置密码并退出所有设备', (_, time) => {
      const result = db.prepare(`UPDATE users SET password_hash = ?, updated_at = ?, revision = revision + 1
        WHERE id = ? AND deleted_at IS NULL`).run(passwordHash, time, id)
      if (!result.changes) throw new ApiError(404, '用户不存在')
      revoke(db, id, time)
      return { ok: true }
    }))
  })

  admin.get('/users/:userId/devices', c => {
    const id = parse(z.uuidv7(), c.req.param('userId'))
    profile(db, id, now())
    return c.json(listDevices(db, id, c.get('principal').deviceId))
  })
  admin.delete('/users/:userId/devices/:deviceId', c => {
    const id = parse(z.uuidv7(), c.req.param('userId'))
    const deviceId = parse(z.uuidv7(), c.req.param('deviceId'))
    return c.json(write(c, 'device.revoke', 'device', deviceId, '退出账号设备 ' + id, (_, time) => {
      revoke(db, id, time, deviceId)
      return { ok: true }
    }))
  })

  admin.get('/config', c => c.json(runtime.read()))
  admin.patch('/config', async c => {
    const patch = await jsonBody(c, adminUpdateRuntimeConfigSchema)
    // Only the names of changed settings belong in the log, never the provider key.
    return c.json(write(c, 'config.update', 'config', null, Object.keys(patch).join(', '),
      (_, time) => runtime.update(patch, time)))
  })

  const fetchModelsSchema = z.strictObject({
    provider: z.enum(aiCloudProviderIds).optional(),
    aiUpstreamBaseUrl: z.string().trim().max(256).optional(),
    aiUpstreamApiKey: z.string().max(512).optional()
  })
  admin.post('/ai/models', async c => {
    const input = await jsonBody(c, fetchModelsSchema)
    const current = runtime.read()
    const matchedProvider = input.provider ? current.aiProviders.find(p => p.id === input.provider) : undefined
    const rawUrl = (input.aiUpstreamBaseUrl?.trim() || matchedProvider?.baseUrl || current.aiUpstreamBaseUrl).trim()
    const parsed = rawUrl && URL.canParse(rawUrl) ? new URL(rawUrl) : null
    if (!parsed || !['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new ApiError(400, '请先填写有效的 HTTP 或 HTTPS 上游 API 地址')
    }
    const key = input.aiUpstreamApiKey?.trim() ||
      (input.provider ? runtime.providerKey(input.provider) : runtime.upstreamKey())
    if (!key) throw new ApiError(400, '请先填写或保存上游 API Key 再拉取模型列表')
    const endpoint = rawUrl.replace(/\/+$/, '') + '/models'
    let response: Response
    try {
      response = await s.fetchImpl(endpoint, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(12_000)])
      })
    } catch {
      throw new ApiError(502, '无法连接上游服务拉取模型列表，请检查地址与网络')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      if (response.status === 401 || response.status === 403) {
        throw new ApiError(502, '上游 API Key 无效或无权读取模型列表')
      }
      throw new ApiError(502, `上游返回错误（${response.status}），可继续手动填写模型名称`)
    }
    let payload: unknown
    try {
      payload = await response.json()
    } catch {
      throw new ApiError(502, '上游返回的模型列表格式无法解析')
    }
    const data = typeof payload === 'object' && payload !== null && 'data' in payload
      ? (payload as { data?: unknown }).data
      : Array.isArray(payload) ? payload : null
    if (!Array.isArray(data)) throw new ApiError(502, '上游未返回标准 OpenAI 模型列表')
    const unique = new Set<string>()
    for (const item of data) {
      if (typeof item === 'object' && item !== null && 'id' in item) {
        const id = (item as { id?: unknown }).id
        if (typeof id === 'string' && id.trim() && id.length <= 128) unique.add(id.trim())
      }
      if (unique.size >= 200) break
    }
    return c.json({ models: [...unique].sort((a, b) => a.localeCompare(b)) })
  })

  admin.get('/invites', c => {
    const items = db.prepare(`SELECT ${inviteColumns} FROM invite_codes ORDER BY created_at DESC, rowid DESC`).all()
    return c.json(items as unknown as AdminInviteCode[])
  })
  admin.post('/invites', async c => {
    const options = await jsonBody(c, adminCreateInvitesSchema)
    return c.json(write(c, 'invite.create', 'invite', null, JSON.stringify(options), (actor, time) => {
      const expires = options.expiresInDays ? time + options.expiresInDays * dayMs : null
      const create = db.prepare(`INSERT INTO invite_codes
        (code, created_by, max_uses, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        RETURNING ${inviteColumns}`)
      return Array.from({ length: options.count }, () => {
        const code = randomBytes(12).toString('base64url')
        return create.get(code, actor.userId, options.maxUses, expires, time, time) as unknown as AdminInviteCode
      })
    }))
  })
  admin.delete('/invites/:code', c => {
    const code = parse(inviteCodeSchema, c.req.param('code'))
    return c.json(write(c, 'invite.revoke', 'invite', code, '作废邀请码', (_, time) => {
      const result = db.prepare(`UPDATE invite_codes SET revoked_at = ?, deleted_at = ?, updated_at = ?,
        revision = revision + 1 WHERE code = ? AND revoked_at IS NULL`).run(time, time, time, code)
      if (!result.changes) throw new ApiError(404, '邀请码不存在或已作废')
      return { ok: true }
    }))
  })

  admin.get('/audit', c => {
    const limit = parse(z.coerce.number().int().min(1).max(500).default(100), c.req.query('limit'))
    const rows = db.prepare(`SELECT id, actor_email AS actorEmail, action, target_type AS targetType,
      target_id AS targetId, detail, created_at AS createdAt FROM audit_logs
      ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limit)
    return c.json(rows as unknown as AdminAuditEntry[])
  })

  let backingUp = false
  admin.post('/ops/backup', async c => {
    if (backingUp) throw new ApiError(409, '已有备份任务正在运行')
    backingUp = true
    try {
      const result = await backup(config.dataDir, now())
      audit(c.get('principal'), 'ops.backup', 'database', result.filename, JSON.stringify(result))
      return c.json(result)
    } finally {
      backingUp = false
    }
  })
  admin.post('/ops/gc', c => {
    if (backingUp) throw new ApiError(409, '请等待备份完成后再回收附件')
    const result = collectBlobs(db, config.dataDir)
    audit(c.get('principal'), 'ops.gc', 'blob', null, JSON.stringify(result))
    return c.json(result)
  })
  if (s.updates) adminUpdateRoutes(admin, s, s.updates)
  if (s.feedback) adminFeedbackRoutes(admin, s, s.feedback)
  if (s.notifications) adminNotificationRoutes(admin, s, s.notifications)
  api.route('/admin', admin)
}
