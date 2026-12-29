import {
  cloudAiStreamRequestSchema, type AiChatMessage, type AiCloudQuota, type AiReasoningEffort,
  type ByokPreset, type CloudAiStreamRequest
} from '../../../../shared/contracts/ai'
import { normalizeEndpoint } from './aiSettingsStore'
import { AiStreamError, cloudQuotaSchema, parseAiStream, isVisionError, visionUnsupported, type AiStream, type StreamProtocol, type TextStream } from './sseParser'

export interface TransportOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
}
export interface CloudAuth { serverUrl: string; accessToken: string }
interface ChatOptions {
  messages: AiChatMessage[]
  temperature?: number
  maxTokens?: number
  model?: string
  reasoningEffort?: AiReasoningEffort
}
interface Model { baseUrl: string; model: string }
interface Byok extends Model { apiKey: string }
export type ProviderOptions = TransportOptions & (
  | ({ provider: 'cloud' } & CloudAuth)
  | ({ provider: 'byok'; preset: ByokPreset } & Byok)
)

export const loginRequired = '请先登录 HJM·Cloud 账号，或在设置中切换为自带 API Key'
const quotaReached = '今日云端 Token 额度已用完，可明天继续、联系管理员增加额度包或切换自带 API Key'
const creditExhausted = '云端 AI 余额不足，请联系管理员充值或切换自带 API Key'
const cloudDisabled = '云端 AI 体验暂未开放，请切换自带 API Key'
const timeout = '连接超时，请检查网络或稍后重试'

function httpError(status: number, protocol: StreamProtocol) {
  const cloud = protocol === 'cloud'
  if (status === 401 || status === 403) {
    if (cloud) return 'HJM·Cloud 登录已失效，请重新登录'
    return 'API Key 无效或无权使用此模型，请在设置中检查密钥与模型权限'
  }
  if (status === 429) return cloud ? quotaReached : '模型请求过于频繁或额度不足，请稍后重试或检查服务额度'
  if (status === 408 || status === 504) return timeout
  if (cloud && status === 503) return cloudDisabled
  if (status >= 500) return '模型服务暂时不可用，请稍后重试'
  if (status === 404) return '未找到接口或模型，请检查地址和模型名称'
  if (status === 413) return '发送的内容过长，请缩短选区后重试'
  return '模型服务未接受请求，请检查接口地址、模型与参数'
}

function isTimeout(error: unknown) {
  if (!(error instanceof Error)) return false
  if (error.name === 'TimeoutError') return true
  return [error, error.cause].some(source => source && typeof source === 'object' && 'code' in source &&
    (source.code === 'ETIMEDOUT' || (typeof source.code === 'string' && /^UND_ERR_\w+_TIMEOUT$/.test(source.code))))
}

export function safeAiError(error: unknown): string {
  if (error instanceof AiStreamError) return error.message
  if (isTimeout(error)) return timeout
  if (isVisionError(error)) return visionUnsupported
  return '无法连接模型服务，请检查网络和接口地址'
}

function endpoint(baseUrl: string) {
  try { return normalizeEndpoint(baseUrl) }
  catch { throw new AiStreamError('接口地址无效，请检查设置') }
}

function requireKey(key: string) {
  if (!key.trim()) throw new AiStreamError('请先在设置中为当前接口保存 API Key')
  return key.trim()
}

function cloudHeaders(token: string) {
  if (!token.trim()) throw new AiStreamError(loginRequired)
  return { Authorization: 'Bearer ' + token }
}

// Also stop waiting for injected transports or credentials which don't themselves accept a signal.
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function deadline(options: TransportOptions, duration: number) {
  const timer = AbortSignal.timeout(options.timeoutMs ?? duration)
  return options.signal ? AbortSignal.any([options.signal, timer]) : timer
}

function failure(error: unknown, signal: AbortSignal) {
  if (signal.aborted && signal.reason?.name !== 'TimeoutError') return signal.reason
  return new AiStreamError(safeAiError(signal.aborted ? signal.reason : error))
}

async function request(options: TransportOptions, signal: AbortSignal, protocol: StreamProtocol,
  url: string, headers: Record<string, string>, body?: object) {
  signal.throwIfAborted()
  const response = await abortable((options.fetchImpl ?? fetch)(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error', signal
  }), signal)
  if (!response.ok) {
    // Never forward the upstream response (it can echo credentials or the prompt).
    if ([400, 422, 429].includes(response.status) && response.body) {
      const reader = response.body.getReader()
      try {
        const chunk = await abortable(reader.read(), signal)
        const hint = new TextDecoder().decode(chunk.value?.subarray(0, 4096))
        if (isVisionError(hint)) throw new AiStreamError(visionUnsupported)
        if (protocol === 'cloud' && /最大步数|step.limit/i.test(hint)) {
          throw new AiStreamError('单次 Agent 任务已达到最大步数上限')
        }
        if (protocol === 'cloud' && /余额不足|余额已用完|credit/i.test(hint)) {
          throw new AiStreamError(creditExhausted)
        }
      } finally { void reader.cancel().catch(() => {}) }
    } else void response.body?.cancel().catch(() => {})
    throw new AiStreamError(httpError(response.status, protocol))
  }
  return response
}

async function* stream(options: TransportOptions, protocol: StreamProtocol,
  url: string, headers: Record<string, string>, body: object): AiStream {
  const signal = deadline(options, 180_000)
  try {
    const response = await request(options, signal, protocol, url, headers, body)
    if (!response.body) throw new AiStreamError('模型未返回内容，请重试')
    return yield* parseAiStream(response.body, protocol, signal)
  } catch (error) { throw failure(error, signal) }
}

