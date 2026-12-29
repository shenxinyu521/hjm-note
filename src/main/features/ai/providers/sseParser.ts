import { z } from 'zod'
import type { AiCloudQuota, AiTokenUsage, CloudAiReasoningDelta, CloudAiToolCallDelta } from '../../../../shared/contracts/ai'
import { aiBillingCurrencies, aiCloudModelOptionSchema } from '../../../../shared/contracts/sync'

export type StreamProtocol = 'openai' | 'anthropic' | 'cloud'
export interface StreamResult { quota?: AiCloudQuota; usage?: AiTokenUsage }
export type TextStream = AsyncGenerator<string, StreamResult, void>
export type AiStream = AsyncGenerator<string | CloudAiToolCallDelta | CloudAiReasoningDelta, StreamResult, void>
type Body = NonNullable<Response['body']>
const maxFrameLength = 1_048_576
const count = z.int().nonnegative()
export const cloudQuotaSchema = z.object({
  enabled: z.boolean(), usedToday: count, dailyLimit: count, model: z.string(),
  defaultModel: z.string().optional(),
  models: z.array(aiCloudModelOptionSchema).optional(),
  dailyTokenLimit: count.optional(), usedTokensToday: count.optional(), inputTokensToday: count.optional(),
  outputTokensToday: count.optional(), cachedInputTokensToday: count.optional(), bonusTokens: count.optional(),
  unlimited: z.boolean().optional(), outputTokenWeight: z.number().nonnegative().optional(),
  maxStepsPerRun: count.optional(), estimatedCostCnyToday: z.number().nonnegative().optional(),
  currency: z.enum(aiBillingCurrencies).optional(), creditBalance: z.number().nonnegative().optional(),
  creditSpentToday: z.number().nonnegative().optional(), creditSpentTotal: z.number().nonnegative().optional()
})
export const tokenUsageSchema = z.object({
  inputTokens: count, outputTokens: count, totalTokens: count,
  cachedInputTokens: count.optional(), billedTokens: count.optional(),
  cost: z.number().nonnegative().optional(), currency: z.enum(aiBillingCurrencies).optional(),
  estimated: z.boolean().optional()
})
const cloudDone = z.object({ usage: tokenUsageSchema.optional(), quota: cloudQuotaSchema.optional() })
const toolDelta = z.object({
  index: count.max(31), id: z.string().max(128).optional(),
  name: z.string().max(128).optional(), argumentsDelta: z.string().max(64_000).optional()
})
const openAiUsage = z.object({
  prompt_tokens: count, completion_tokens: count, total_tokens: count.optional(),
  prompt_cache_hit_tokens: count.optional(), cache_read_input_tokens: count.optional(),
  prompt_tokens_details: z.object({ cached_tokens: count.optional() }).optional()
})

/** Only messages written locally may cross the process boundary. */
export class AiStreamError extends Error {}

function invalidFrame(): never {
  throw new AiStreamError('模型返回的数据格式异常，请检查接口地址和模型')
}

// One decoder per response. A transport chunk can end inside a glyph or between CR and LF.
async function* lines(body: Body, signal?: AbortSignal) {
  const reader = body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let tail = ''
  let skipLF = false
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      let chunk: string
      try { chunk = decoder.decode(value, { stream: !done }) } catch { invalidFrame() }
      let start = 0
      for (let i = 0; i < chunk.length; i++) {
        const char = chunk[i]
        if (skipLF) {
          skipLF = false
          if (char === '\n') { start = i + 1; continue }
        }
        if (char !== '\r' && char !== '\n') continue
        if (tail.length + i - start > maxFrameLength) invalidFrame()
        yield tail + chunk.slice(start, i)
        // One read may already contain many deltas when a consumer pauses or aborts.
        signal?.throwIfAborted()
        tail = ''
        start = i + 1
        skipLF = char === '\r'
      }
      tail += chunk.slice(start)
      if (tail.length > maxFrameLength) invalidFrame()
      if (done) break
    }
    if (tail) yield tail
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export async function* parseSse(body: Body, signal?: AbortSignal) {
  let event = ''
  let data: string[] = []
  let length = 0
  for await (const line of lines(body, signal)) {
    if (line === '') {
      if (data.length) yield { event, data: data.join('\n') }
      event = ''
      data = []
      length = 0
      continue
    }
    if (line.startsWith(':')) continue
    const colon = line.indexOf(':')
    const field = colon < 0 ? line : line.slice(0, colon)
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'event') event = value
    if (field === 'data') {
      length += value.length + 1
      if (length > maxFrameLength) invalidFrame()
      data.push(value)
    }
  }
  if (data.length) yield { event, data: data.join('\n') }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function parseObject(data: string) {
  let value: unknown
  try { value = JSON.parse(data) } catch { invalidFrame() }
  if (!record(value)) invalidFrame()
  return value
}

