import type { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import {
  cloudAiStreamRequestSchema, type AiCloudQuota, type AiTokenUsage, type CloudAiStreamRequest
} from '../../../src/shared/contracts/ai.js'
import { authenticate } from '../auth/accounts.js'
import { dayKey } from '../db/runtime.js'
import { ApiError, jsonBody, legacyJson } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'
import { UsageLedger } from './ledger.js'
import { measureUsage, TextTokenCounter, type ReportedUsage } from './tokens.js'
import { deltas } from './upstream.js'

function plainChat(input: CloudAiStreamRequest): boolean {
  return !input.runId && input.stepIndex === undefined && !input.tools && !input.tool_choice &&
    input.messages.every(m => m.role !== 'tool' && typeof m.content === 'string' &&
      !m.tool_calls && !m.tool_call_id && !m.name)
}

function legacyQuota({ enabled, usedToday, dailyLimit, model }: AiCloudQuota): AiCloudQuota {
  return { enabled, usedToday, dailyLimit, model }
}

export function aiRoutes(api: Hono<CloudEnv>, s: Services): void {
  const { db, runtime, now } = s
  const ledger = new UsageLedger(db)
  const quota = (userId: string) => ledger.quota(userId, dayKey(now()), runtime.read())
  api.get('/ai/quota', c => {
    const current = quota(c.get('principal').userId)
    return c.json(legacyJson(c) ? legacyQuota(current) : current)
  })

  api.post('/ai/chat/stream', async c => {
    const input = await jsonBody(c, cloudAiStreamRequestSchema, 12 * 1024 ** 2)
    const { userId } = authenticate(c, s)
    const legacy = legacyJson(c) && plainChat(input)
    const settings = runtime.read()
    const key = runtime.upstreamKey()
    const hold = ledger.reserve(userId, input, settings, now(), legacy)
    const controller = new AbortController()
    const signal = AbortSignal.any([c.req.raw.signal, controller.signal, AbortSignal.timeout(175_000)])
    let body: NonNullable<Response['body']>
    try {
      const endpoint = settings.aiUpstreamBaseUrl.replace(/\/+$/, '') + '/chat/completions'
      const response = await s.fetchImpl(endpoint, {
        method: 'POST', signal, redirect: 'error',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({
          model: settings.aiUpstreamModel, messages: input.messages, stream: true,
          tools: input.tools, tool_choice: input.tool_choice,
          stream_options: legacy ? undefined : { include_usage: true },
          temperature: input.temperature, max_tokens: input.maxTokens ?? 4096
        })
      })
      if (!response.ok || !response.body) {
        void response.body?.cancel().catch(() => {})
        throw new Error('上游拒绝请求')
      }
      body = response.body
    } catch {
      controller.abort()
      ledger.refund(hold, now())
      throw new ApiError(502, 'AI 上游暂不可用，本次未扣减额度')
    }

    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async stream => {
      stream.onAbort(() => controller.abort())
      const send = (data: object) => stream.writeSSE({ data: JSON.stringify(data) })
      const output = new TextTokenCounter()
      let reported: ReportedUsage = {}
      let finishReason: string | undefined
      let settled: AiTokenUsage | undefined
      let billable = false
      try {
        try {
          for await (const event of deltas(body, signal)) {
            signal.throwIfAborted()
            if ('usage' in event) {
              reported = event.usage
            } else if ('finishReason' in event) {
              finishReason = event.finishReason
            } else {
              if ('delta' in event) output.add(event.delta)
              else {
                const call = event.toolCallDelta
                output.add(call.name ?? '')
                output.add(call.argumentsDelta ?? '')
              }
              billable = true
              await send(event)
            }
          }
          // A model can exhaust its output budget before emitting visible text.
          if (reported.inputTokens || reported.outputTokens) billable = true
        } finally {
          // Partial generations cost tokens even if the client cancels or the upstream fails.
          if (billable) {
            const charge = measureUsage(input, output, reported, settings)
            ledger.settleUsage(hold, settings, charge, now())
            settled = charge.usage
          }
        }
        if (!settled) throw new Error('AI 未返回有效内容')
        if (!stream.aborted) {
          const latest = quota(userId)
          await send(legacy ? { done: true, quota: legacyQuota(latest) } :
            { done: true, finishReason, usage: settled, quota: latest })
        }
      } catch {
        if (!settled) ledger.refund(hold, now())
        if (!stream.aborted) await send({ error: 'AI 响应中断，请稍后重试' })
      } finally {
        controller.abort()
      }
    })
  })
}
