import { z } from 'zod'
import type { CloudAiToolCallDelta } from '../../../src/shared/contracts/ai.js'
import type { ReportedUsage } from './tokens.js'

// A single bounded request cannot use billions of tokens. Reject corrupt
// counters before weighting could push SQLite totals outside JS safe integers.
const tokenCount = z.uint32().nullish().catch(undefined)
const usage = z.object({
  prompt_tokens: tokenCount, completion_tokens: tokenCount, total_tokens: tokenCount,
  input_tokens: tokenCount, output_tokens: tokenCount,
  prompt_cache_hit_tokens: tokenCount,
  cache_read_input_tokens: tokenCount,
  prompt_tokens_details: z.object({ cached_tokens: tokenCount }).nullish().catch(undefined)
})

const toolCall = z.object({
  index: z.int().nonnegative(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish()
})

const completion = z.object({
  choices: z.array(z.object({
    delta: z.object({ content: z.string().nullish(), tool_calls: z.array(toolCall).nullish() }).nullish(),
    finish_reason: z.string().nullish()
  })).optional(),
  usage: usage.nullish().catch(undefined),
  error: z.unknown().optional()
})

type UpstreamEvent =
  | { delta: string }
  | { toolCallDelta: CloudAiToolCallDelta }
  | { finishReason: string }
  | { usage: ReportedUsage }

function dataField(event: string): string {
  if (event.length > 1024 * 1024) throw new Error('AI 事件过大')
  return event.split(/\r\n|\r|\n/).filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart()).join('\n').trim()
}

// One provider event can span TCP chunks, including a split UTF-8 character.
async function* events(body: NonNullable<Response['body']>, signal: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  let pending = ''
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      const frames = pending.split(/\r\n\r\n|\n\n|\r\r/)
      pending = frames.pop()!
      for (const frame of frames) {
        const data = dataField(frame)
        if (data) yield data
      }
      if (pending.length > 1024 * 1024) throw new Error('AI 事件过大')
    }
    const tail = dataField(pending + decoder.decode())
    if (tail) yield tail
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
    reader.releaseLock()
  }
}

export async function* deltas(body: NonNullable<Response['body']>, signal: AbortSignal): AsyncGenerator<UpstreamEvent> {
  let finished = false
  const reported: ReportedUsage = {}
  for await (const data of events(body, signal)) {
    if (data === '[DONE]') return
    const frame = completion.parse(JSON.parse(data))
    if (frame.error || (!frame.choices && !frame.usage)) throw new Error('AI 上游响应异常')
    // The usage event can follow finish_reason with an empty choices array.
    if (frame.usage) {
      const counts = frame.usage
      const input = counts.prompt_tokens ?? counts.input_tokens
      const output = counts.completion_tokens ?? counts.output_tokens
      const cached = counts.prompt_tokens_details?.cached_tokens ??
        counts.prompt_cache_hit_tokens ??
        counts.cache_read_input_tokens
      if (input != null) reported.inputTokens = input
      if (cached != null) reported.cachedInputTokens = cached
      if (output != null) reported.outputTokens = output
      if (counts.total_tokens != null) reported.totalTokens = counts.total_tokens
      if (!frame.choices?.length && (input != null || output != null)) finished = true
      yield { usage: { ...reported } }
    }
    const choice = frame.choices?.[0]
    if (choice?.delta?.content) yield { delta: choice.delta.content }
    for (const call of choice?.delta?.tool_calls ?? []) {
      yield { toolCallDelta: {
        index: call.index, id: call.id ?? undefined, name: call.function?.name ?? undefined,
        argumentsDelta: call.function?.arguments ?? undefined
      } }
    }
    if (choice?.finish_reason) {
      finished = true
      yield { finishReason: choice.finish_reason }
    }
  }
  if (!finished) throw new Error('AI 响应提前结束')
}
