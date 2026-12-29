import type {
  AiTokenUsage, AiToolDefinition, CloudAiMessage, CloudAiStreamRequest
} from '../../../src/shared/contracts/ai.js'
import type { AiCloudModelOption } from '../../../src/shared/contracts/sync.js'
import type { RuntimeSettings } from '../config.js'

/** DeepSeek Beijing time (UTC+8) peak hours: Mon-Fri 09:00-12:00 and 14:00-18:00. All other hours are 50% off. */
export function isDeepSeekOffPeak(now: number): boolean {
  const bj = new Date(now + 8 * 3600_000)
  const day = bj.getUTCDay()
  const hour = bj.getUTCHours()
  const weekday = day >= 1 && day <= 5
  const peakHour = (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
  return !(weekday && peakHour)
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff01-\uff60]/u

// Accumulate hundredths so rounding is independent of SSE fragment boundaries.
export class TextTokenCounter {
  private units = 0

  add(text: string): void {
    for (const char of text) {
      this.units += char.charCodeAt(0) < 128 ? 28 : cjk.test(char) ? 150 : 100
    }
  }

  tokens(): number {
    return Math.ceil(this.units / 100)
  }
}

export function estimateTokensFromText(text: string): number {
  const counter = new TextTokenCounter()
  counter.add(text)
  return counter.tokens()
}

export function estimateTokensFromMessages(messages: readonly CloudAiMessage[], tools?: readonly AiToolDefinition[]): number {
  const counter = new TextTokenCounter()
  let images = 0
  for (const message of messages) {
    if (typeof message.content === 'string') counter.add(message.content)
    else for (const part of message.content ?? []) {
      if (part.type === 'image_url') images++
      else counter.add(part.text)
    }
    if (message.reasoning_content) counter.add(message.reasoning_content)
    if (message.name) counter.add(message.name)
    if (message.tool_call_id) counter.add(message.tool_call_id)
    if (message.tool_calls?.length) counter.add(JSON.stringify(message.tool_calls))
  }
  if (tools?.length) counter.add(JSON.stringify(tools))
  return counter.tokens() + images * 768
}

export type ReportedUsage = Partial<Pick<AiTokenUsage, 'inputTokens' | 'cachedInputTokens' | 'outputTokens' | 'totalTokens'>>

export function measureUsage(
  input: CloudAiStreamRequest,
  output: TextTokenCounter,
  reported: ReportedUsage,
  settings: RuntimeSettings,
  options?: { model?: AiCloudModelOption; now?: number }
): { usage: Required<AiTokenUsage>; estimatedCostCny: number } {
  const inputTokens = reported.inputTokens ?? estimateTokensFromMessages(input.messages, input.tools)
  const cachedInputTokens = Math.min(inputTokens, Math.max(0, reported.cachedInputTokens ?? 0))
  const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens)
  const outputTokens = reported.outputTokens ?? output.tokens()
  const estimated = reported.inputTokens === undefined || reported.outputTokens === undefined
  const totalTokens = reported.totalTokens ?? inputTokens + outputTokens
  const billedTokens = Math.max(1, Math.round(inputTokens + outputTokens * settings.aiOutputTokenWeight))
  const model = options?.model
  const multiplier = model?.offPeakDiscount && options?.now !== undefined && isDeepSeekOffPeak(options.now) ? 0.5 : 1
  const inputPrice = (model?.inputPricePerMillion ?? settings.aiInputPricePerMillionCny) * multiplier
  const cacheHitPrice = (model?.cacheHitPricePerMillion ?? settings.aiCacheHitPricePerMillion) * multiplier
  const outputPrice = (model?.outputPricePerMillion ?? settings.aiOutputPricePerMillionCny) * multiplier
  const cost = Number((
    (uncachedInputTokens / 1_000_000) * inputPrice +
    (cachedInputTokens / 1_000_000) * cacheHitPrice +
    (outputTokens / 1_000_000) * outputPrice
  ).toFixed(6))
  return {
    usage: {
      inputTokens, cachedInputTokens, outputTokens, totalTokens, billedTokens,
      cost, currency: settings.aiBillingCurrency, estimated
    },
    estimatedCostCny: cost
  }
}
