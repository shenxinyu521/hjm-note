import type { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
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
import {
  buildResponsesRequestBody, buildUpstreamRequestBody, deltas, responsesDeltas, usesResponsesApi
} from './upstream.js'

function plainChat(input: CloudAiStreamRequest): boolean {
  return !input.runId && input.stepIndex === undefined && !input.tools && !input.tool_choice &&
    !input.model && !input.reasoningEffort &&
    input.messages.every(m => m.role !== 'tool' && typeof m.content === 'string' &&
      !m.tool_calls && !m.tool_call_id && !m.name && !m.reasoning_content)
}

function legacyQuota({ enabled, usedToday, dailyLimit, model }: AiCloudQuota): AiCloudQuota {
  return { enabled, usedToday, dailyLimit, model }
}

// An error page can be arbitrarily large, fragmented, or never finish sending.
async function readErrorText(body: Response['body'], signal: AbortSignal): Promise<string> {
  if (!body || body.locked) return ''
  const reader = body.getReader()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(2000)])
  const cancel = () => { void reader.cancel().catch(() => {}) }
  deadline.addEventListener('abort', cancel, { once: true })
  try {
    const bytes = new Uint8Array(4096)
    let size = 0
    while (size < bytes.length && !deadline.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, bytes.length - size)
      bytes.set(chunk, size)
      size += chunk.byteLength
    }
    return new TextDecoder().decode(bytes.subarray(0, size))
  } catch {
    return ''
  } finally {
    deadline.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

const errorField = z.string().catch('')
const errorEnvelope = z.object({
  error: z.object({ code: errorField, type: errorField, param: errorField, message: errorField })
})

function upstreamFields(text: string) {
  if (text) {
    try { return errorEnvelope.parse(JSON.parse(text)).error } catch { /* non-JSON gateway or truncated body */ }
  }
  // Plain text is only a hint for the fixed messages below.
  return { code: '', type: '', param: '', message: text }
}

// Even identifier-shaped strings can be credentials or echoed user input.
const diagnosticTokens = new Set([
  'invalid_request_error', 'invalid_request', 'unsupported_parameter', 'unsupported_value', 'invalid_value',
  'context_length_exceeded', 'model_not_found', 'invalid_model', 'not_found_error', 'invalid_api_key',
  'authentication_error', 'permission_denied', 'permission_error', 'rate_limit_exceeded', 'rate_limit_error',
  'insufficient_quota', 'server_error', 'api_error', 'model', 'messages', 'tools', 'tool_choice',
  'stream_options', 'max_tokens', 'max_completion_tokens', 'temperature', 'reasoning_effort',
  'reasoning', 'max_output_tokens', 'input', 'instructions'
])

function diagnosticToken(value: string) {
  const token = value.toLowerCase()
  return diagnosticTokens.has(token) ? token : null
}

function diagnosticModel(id: string, apiKey: string) {
  if (id.includes(apiKey) || /(?:^|[/:@])sk-/i.test(id) || !/^[a-z0-9._:/@-]{1,128}$/i.test(id)) return '[redacted]'
  return id
}

function streamErrorType(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return signal.reason?.name === 'TimeoutError' ? 'timeout' : 'aborted'
  if (error instanceof SyntaxError) return 'invalid_json'
  if (error instanceof z.ZodError) return 'invalid_frame'
  return 'stream_error'
}

function upstreamMessage(status: number | null, hint: string): string {
  if (status === null) return '无法连接 AI 上游服务，请检查服务器网络与 API 地址'
  if (status === 401 || status === 403) return 'AI 上游密钥无效或无权访问该模型（401），请在管理后台检查 API Key'
  if (status === 404) return 'AI 上游未找到该模型或接口路径（404），请检查模型 ID 与 API 地址'
  if (status === 400 || status === 422) {
    if (/context_length|maximum context|too long/i.test(hint)) return '发送内容超过模型上下文上限（400），请缩短对话后重试'
    if (/model_not_found|does not exist|invalid_model/i.test(hint)) return 'AI 上游未找到该模型（400），请检查模型 ID 是否正确'
    if (/unsupported_parameter|max_tokens|max_completion_tokens|reasoning_effort|temperature/i.test(hint)) {
      return 'AI 上游不支持当前模型参数（400），请调整推理等级或检查模型配置'
    }
    return 'AI 上游拒绝了本次请求（400），请检查模型 ID 与接口兼容性'
  }
  if (status === 429) return 'AI 上游限流或上游账户额度不足（429），请稍后重试或检查上游余额'
  return 'AI 上游服务暂时异常，请稍后重试'
}

export function aiRoutes(api: Hono<CloudEnv>, s: Services): void {
  const { db, runtime, now } = s
  const ledger = new UsageLedger(db)
  const quota = (userId: string) => {
    const settings = runtime.read()
    return ledger.quota(userId, dayKey(now()), settings, runtime.availableModels(settings))
  }
  api.get('/ai/quota', c => {
    const current = quota(c.get('principal').userId)
    return c.json(legacyJson(c) ? legacyQuota(current) : current)
  })

  api.post('/ai/chat/stream', async c => {
    const input = await jsonBody(c, cloudAiStreamRequestSchema, 12 * 1024 ** 2)
    const { userId } = authenticate(c, s)
    const legacy = legacyJson(c) && plainChat(input)
    const settings = runtime.read()
    const resolved = runtime.resolveModel(input.model, settings)
    const hold = ledger.reserve(userId, input, settings, now(), legacy, resolved.model)
    const controller = new AbortController()
    const signal = AbortSignal.any([c.req.raw.signal, controller.signal, AbortSignal.timeout(175_000)])
    const context = { provider: resolved.provider.id, model: diagnosticModel(resolved.model.id, resolved.apiKey) }
    const useResponses = usesResponsesApi(resolved.provider)
    let response: Response | undefined
    let transportFailure: 'timeout' | 'network_error' | undefined
    try {
      const endpoint = resolved.provider.baseUrl.replace(/\/+$/, '') + (useResponses ? '/responses' : '/chat/completions')
      const upstreamBody = useResponses
        ? buildResponsesRequestBody(input, resolved.model, resolved.provider.id, resolved.provider.baseUrl)
        : buildUpstreamRequestBody(input, resolved.model, resolved.provider.id, resolved.provider.baseUrl, legacy)
      response = await s.fetchImpl(endpoint, {
        method: 'POST', signal, redirect: 'error',
        headers: { Authorization: 'Bearer ' + resolved.apiKey, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(upstreamBody)
      })
    } catch (error) {
      transportFailure = error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network_error'
    }
    if (!response?.ok || !response.body) {
      // Release the hold before waiting for a possibly slow error page.
      ledger.refund(hold, now())
      const httpStatus = response?.status ?? null
      const text = await readErrorText(response?.body ?? null, signal)
      controller.abort()
      const { code, type, param, message } = upstreamFields(text)
      console.error('[cloud-ai] upstream error', JSON.stringify({
        ...context, httpStatus, code: diagnosticToken(code),
        type: transportFailure ?? diagnosticToken(type), param: diagnosticToken(param)
      }))
      throw new ApiError(502, upstreamMessage(httpStatus, [code, type, param, message].join(' ')))
    }
    const body = response.body

    c.header('X-Accel-Buffering', 'no')
    return streamSSE(c, async stream => {
      stream.onAbort(() => controller.abort())
      const send = (data: object) => stream.writeSSE({ data: JSON.stringify(data) })
      const output = new TextTokenCounter()
      let reported: ReportedUsage = {}
      let finishReason: string | undefined
      let settled: AiTokenUsage | undefined
      let billable = false
      const requestTime = now()
      try {
        try {
          const streamEvents = useResponses ? responsesDeltas(body, signal) : deltas(body, signal)
          for await (const event of streamEvents) {
            signal.throwIfAborted()
            if ('usage' in event) {
              reported = event.usage
            } else if ('finishReason' in event) {
              finishReason = event.finishReason
            } else if ('reasoningDelta' in event) {
              output.add(event.reasoningDelta)
              billable = true
              if (!legacy) await send(event)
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
            const charge = measureUsage(input, output, reported, settings, { model: resolved.model, now: requestTime })
            ledger.settleUsage(hold, settings, charge, now(), resolved.model.id)
            settled = charge.usage
          }
        }
        if (!settled) throw new Error('AI 未返回有效内容')
        if (!stream.aborted) {
          const latest = quota(userId)
          await send(legacy ? { done: true, quota: legacyQuota(latest) } :
            { done: true, finishReason, usage: settled, quota: latest })
        }
      } catch (error) {
        // Parser exceptions may include a fragment of the response in their message.
        console.error('[cloud-ai] stream error', JSON.stringify({
          ...context, httpStatus: response.status, type: streamErrorType(error, signal)
        }))
        if (!settled) ledger.refund(hold, now())
        if (!stream.aborted) await send({ error: 'AI 响应中断，请稍后重试' })
      } finally {
        controller.abort()
      }
    })
  })
}
