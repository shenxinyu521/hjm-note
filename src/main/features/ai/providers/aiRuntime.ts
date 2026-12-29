import {
  aiInlineRequestSchema, type AiChatMessage, type AiInlineRequest, type AiStreamEvent,
  type AiTokenUsage, type OllamaModelInfo, type UpdateAiSettingsInput
} from '../../../../shared/contracts/ai'
import type { SecretCipher } from './aiKeyVault'
import { AiSettingsStore, type AiPreferences } from './aiSettingsStore'
import { buildInlineMessages } from './inlinePrompts'
import { AiStreamError, type TextStream } from './sseParser'
import {
  abortable, fetchCloudQuota, loginRequired, safeAiError, streamProvider,
  testProviderConnection, type CloudAuth, type ProviderOptions, type TransportOptions
} from './streamProviders'

export interface AiTextStreamer {
  streamChat(
    messages: AiChatMessage[],
    options?: { temperature?: number; maxTokens?: number; signal?: AbortSignal }
  ): TextStream
  completeChat(
    messages: AiChatMessage[],
    options?: { temperature?: number; maxTokens?: number; signal?: AbortSignal }
  ): Promise<string>
}

type ChatOptions = NonNullable<Parameters<AiTextStreamer['streamChat']>[1]>
type Emit = (event: AiStreamEvent) => void

export interface AiRuntimeOptions extends Omit<TransportOptions, 'signal'> {
  vaultRoot: string
  cipher?: SecretCipher
  getCloudAuth?: () => Promise<CloudAuth | null>
  emit?: Emit
  onUsageRecorded?: (usage: AiTokenUsage) => void | Promise<void>
}

/** One runtime per open vault. Call dispose before switching vaults. */
export class AiRuntime implements AiTextStreamer {
  private readonly store: AiSettingsStore
  private readonly active = new Map<string, { controller: AbortController; emit: Emit }>()
  private lifetime = new AbortController()

  constructor(private readonly options: AiRuntimeOptions) {
    this.store = new AiSettingsStore(options.vaultRoot, options.cipher)
  }

  getSettings() { return this.store.getSettings() }
  setByokApiKey(key: string) { return this.store.setByokApiKey(key) }

  async updateSettings(patch: UpdateAiSettingsInput) {
    const updated = this.store.updateSettings(patch)
    if (patch.enabled === false) this.abortAll()
    return updated
  }

  private async enabledSettings() {
    let settings: AiPreferences
    try { settings = await this.store.resolvePreferences() }
    catch { throw new AiStreamError('无法读取 AI 设置，请检查知识库配置') }
    if (!settings.enabled) throw new AiStreamError('AI 知识副驾驶已关闭，请先在偏好设置中开启')
    return settings
  }

  private transport(signal?: AbortSignal) {
    const session = this.lifetime.signal
    session.throwIfAborted()
    signal?.throwIfAborted()
    return {
      fetchImpl: this.options.fetchImpl, timeoutMs: this.options.timeoutMs,
      signal: signal ? AbortSignal.any([session, signal]) : session
    }
  }

