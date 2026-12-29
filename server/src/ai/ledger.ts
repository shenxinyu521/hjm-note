import type { DatabaseSync } from 'node:sqlite'
import type { AiCloudQuota, CloudAiStreamRequest } from '../../../src/shared/contracts/ai.js'
import type { AiCloudModelOption } from '../../../src/shared/contracts/sync.js'
import type { RuntimeSettings } from '../config.js'
import { dayKey } from '../db/runtime.js'
import { fromMicros, toMicros, transaction } from '../db/schema.js'
import { ApiError } from '../middleware/http.js'
import type { measureUsage } from './tokens.js'

interface Reservation {
  userId: string
  day: string
  runId: string | null
  stepIndex: number
  requestDay?: string
  holdsBonus: boolean
}

// A run may have multiple streams in flight before the first ledger row exists.
// Keep these short-lived holds separate from settled usage and from backups.
export class UsageLedger {
  private readonly pending = new Map<string, Set<Reservation>>()

  constructor(private readonly db: DatabaseSync) {}

  quota(userId: string, day: string, settings: RuntimeSettings, availableModels: AiCloudModelOption[] = []): AiCloudQuota {
    const row = this.db.prepare(`SELECT u.ai_daily_quota, u.ai_daily_token_quota, u.ai_bonus_tokens, u.ai_unlimited,
      u.ai_credit_balance_micros, u.ai_credit_spent_micros,
      d.request_count, d.billed_tokens, d.input_tokens, d.cached_input_tokens, d.output_tokens, d.estimated_cost_cny
      FROM users u LEFT JOIN ai_usage_daily d ON d.user_id = u.id AND d.day_key = ?
      WHERE u.id = ? AND u.deleted_at IS NULL`).get(day, userId)
    if (!row) throw new ApiError(404, '用户不存在')
    const spentToday = Number(row.estimated_cost_cny)
    const defaultModel = availableModels.find(m => m.isDefault)?.id ?? availableModels[0]?.id ?? settings.aiUpstreamModel
    const legacyEnabled = settings.aiUpstreamApiKeyConfigured && !!settings.aiUpstreamBaseUrl && !!settings.aiUpstreamModel
    return {
      enabled: settings.aiProxyEnabled && (availableModels.length > 0 || legacyEnabled),
      model: defaultModel,
      defaultModel,
      models: availableModels,
      currency: settings.aiBillingCurrency,
      creditBalance: fromMicros(Number(row.ai_credit_balance_micros)),
      creditSpentToday: spentToday,
      creditSpentTotal: fromMicros(Number(row.ai_credit_spent_micros)),
      dailyLimit: Number(row.ai_daily_quota), usedToday: Number(row.request_count),
      dailyTokenLimit: Number(row.ai_daily_token_quota), usedTokensToday: Number(row.billed_tokens),
      inputTokensToday: Number(row.input_tokens),
      cachedInputTokensToday: Number(row.cached_input_tokens),
      outputTokensToday: Number(row.output_tokens),
      estimatedCostCnyToday: spentToday,
      bonusTokens: Number(row.ai_bonus_tokens), unlimited: Boolean(row.ai_unlimited),
      outputTokenWeight: settings.aiOutputTokenWeight, maxStepsPerRun: settings.aiMaxStepsPerRun
    }
  }

  reserve(
    userId: string,
    input: CloudAiStreamRequest,
    settings: RuntimeSettings,
    now: number,
    legacy = false,
    resolvedModel?: AiCloudModelOption
  ): Reservation {
    const day = dayKey(now)
    const runId = input.runId ?? null
    const active = this.pending.get(userId) ?? new Set<Reservation>()
    const pending = [...active]
    const siblings = runId ? pending.filter(item => item.runId === runId) : []
    const reservation = transaction(this.db, () => {
      const quota = this.quota(userId, day, settings, resolvedModel ? [resolvedModel] : [])
      if (!quota.enabled) throw new ApiError(503, '云端 AI 体验暂未开放，请联系管理员')
      const recorded = runId ? Number(this.db.prepare(`SELECT count(*) AS steps FROM ai_usage_ledger
        WHERE user_id = ? AND run_id = ?`).get(userId, runId)!.steps) : 0
      // The client's step index is metadata. Replaying index zero cannot bypass the cap.
      const steps = recorded + siblings.length
      if (runId && steps >= (quota.maxStepsPerRun ?? settings.aiMaxStepsPerRun)) {
        throw new ApiError(429, '单次 Agent 任务已达到最大步数上限')
      }
      let holdsBonus = false
      if (!quota.unlimited) {
        if (!quota.dailyLimit) {
          throw new ApiError(429, '今日云端免费体验次数已用完，可明天继续或切换自带 API Key')
        }
        const inPrice = resolvedModel?.inputPricePerMillion ?? settings.aiInputPricePerMillionCny
        const cachePrice = resolvedModel?.cacheHitPricePerMillion ?? settings.aiCacheHitPricePerMillion
        const outPrice = resolvedModel?.outputPricePerMillion ?? settings.aiOutputPricePerMillionCny
        const priced = inPrice > 0 || cachePrice > 0 || outPrice > 0
        if (legacy) {
          if (!steps && quota.usedToday >= quota.dailyLimit) {
            throw new ApiError(429, '今日云端免费体验次数已用完，可明天继续或切换自带 API Key')
          }
        } else if (priced) {
          if (toMicros(quota.creditBalance ?? 0) <= pending.length) {
            throw new ApiError(429, '云端 AI 余额不足，请联系管理员充值或切换自带 API Key')
          }
        } else {
          const remainingDaily = Math.max(0, (quota.dailyTokenLimit ?? 0) - (quota.usedTokensToday ?? 0))
          const today = pending.filter(item => item.day === day).length
          const previousBonus = pending.filter(item => item.day !== day && item.holdsBonus).length
          const available = remainingDaily + Math.max(0, (quota.bonusTokens ?? 0) - previousBonus)
          if (available <= today) {
            throw new ApiError(429, '今日云端 Token 额度已用完，可明天继续、联系管理员增加额度包或切换自带 API Key')
          }
          holdsBonus = today >= remainingDaily
        }
      }
      if (!steps) {
        this.db.prepare(`INSERT INTO ai_usage_daily (user_id, day_key, request_count, created_at, updated_at)
          VALUES (?, ?, 1, ?, ?) ON CONFLICT(user_id, day_key) DO UPDATE SET request_count = request_count + 1,
          updated_at = excluded.updated_at, revision = revision + 1`).run(userId, day, now, now)
      }
      return {
        userId, day, runId, stepIndex: input.stepIndex ?? 0, holdsBonus,
        requestDay: steps ? siblings[0]?.requestDay : day
      }
    })
    active.add(reservation)
    this.pending.set(userId, active)
    return reservation
  }

