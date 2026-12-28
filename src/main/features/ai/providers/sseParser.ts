import { z } from 'zod'
import type { AiCloudQuota } from '../../../../shared/contracts/ai'

export type StreamProtocol = 'openai' | 'anthropic' | 'cloud' | 'ollama'
export type TextStream = AsyncGenerator<string, { quota?: AiCloudQuota }, void>
type Body = NonNullable<Response['body']>
const maxFrameLength = 1_048_576
export const cloudQuotaSchema = z.object({
  enabled: z.boolean(), usedToday: z.int().nonnegative(), dailyLimit: z.int().nonnegative(), model: z.string()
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

export async function* parseNdjson(body: Body, signal?: AbortSignal) {
  for await (const line of lines(body, signal)) {
    if (line.trim()) yield parseObject(line)
  }
}

function reportedError(): never {
  throw new AiStreamError('模型服务中断了生成，请检查所选模型或稍后重试')
}

export async function* parseAiStream(body: Body, protocol: StreamProtocol, signal?: AbortSignal): TextStream {
  if (protocol === 'ollama') {
    for await (const item of parseNdjson(body, signal)) {
      if (item.error) reportedError()
      if (record(item.message) && typeof item.message.content === 'string' && item.message.content) {
        yield item.message.content
      }
      signal?.throwIfAborted()
      if (item.done === true) return {}
    }
  } else {
    let finished = false
    for await (const { event, data } of parseSse(body, signal)) {
      if (event === 'error') reportedError()
      if (event === 'ping' || !data.trim()) continue
      if (protocol === 'openai' && data.trim() === '[DONE]') return {}
      const item = parseObject(data)
      if (item.error || item.type === 'error') reportedError()
      if (protocol === 'cloud') {
        if (typeof item.delta === 'string' && item.delta) yield item.delta
        signal?.throwIfAborted()
        if (item.done === true) {
          if (item.quota === undefined) return {}
          const quota = cloudQuotaSchema.safeParse(item.quota)
          if (!quota.success) invalidFrame()
          return { quota: quota.data }
        }
      } else if (protocol === 'anthropic') {
        const type = item.type ?? event
        if (type === 'message_stop') return {}
        if (type === 'content_block_delta' && record(item.delta) &&
            typeof item.delta.text === 'string' && item.delta.text) yield item.delta.text
      } else {
        const choice: unknown = Array.isArray(item.choices) ? item.choices[0] : undefined
        if (!record(choice)) continue
        if (record(choice.delta) && typeof choice.delta.content === 'string' && choice.delta.content) {
          yield choice.delta.content
        }
        if (choice.finish_reason) finished = true
      }
    }
    if (finished) return {}
  }
  // Never mark a broken connection as a successful replacement for the user's selection.
  throw new AiStreamError('生成意外中断，请检查连接后重试')
}
