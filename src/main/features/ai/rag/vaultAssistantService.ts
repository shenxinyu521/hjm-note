import {
  aiAskVaultRequestSchema, aiOrganizeDocRequestSchema, aiReviewRequestSchema,
  type AiAskVaultRequest, type AiChatMessage, type AiCloudQuota, type AiOrganizeDocRequest,
  type AiOrganizeSuggestion, type AiReviewRequest, type AiStreamEvent, type VaultCitation
} from '../../../../shared/contracts/ai'
import { localDateKey } from '../../../../shared/text'
import type { Connection } from '../../../db/connection'
import { parseOrganizeResponse } from './citationParser'
import { askVaultMessages, organizeMessages, reviewMessages } from './vaultPrompts'
import { VaultRetriever } from './vaultRetriever'

interface ChatOptions {
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}

export interface VaultAiStreamer {
  streamChat(messages: AiChatMessage[], options?: ChatOptions): AsyncGenerator<string, { quota?: AiCloudQuota }, void>
  completeChat(messages: AiChatMessage[], options?: ChatOptions): Promise<string>
}

export type VaultEventSink = (event: AiStreamEvent) => void

function retrievalQuestion({ history = [], question }: AiAskVaultRequest) {
  const followUp = /^(?:那|它|这些|这个|这项|其中|为什么|还有|继续|展开|详细|why\b|what about\b|and\b)/iu
  if (!followUp.test(question)) return question
  // Carry the topic through a chain like “为什么？” → “那还有呢？” without
  // searching model-generated text or reaching back into unrelated topics.
  const parts = [question]
  for (const item of history.slice().reverse()) {
    if (item.role !== 'user') continue
    const previous = item.content.trim().slice(0, 512)
    if (!previous) continue
    parts.push(previous)
    if (!followUp.test(previous)) break
  }
  return parts.join('\n')
}

interface ActiveStream {
  controller: AbortController
  emit: VaultEventSink
}

/** Create one service per open vault. Each request keeps its own window's event sink. */
export class VaultAssistantService {
  private readonly retriever: VaultRetriever
  private readonly lifetime = new AbortController()
  private readonly active = new Map<string, ActiveStream>()

  constructor(db: Connection, private readonly streamer: VaultAiStreamer) {
    this.retriever = new VaultRetriever(db)
  }

  askVaultStream(input: AiAskVaultRequest, emit: VaultEventSink) {
    this.lifetime.signal.throwIfAborted()
    const request = aiAskVaultRequestSchema.parse(input)
    const citations = this.retriever.retrieve({ ...request, question: retrievalQuestion(request) })
    return this.start(request.requestId, citations, askVaultMessages(request, citations), emit)
  }

  reviewStream(input: AiReviewRequest, emit: VaultEventSink) {
    this.lifetime.signal.throwIfAborted()
    const { requestId, period, dailyKey = localDateKey() } = aiReviewRequestSchema.parse(input)
    const citations = this.retriever.collectReview(period, dailyKey)
    return this.start(requestId, citations, reviewMessages(period, dailyKey, citations), emit)
  }

  async organizeDocument(input: AiOrganizeDocRequest): Promise<AiOrganizeSuggestion> {
    const { signal } = this.lifetime
    signal.throwIfAborted()
    const { docId } = aiOrganizeDocRequestSchema.parse(input)
    const context = this.retriever.organizeContext(docId)
    const raw = await this.streamer.completeChat(organizeMessages(context), { temperature: 0.1, maxTokens: 1800, signal })
    signal.throwIfAborted()
    return parseOrganizeResponse(raw, this.retriever.verifyCatalog(context))
  }

  abortStream(requestId: string) {
    const stream = this.active.get(requestId)
    if (stream) {
      this.active.delete(requestId)
      stream.controller.abort()
      stream.emit({ requestId, type: 'aborted' })
    }
    return { ok: true } as const
  }

  dispose() {
    this.lifetime.abort(new Error('知识库已关闭，请重新发起请求'))
    for (const id of [...this.active.keys()]) this.abortStream(id)
  }

  private start(requestId: string, citations: VaultCitation[], messages: AiChatMessage[], emit: VaultEventSink) {
    if (this.active.has(requestId)) throw new Error('相同的请求正在生成中')
    const stream = { controller: new AbortController(), emit }
    this.active.set(requestId, stream)
    try {
      emit({ requestId, type: 'citations', citations })
    } catch (error) {
      this.active.delete(requestId)
      throw error
    }
    if (!stream.controller.signal.aborted) void this.consume(requestId, stream, messages)
    return { requestId, citations }
  }

  private async consume(requestId: string, stream: ActiveStream, messages: AiChatMessage[]) {
    const { signal } = stream.controller
    let fullText = ''
    try {
      const generator = this.streamer.streamChat(messages, { signal, temperature: 0.25, maxTokens: 2400 })
      // for-await would discard the generator's return value, including cloud quota.
      while (!signal.aborted) {
        const next = await generator.next()
        if (signal.aborted) break
        if (next.done) {
          this.active.delete(requestId)
          stream.emit({ requestId, type: 'done', fullText, ...next.value })
          return
        }
        if (!next.value) continue
        fullText += next.value
        stream.emit({ requestId, type: 'delta', delta: next.value })
      }
      await generator.return({})
    } catch (error) {
      // An aborted generator may reject after the ID was reused by a new request.
      if (this.active.get(requestId) !== stream) return
      this.active.delete(requestId)
      const message = error instanceof Error && error.message ? error.message : '生成失败，请稍后重试'
      stream.emit({ requestId, type: 'error', message })
    }
  }
}