  private release(hold: Reservation): void {
    const active = this.pending.get(hold.userId)
    active?.delete(hold)
    if (!active?.size) this.pending.delete(hold.userId)
  }

  refund(hold: Reservation, now: number): void {
    this.release(hold)
    const { userId, requestDay, runId } = hold
    if (!requestDay) return
    // Whichever sibling finishes last refunds the shared count only if all failed.
    if (runId && [...this.pending.get(userId) ?? []].some(item => item.runId === runId)) return
    this.db.prepare(`UPDATE ai_usage_daily SET request_count = request_count - 1, updated_at = ?,
      revision = revision + 1 WHERE user_id = ? AND day_key = ? AND request_count > 0
      AND NOT EXISTS (SELECT 1 FROM ai_usage_ledger WHERE user_id = ? AND run_id = ?)`)
      .run(now, userId, requestDay, userId, runId)
  }

  settleUsage(
    hold: Reservation,
    settings: RuntimeSettings,
    charge: ReturnType<typeof measureUsage>,
    now: number,
    modelId?: string
  ): void {
    const { userId, day, runId, stepIndex } = hold
    const { usage: { inputTokens, cachedInputTokens, outputTokens, billedTokens, estimated }, estimatedCostCny } = charge
    const costMicros = toMicros(estimatedCostCny)
    const effectiveModel = modelId || settings.aiUpstreamModel
    transaction(this.db, () => {
      // Read balances again under the write lock. Other streams and admin grants
      // may have settled since admission. Prices and the model stay fixed per call.
      const current = this.quota(userId, day, settings)
      const dailyRoom = current.unlimited ? billedTokens : Math.max(0, (current.dailyTokenLimit ?? 0) - (current.usedTokensToday ?? 0))
      const bonusSpent = Math.min(current.bonusTokens ?? 0, Math.max(0, billedTokens - dailyRoom))
      const balanceDeduct = current.unlimited ? 0 : costMicros
      if (bonusSpent || costMicros) {
        this.db.prepare(`UPDATE users SET
          ai_bonus_tokens = ai_bonus_tokens - ?,
          ai_credit_balance_micros = MAX(0, ai_credit_balance_micros - ?),
          ai_credit_spent_micros = ai_credit_spent_micros + ?,
          updated_at = ?, revision = revision + 1 WHERE id = ?`)
          .run(bonusSpent, balanceDeduct, costMicros, now, userId)
      }
      const amounts = [inputTokens, cachedInputTokens, outputTokens, billedTokens, bonusSpent, estimatedCostCny]
      // A run continuing across UTC+8 midnight needs a new day with zero new requests.
      this.db.prepare(`INSERT INTO ai_usage_daily (user_id, day_key, request_count, input_tokens, cached_input_tokens,
        output_tokens, billed_tokens, bonus_tokens_spent, estimated_cost_cny, created_at, updated_at)
        VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, day_key) DO UPDATE SET
        input_tokens = input_tokens + excluded.input_tokens,
        cached_input_tokens = cached_input_tokens + excluded.cached_input_tokens,
        output_tokens = output_tokens + excluded.output_tokens,
        billed_tokens = billed_tokens + excluded.billed_tokens,
        bonus_tokens_spent = bonus_tokens_spent + excluded.bonus_tokens_spent,
        estimated_cost_cny = round(estimated_cost_cny + excluded.estimated_cost_cny, 6),
        updated_at = excluded.updated_at, revision = revision + 1`).run(userId, day, ...amounts, now, now)
      this.db.prepare(`INSERT INTO ai_usage_ledger (user_id, day_key, run_id, step_index, model, input_tokens,
        cached_input_tokens, output_tokens, billed_tokens, bonus_tokens_spent, estimated_cost_cny, estimated, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(userId, day, runId, stepIndex, effectiveModel, ...amounts, Number(estimated), now, now)
    })
    this.release(hold)
  }
}