export async function* streamCloudProxy(options: TransportOptions & CloudAiStreamRequest & CloudAuth): AiStream {
  const {
    messages, model, reasoningEffort, temperature, maxTokens, serverUrl, accessToken,
    tools, tool_choice, runId, stepIndex
  } = options
  const input = cloudAiStreamRequestSchema.safeParse({
    messages,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    temperature, maxTokens, tools, tool_choice, runId, stepIndex
  })
  if (!input.success) throw new AiStreamError('云端请求超出限制，请缩短内容或检查生成参数')
  return yield* stream(options, 'cloud', endpoint(serverUrl) + '/api/v1/ai/chat/stream',
    cloudHeaders(accessToken), input.data)
}

export async function* streamOpenAiCompatible(options: TransportOptions & ChatOptions & Byok): AiStream {
  const { messages, temperature, maxTokens, baseUrl, model, apiKey, reasoningEffort } = options
  const body: Record<string, unknown> = {
    messages, model, temperature, max_tokens: maxTokens, stream: true, stream_options: { include_usage: true }
  }
  if (reasoningEffort) {
    const isDeepSeek = baseUrl.toLowerCase().includes('deepseek.com')
    if (isDeepSeek) {
      if (reasoningEffort === 'none') {
        body.thinking = { type: 'disabled' }
      } else {
        body.thinking = { type: 'enabled' }
        body.reasoning_effort = reasoningEffort === 'medium' ? 'high' : reasoningEffort
        delete body.temperature
      }
    } else if (reasoningEffort !== 'none') {
      body.reasoning_effort = reasoningEffort === 'max' ? 'high' : reasoningEffort
      delete body.temperature
    }
  }
  return yield* stream(options, 'openai', endpoint(baseUrl) + '/chat/completions',
    { Authorization: 'Bearer ' + requireKey(apiKey) }, body)
}

export async function* streamAnthropic(options: TransportOptions & ChatOptions & Byok): AiStream {
  const { messages, temperature, maxTokens, baseUrl, model, apiKey } = options
  const system = messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n')
  return yield* stream(options, 'anthropic', endpoint(baseUrl) + '/messages',
    { 'x-api-key': requireKey(apiKey), 'anthropic-version': '2023-06-01' }, {
      system: system || undefined, messages: messages.filter(message => message.role !== 'system'),
      model, temperature, max_tokens: maxTokens ?? 4096, stream: true
    })
}

export async function* streamProvider(options: ProviderOptions & ChatOptions): TextStream {
  const source = options.provider === 'cloud' ? streamCloudProxy(options)
    : options.preset === 'anthropic' ? streamAnthropic(options) : streamOpenAiCompatible(options)
  try {
    while (true) {
      const next = await source.next()
      if (next.done) return next.value
      if (typeof next.value === 'string') {
        yield next.value
      } else if ('reasoningDelta' in next.value) {
        // Plain text streams (inline rewrites, quick summaries) omit chain-of-thought from output.
        continue
      } else {
        throw new AiStreamError('文本生成请求不支持工具调用')
      }
    }
  } finally { await source.return({}) }
}

async function getJson(options: TransportOptions, protocol: StreamProtocol, url: string, headers: Record<string, string>) {
  const signal = deadline(options, 15_000)
  try {
    const response = await request(options, signal, protocol, url, headers)
    return await abortable<unknown>(response.json(), signal)
  } catch (error) {
    if (error instanceof SyntaxError) throw new AiStreamError('服务返回的数据格式异常，请检查接口地址')
    throw failure(error, signal)
  }
}

export async function fetchCloudQuota(options: TransportOptions & CloudAuth): Promise<AiCloudQuota> {
  const data = await getJson(options, 'cloud', endpoint(options.serverUrl) + '/api/v1/ai/quota',
    cloudHeaders(options.accessToken))
  const quota = cloudQuotaSchema.safeParse(data)
  if (!quota.success) throw new AiStreamError('无法读取云端额度，请稍后刷新')
  return quota.data
}

export async function testProviderConnection(options: ProviderOptions) {
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  try {
    if (options.provider === 'cloud') {
      // Reading quota probes authentication without spending a daily generation.
      const quota = await fetchCloudQuota(options)
      if (!quota.enabled) throw new AiStreamError(cloudDisabled)
      if (!quota.unlimited) {
        if (quota.creditBalance !== undefined) {
          if (quota.creditBalance <= 0) throw new AiStreamError(creditExhausted)
        } else {
          const exhausted = quota.dailyTokenLimit !== undefined && quota.usedTokensToday !== undefined
            ? quota.usedTokensToday >= quota.dailyTokenLimit && !quota.bonusTokens
            : quota.usedToday >= quota.dailyLimit
          if (exhausted) throw new AiStreamError(quotaReached)
        }
      }
    } else {
      const probe = streamProvider({
        ...options, temperature: 0, maxTokens: 64, timeoutMs: options.timeoutMs ?? 20_000,
        messages: [{ role: 'user', content: '仅回复 OK' }]
      })
      const response = await probe.next()
      if (response.done) throw new AiStreamError('模型未返回内容，请检查模型名称')
      await probe.return({})
    }
    return { ok: true, message: '连接成功', latencyMs: elapsed() }
  } catch (error) {
    options.signal?.throwIfAborted()
    return { ok: false, message: safeAiError(error), latencyMs: elapsed() }
  }
}