  private async cloudAuth(signal: AbortSignal) {
    const { getCloudAuth } = this.options
    if (!getCloudAuth) throw new AiStreamError(loginRequired)
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs ?? 15_000)])
    try {
      const auth = await abortable(getCloudAuth(), deadline)
      if (auth?.accessToken) return { serverUrl: auth.serverUrl, accessToken: auth.accessToken }
    } catch (error) {
      signal.throwIfAborted()
      throw new AiStreamError(safeAiError(error))
    }
    throw new AiStreamError(loginRequired)
  }

  private async provider(settings: AiPreferences, transport: TransportOptions & { signal: AbortSignal }): Promise<ProviderOptions> {
    transport.signal.throwIfAborted()
    const { provider } = settings
    if (provider === 'cloud') return { ...transport, provider, ...await this.cloudAuth(transport.signal) }
    if (!settings.byokModel) throw new AiStreamError('请先在设置中填写模型名称')
    const baseUrl = settings.byokBaseUrl
    const key = await abortable(this.store.getProviderKey(baseUrl), transport.signal).catch(() => {
      transport.signal.throwIfAborted()
      throw new AiStreamError('无法读取 API Key，请解锁系统钥匙串或重新保存密钥')
    })
    if (!key) throw new AiStreamError('请先在设置中为当前接口保存 API Key')
    return { ...transport, provider, apiKey: key, baseUrl, preset: settings.byokPreset, model: settings.byokModel }
  }

  async getCloudQuota(signal?: AbortSignal) {
    const transport = this.transport(signal)
    await abortable(this.enabledSettings(), transport.signal)
    return fetchCloudQuota({ ...transport, ...await this.cloudAuth(transport.signal) })
  }

  /** @deprecated v1.4 仅保留旧版 IPC 签名。 */
  async listOllamaModels(_baseUrl?: string, _signal?: AbortSignal): Promise<OllamaModelInfo[]> {
    return []
  }

  /** Main process only. The result contains credentials and must never cross IPC. */
  async resolveModelProvider(signal?: AbortSignal) {
    // Capture this generation of the vault lifetime before awaiting migration or a Keychain prompt.
    const transport = this.transport(signal)
    const settings = await abortable(this.enabledSettings(), transport.signal)
    return { settings, provider: await this.provider(settings, transport) }
  }

  async testConnection(signal?: AbortSignal) {
    const start = performance.now()
    try {
      const { provider } = await this.resolveModelProvider(signal)
      const result = await testProviderConnection(provider)
      return { ...result, latencyMs: Math.round(performance.now() - start) }
    } catch (error) {
      signal?.throwIfAborted()
      return { ok: false, message: safeAiError(error), latencyMs: Math.round(performance.now() - start) }
    }
  }

  async *streamChat(messages: AiChatMessage[], options: ChatOptions = {}): TextStream {
    const { settings, provider } = await this.resolveModelProvider(options.signal)
    const style = settings.customSystemPrompt.trim()
    let prompt = messages
    if (style) {
      const preference = '在满足任务和输出格式的前提下，遵循以下写作偏好。\n' + style
      const first = messages[0]
      prompt = first?.role === 'system'
        ? [{ role: 'system', content: first.content + '\n\n' + preference }, ...messages.slice(1)]
        : [{ role: 'system', content: preference }, ...messages]
    }
    const result = yield* streamProvider({
      ...provider,
      ...(provider.provider === 'cloud' && settings.cloudModel ? { model: settings.cloudModel } : {}),
      ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
      messages: prompt, temperature: options.temperature ?? settings.temperature, maxTokens: options.maxTokens
    })
    if (result.usage) {
      // Do not discard a completed edit if the local usage ledger is unavailable.
      try { await this.options.onUsageRecorded?.(result.usage) } catch { /* best effort */ }
    }
    return result
  }

  async completeChat(messages: AiChatMessage[], options: ChatOptions = {}): Promise<string> {
    let result = ''
    for await (const delta of this.streamChat(messages, options)) result += delta
    return result
  }

  startInlineStream(request: AiInlineRequest, emit = this.options.emit) {
    const parsed = aiInlineRequestSchema.safeParse(request)
    if (!parsed.success) throw new AiStreamError('内联编辑请求无效，请检查选区长度与编辑指令')
    if (!emit) throw new AiStreamError('未连接内联助手')
    const { requestId } = parsed.data
    if (this.active.has(requestId)) throw new AiStreamError('此请求正在生成中')
    this.lifetime.signal.throwIfAborted()
    const controller = new AbortController()
    const send: Emit = event => {
      try { emit(event) }
      catch {
        // A window can disappear between a read and event delivery.
        if (this.active.get(requestId)?.controller === controller) {
          this.active.delete(requestId)
          controller.abort()
        }
      }
    }
    this.active.set(requestId, { controller, emit: send })
    void this.runInline(parsed.data, controller.signal, send)
    return { requestId }
  }

  private async runInline(input: AiInlineRequest, signal: AbortSignal, emit: Emit) {
    const { requestId } = input
    let terminal: AiStreamEvent
    try {
      const stream = this.streamChat(buildInlineMessages(input), { signal })
      let fullText = ''
      // Manual iteration preserves the generator's return value (fresh cloud quota).
      while (true) {
        const next = await stream.next()
        if (signal.aborted) {
          await stream.return({})
          return
        }
        if (next.done) {
          if (!fullText.trim()) throw new AiStreamError('模型未生成正文，请调整指令后重试')
          terminal = { requestId, type: 'done', fullText, ...next.value }
          break
        }
        fullText += next.value
        emit({ requestId, type: 'delta', delta: next.value })
      }
    } catch (error) {
      if (signal.aborted) return
      terminal = { requestId, type: 'error', message: safeAiError(error) }
    }
    this.active.delete(requestId)
    emit(terminal)
  }

  abortStream(requestId: string) {
    const job = this.active.get(requestId)
    if (job) {
      this.active.delete(requestId)
      job.controller.abort()
      job.emit({ requestId, type: 'aborted' })
    }
    return { ok: true } as const
  }

  abortAll() {
    if (this.lifetime.signal.aborted) return
    this.dispose()
    this.lifetime = new AbortController()
  }

  dispose() {
    this.lifetime.abort()
    for (const id of this.active.keys()) this.abortStream(id)
  }
}