export const visionUnsupported = '当前所选模型不支持图片识别，请切换支持视觉的模型（如 GPT-4o / Claude / Qwen-VL）后重试'

export function isVisionError(error: unknown) {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return /(?:image[_ ]?url|image[s]?|vision|multimodal|图[像片]|视觉|多模态)/i.test(text) &&
    /(?:not (?:supported|support|allow|accept|enabled|available)|unsupported|only support|cannot|invalid content type|不支持|无法|不具备|仅支持)/i.test(text)
}

function reportedError(error: unknown): never {
  if (isVisionError(record(error) ? error.message : error)) throw new AiStreamError(visionUnsupported)
  throw new AiStreamError('模型服务中断了生成，请检查所选模型或稍后重试')
}

export async function* parseAiStream(body: Body, protocol: StreamProtocol, signal?: AbortSignal): AiStream {
  let finished = false
  const result: StreamResult = {}
  let inputTokens: number | undefined
  let cachedInputTokens: number | undefined
  for await (const { event, data } of parseSse(body, signal)) {
    if (event === 'error') reportedError(data)
    if (event === 'ping' || !data.trim()) continue
    if (protocol === 'openai' && data.trim() === '[DONE]') return result
    const item = parseObject(data)
    if (item.error || item.type === 'error') reportedError(item.error)
    if (protocol === 'cloud') {
      if (typeof item.reasoningDelta === 'string' && item.reasoningDelta) {
        yield { reasoningDelta: item.reasoningDelta }
        signal?.throwIfAborted()
      }
      if (typeof item.delta === 'string' && item.delta) yield item.delta
      signal?.throwIfAborted()
      if (item.toolCallDelta !== undefined) {
        const parsed = toolDelta.safeParse(item.toolCallDelta)
        if (!parsed.success) invalidFrame()
        yield parsed.data
        signal?.throwIfAborted()
      }
      if (item.done === true) {
        const parsed = cloudDone.safeParse(item)
        if (!parsed.success) invalidFrame()
        return parsed.data
      }
    } else if (protocol === 'anthropic') {
      const type = item.type ?? event
      if (type === 'message_stop') return result
      if (type === 'message_start' && record(item.message) && record(item.message.usage)) {
        const baseInput = count.safeParse(item.message.usage.input_tokens).data
        const cacheRead = count.safeParse(item.message.usage.cache_read_input_tokens).data ?? 0
        const cacheCreation = count.safeParse(item.message.usage.cache_creation_input_tokens).data ?? 0
        if (baseInput !== undefined) {
          inputTokens = baseInput + cacheRead + cacheCreation
          cachedInputTokens = cacheRead > 0 ? cacheRead : undefined
        }
      }
      // Anthropic reports cumulative output, not the increment for this delta.
      if (type === 'message_delta' && record(item.usage) && inputTokens !== undefined) {
        const outputTokens = count.safeParse(item.usage.output_tokens).data
        if (outputTokens !== undefined) {
          result.usage = {
            inputTokens, outputTokens, totalTokens: inputTokens + outputTokens,
            ...(cachedInputTokens ? { cachedInputTokens } : {})
          }
        }
      }
      if (type === 'content_block_delta' && record(item.delta) &&
          typeof item.delta.text === 'string' && item.delta.text) yield item.delta.text
    } else {
      // The usage trailer normally has choices: [] and follows finish_reason.
      if (item.usage != null) {
        const usage = openAiUsage.safeParse(item.usage)
        if (usage.success) {
          const {
            prompt_tokens: promptTokens, completion_tokens: outputTokens, total_tokens,
            prompt_tokens_details, prompt_cache_hit_tokens, cache_read_input_tokens
          } = usage.data
          const cached = prompt_tokens_details?.cached_tokens ?? prompt_cache_hit_tokens ?? cache_read_input_tokens
          const boundedCached = cached !== undefined && cached > 0 ? Math.min(promptTokens, cached) : undefined
          result.usage = {
            inputTokens: promptTokens, outputTokens, totalTokens: total_tokens ?? promptTokens + outputTokens,
            ...(boundedCached !== undefined ? { cachedInputTokens: boundedCached } : {})
          }
        }
      }
      const choice: unknown = Array.isArray(item.choices) ? item.choices[0] : undefined
      if (!record(choice)) continue
      if (record(choice.delta)) {
        const reasoning = typeof choice.delta.reasoning_content === 'string' ? choice.delta.reasoning_content
          : typeof choice.delta.reasoning === 'string' ? choice.delta.reasoning : ''
        if (reasoning) yield { reasoningDelta: reasoning }
        if (typeof choice.delta.content === 'string' && choice.delta.content) {
          yield choice.delta.content
        }
      }
      if (choice.finish_reason) finished = true
    }
  }
  if (finished) return result
  throw new AiStreamError('生成意外中断，请检查连接后重试')
}
