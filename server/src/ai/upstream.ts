import { z } from 'zod'
import type { CloudAiStreamRequest, CloudAiToolCallDelta } from '../../../src/shared/contracts/ai.js'
import {
  providerApiMode, type AdminAiProviderConfig, type AiCloudModelOption, type AiCloudProviderId
} from '../../../src/shared/contracts/sync.js'
import type { ReportedUsage } from './tokens.js'

// A single bounded request cannot use billions of tokens. Reject corrupt
// counters before weighting could push SQLite totals outside JS safe integers.
const tokenCount = z.uint32().nullish().catch(undefined)
const cacheDetails = z.object({ cached_tokens: tokenCount }).nullish().catch(undefined)
const usage = z.object({
  prompt_tokens: tokenCount, completion_tokens: tokenCount, total_tokens: tokenCount,
  input_tokens: tokenCount, output_tokens: tokenCount,
  prompt_cache_hit_tokens: tokenCount,
  cache_read_input_tokens: tokenCount,
  prompt_tokens_details: cacheDetails
})

const responseEvent = z.object({
  type: z.string(),
  delta: z.unknown().optional(),
  item_id: z.string().nullish(),
  output_index: z.int().nonnegative().nullish(),
  item: z.object({
    type: z.string(), id: z.string().nullish(), call_id: z.string().nullish(),
    name: z.string().nullish(), arguments: z.string().nullish()
  }).nullish().catch(undefined),
  response: z.object({
    usage: z.object({
      input_tokens: tokenCount, input_tokens_details: cacheDetails, output_tokens: tokenCount, total_tokens: tokenCount
    }).nullish().catch(undefined)
  }).nullish()
})

