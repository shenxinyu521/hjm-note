import type { DatabaseSync } from 'node:sqlite'
import type { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { cloudAiStreamRequestSchema, type AiCloudQuota } from '../../../src/shared/contracts/ai.js'
import type { AdminRuntimeConfig, CloudUserProfile } from '../../../src/shared/contracts/sync.js'
import { authenticate, profile } from '../auth/accounts.js'
import { dayKey } from '../db/runtime.js'
import { ApiError, jsonBody } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'
import { deltas } from './upstream.js'

function quota(user: CloudUserProfile, config: AdminRuntimeConfig): AiCloudQuota {
  return {
    enabled: config.aiProxyEnabled && config.aiUpstreamApiKeyConfigured &&
      !!config.aiUpstreamBaseUrl && !!config.aiUpstreamModel,
    usedToday: user.aiDailyUsed, dailyLimit: user.aiDailyQuota, model: config.aiUpstreamModel
  }
}

function reserve(db: DatabaseSync, userId: string, day: string, now: number): number {
  // A single conditional write covers the first request, zero-quota accounts and concurrent streams.
  const row = db.prepare(`INSERT INTO ai_usage_daily (user_id, day_key, request_count, created_at, updated_at)
    SELECT id, ?, 1, ?, ? FROM users WHERE id = ? AND status = 'active' AND ai_daily_quota > 0
    ON CONFLICT(user_id, day_key) DO UPDATE SET request_count = request_count + 1,
      updated_at = excluded.updated_at, revision = revision + 1
    WHERE request_count < (SELECT ai_daily_quota FROM users WHERE id = excluded.user_id)
    RETURNING request_count`).get(day, now, now, userId)
  if (!row) throw new ApiError(429, '今日云端免费体验次数已用完，可明天继续或切换自带 API Key / 本地 Ollama')
  return Number(row.request_count)
}

export function aiRoutes(api: Hono<CloudEnv>, s: Services): void {
  const { db, runtime, now } = s
  api.get('/ai/quota', c => c.json(quota(profile(db, c.get('principal').userId, now()), runtime.read())))

  api.post('/ai/chat/stream', async c => {
    const input = await jsonBody(c, cloudAiStreamRequestSchema, 4 * 1024 ** 2)
    const { userId } = authenticate(c, s)
    const time = now()
    const settings = runtime.read()
    const current = quota(profile(db, userId, time), settings)
    if (!current.enabled) throw new ApiError(503, '云端 AI 体验暂未开放，请联系管理员')
    const key = runtime.upstreamKey()
    const day = dayKey(time)
    current.usedToday = reserve(db, userId, day, time)
    const refund = () => {
      db.prepare(`UPDATE ai_usage_daily SET request_count = request_count - 1, updated_at = ?,
        revision = revision + 1 WHERE user_id = ? AND day_key = ? AND request_count > 0`)
        .run(now(), userId, day)
    }
    const controller = new AbortController()
    const signal = AbortSignal.any([c.req.raw.signal, controller.signal, AbortSignal.timeout(175_000)])
    let body: NonNullable<Response['body']>
    try {
      const endpoint = settings.aiUpstreamBaseUrl.replace(/\/+$/, '') + '/chat/completions'
      const response = await s.fetchImpl(endpoint, {
        method: 'POST', signal, redirect: 'error',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          model: current.model, messages: input.messages, stream: true,
          temperature: input.temperature, max_tokens: input.maxTokens ?? 2048
        })
      })
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        throw new Error('上游拒绝请求')
      }
      body = response.body
    } catch {
      refund()
      throw new ApiError(502, 'AI 上游暂不可用，本次未扣减额度')
    }

    c.header('X-Accel-Buffering', 'no')
    c.header('Cache-Control', 'no-cache')
    return streamSSE(c, async stream => {
      stream.onAbort(() => controller.abort())
      let delivered = false
      try {
        for await (const delta of deltas(body)) {
          if (stream.aborted) return
          delivered = true
          await stream.writeSSE({ data: JSON.stringify({ delta }) })
        }
        if (!stream.aborted) {
          const latest = quota(profile(db, userId, now()), runtime.read())
          await stream.writeSSE({ data: JSON.stringify({ done: true, quota: latest }) })
        }
      } catch {
        if (!delivered && !stream.aborted) refund()
        if (!stream.aborted) await stream.writeSSE({ data: JSON.stringify({ error: 'AI 响应中断，请稍后重试' }) })
      } finally {
        controller.abort()
      }
    })
  })
}