const toolCall = z.object({
  index: z.int().nonnegative(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish()
})

const completion = z.object({
  choices: z.array(z.object({
    delta: z.object({
      content: z.string().nullish(),
      reasoning_content: z.string().nullish(),
      reasoning: z.string().nullish(),
      tool_calls: z.array(toolCall).nullish()
    }).nullish(),
    finish_reason: z.string().nullish()
  })).nullish(),
  usage: usage.nullish().catch(undefined),
  error: z.unknown().optional()
})

type UpstreamEvent =
  | { reasoningDelta: string }
  | { delta: string }
  | { toolCallDelta: CloudAiToolCallDelta }
  | { finishReason: string }
  | { usage: ReportedUsage }

export function usesResponsesApi(provider: Pick<AdminAiProviderConfig, 'id' | 'apiMode'>): boolean {
  return providerApiMode(provider.id, provider.apiMode) === 'responses'
}

function modelCompatibility(modelId: string, providerId: AiCloudProviderId, baseUrl: string) {
  const url = baseUrl.toLowerCase()
  const isDeepSeek = providerId === 'deepseek' ||
    (providerId === 'custom' && (url.includes('deepseek') || /deepseek/i.test(modelId)))
  const isOpenAiReasoningModel = !isDeepSeek && /^(o[134](?:$|[-._])|gpt-[56](?:$|[-._]))/i.test(modelId)
  const usesMaxCompletionTokens = !isDeepSeek && (providerId === 'openai' || url.includes('openai.com') || isOpenAiReasoningModel)
  const requiresReasoning = !isDeepSeek && /^(o[134](?:$|[-._])|gpt-6\.[23](?:$|[-._]))/i.test(modelId)
  return { isDeepSeek, isOpenAiReasoningModel, usesMaxCompletionTokens, requiresReasoning }
}

function upstreamReasoningEffort(
  input: CloudAiStreamRequest, model: AiCloudModelOption, { isDeepSeek, requiresReasoning }: ReturnType<typeof modelCompatibility>
) {
  const effort = input.reasoningEffort
  if (!effort || model.supportsReasoning === false) return
  if (isDeepSeek) return effort === 'medium' ? 'high' : effort
  if (effort === 'none' && (requiresReasoning || !model.reasoningLevels?.includes('none'))) return
  return effort === 'max' ? 'high' : effort
}

export function buildResponsesRequestBody(
  input: CloudAiStreamRequest,
  model: AiCloudModelOption,
  providerId: AiCloudProviderId,
  baseUrl: string
): Record<string, unknown> {
  const compatibility = modelCompatibility(model.id, providerId, baseUrl)
  const instructions: string[] = []
  const items: Record<string, unknown>[] = []
  for (const message of input.messages) {
    const { role, content } = message
    if (role === 'user') {
      items.push({
        type: 'message', role,
        content: Array.isArray(content) ? content.map(part => part.type === 'text'
          ? { type: 'input_text', text: part.text }
          : { type: 'input_image', image_url: part.image_url.url }) : content ?? ''
      })
    } else if (role === 'tool') {
      items.push({
        type: 'function_call_output', call_id: message.tool_call_id ?? '',
        output: typeof content === 'string' ? content : ''
      })
    } else {
      const text = typeof content === 'string' ? content :
        (content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n\n')
      if (role === 'system') {
        if (text) instructions.push(text)
        continue
      }
      if (compatibility.isDeepSeek && message.reasoning_content) {
        items.push({ type: 'reasoning', content: [{ type: 'reasoning_text', text: message.reasoning_content }] })
      }
      if (text) items.push({ type: 'message', role, content: [{ type: 'output_text', text }] })
      for (const call of message.tool_calls ?? []) {
        items.push({
          type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments
        })
      }
    }
  }

  const body: Record<string, unknown> = {
    model: model.id, stream: true, max_output_tokens: input.maxTokens ?? 16_384, input: items
  }
  if (!compatibility.isDeepSeek) body.store = false
  if (instructions.length) body.instructions = instructions.join('\n\n')
  if (input.tools?.length) {
    body.tools = input.tools.map(({ function: fn }) => ({
      type: 'function', name: fn.name, ...(fn.description ? { description: fn.description } : {}), parameters: fn.parameters
    }))
  }
  const choice = input.tool_choice
  if (choice) body.tool_choice = typeof choice === 'string' ? choice : { type: 'function', name: choice.function.name }

  const effort = upstreamReasoningEffort(input, model, compatibility)
  // Requesting a reasoning summary can require organization verification.
  if (effort) body.reasoning = { effort }
  if (!compatibility.isOpenAiReasoningModel && (!effort || effort === 'none') && input.temperature !== undefined) {
    body.temperature = input.temperature
  }
  return body
}

export function buildUpstreamRequestBody(
  input: CloudAiStreamRequest,
  model: AiCloudModelOption,
  providerId: AiCloudProviderId,
  baseUrl: string,
  legacy: boolean
): Record<string, unknown> {
  const compatibility = modelCompatibility(model.id, providerId, baseUrl)
  const { isDeepSeek, isOpenAiReasoningModel, usesMaxCompletionTokens } = compatibility
  const body: Record<string, unknown> = {
    model: model.id,
    messages: input.messages,
    stream: true,
    tools: input.tools,
    tool_choice: input.tool_choice,
    stream_options: legacy ? undefined : { include_usage: true },
    ...(isOpenAiReasoningModel ? {} : { temperature: input.temperature }),
    // OpenAI counts hidden reasoning and visible output against the same limit.
    ...(usesMaxCompletionTokens
      ? { max_completion_tokens: input.maxTokens ?? 16_384 }
      : { max_tokens: input.maxTokens ?? 4096 })
  }
  const effort = upstreamReasoningEffort(input, model, compatibility)
  if (effort) {
    if (isDeepSeek) body.thinking = { type: effort === 'none' ? 'disabled' : 'enabled' }
    if (!isDeepSeek || effort !== 'none') body.reasoning_effort = effort
    if (effort !== 'none') delete body.temperature
  }
  return body
}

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
    // Some relays send null instead of an empty choices array on the usage trailer.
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
    const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning
    if (reasoning) yield { reasoningDelta: reasoning }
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

export async function* responsesDeltas(body: NonNullable<Response['body']>, signal: AbortSignal): AsyncGenerator<UpstreamEvent> {
  let finished = false
  // Responses indexes every output item, but the client indexes only function calls.
  const toolIndexByItemId = new Map<string, number>()
  const toolIndexByOutputIndex = new Map<number, number>()
  let nextToolIndex = 0
  function addTool(itemId?: string | null, outputIndex?: number | null) {
    const index = nextToolIndex++
    if (itemId) toolIndexByItemId.set(itemId, index)
    if (outputIndex != null) toolIndexByOutputIndex.set(outputIndex, index)
    return index
  }

  for await (const data of events(body, signal)) {
    if (data === '[DONE]') return
    const { type, delta, item, item_id, output_index, response } = responseEvent.parse(JSON.parse(data))
    if (type === 'response.output_text.delta') {
      if (typeof delta === 'string' && delta) yield { delta }
    } else if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      if (typeof delta === 'string' && delta) yield { reasoningDelta: delta }
    } else if (type === 'response.output_item.added' && item?.type === 'function_call') {
      yield { toolCallDelta: {
        index: addTool(item.id, output_index), id: item.call_id || item.id || undefined,
        name: item.name || undefined, argumentsDelta: item.arguments || undefined
      } }
    } else if (type === 'response.function_call_arguments.delta' && typeof delta === 'string' && delta) {
      const index = (item_id ? toolIndexByItemId.get(item_id) : undefined) ??
        (output_index != null ? toolIndexByOutputIndex.get(output_index) : undefined) ??
        addTool(item_id, output_index)
      yield { toolCallDelta: { index, argumentsDelta: delta } }
    } else if (type === 'response.completed' || type === 'response.incomplete') {
      const counts = response?.usage
      if (counts) {
        const reported: ReportedUsage = {}
        const cached = counts.input_tokens_details?.cached_tokens
        if (counts.input_tokens != null) reported.inputTokens = counts.input_tokens
        if (cached != null) reported.cachedInputTokens = cached
        if (counts.output_tokens != null) reported.outputTokens = counts.output_tokens
        if (counts.total_tokens != null) reported.totalTokens = counts.total_tokens
        yield { usage: reported }
      }
      finished = true
      yield { finishReason: type === 'response.incomplete' ? 'length' : nextToolIndex > 0 ? 'tool_calls' : 'stop' }
    } else if (type === 'response.failed' || type === 'error') {
      throw new Error('AI 上游响应异常')
    }
  }
  if (!finished) throw new Error('AI 响应提前结束')
}
