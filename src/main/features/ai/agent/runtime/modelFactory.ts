import { ChatAnthropic } from '@langchain/anthropic'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { ChatOpenAI } from '@langchain/openai'
import type { AiReasoningEffort } from '../../../../../shared/contracts/ai'
import { normalizeEndpoint } from '../../providers/aiSettingsStore'
import { AiStreamError } from '../../providers/sseParser'
import type { ProviderOptions } from '../../providers/streamProviders'
import { HjmCloudChatModel } from './hjmCloudChatModel'

export { HjmCloudChatModel, type HjmCloudChatModelOptions } from './hjmCloudChatModel'

export interface AgentModelOptions {
  runId: string
  stepIndex: number
  model?: string
  reasoningEffort?: AiReasoningEffort
  temperature?: number
}

/** ProviderOptions comes from AiRuntime.resolveModelProvider after endpoint-bound key decryption. */
export function createAgentModel(provider: ProviderOptions, options: AgentModelOptions): BaseChatModel {
  if (provider.provider === 'cloud') return new HjmCloudChatModel({ ...provider, ...options })
  const { model, apiKey, preset, baseUrl } = provider
  const endpoint = normalizeEndpoint(baseUrl)
  const transport: typeof fetch = (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (!url.href.startsWith(endpoint + '/')) throw new AiStreamError('模型请求地址与绑定的密钥不匹配')
    const signal = provider.signal && init?.signal ? AbortSignal.any([provider.signal, init.signal]) :
      provider.signal ?? init?.signal
    return (provider.fetchImpl ?? fetch)(input, { ...init, signal, redirect: 'error' })
  }
  const effort = options.reasoningEffort
  const isDeepSeek = preset === 'deepseek' || endpoint.toLowerCase().includes('deepseek.com')
  const thinkingActive = Boolean(effort && effort !== 'none')
  const common = {
    model, apiKey,
    ...(thinkingActive ? {} : { temperature: options.temperature }),
    streamUsage: true, maxRetries: 0
  }
  if (preset === 'anthropic') {
    // The Anthropic SDK appends /v1/messages, whereas inline HTTP appends /messages.
    const baseURL = endpoint.replace(/\/v1$/, '')
    return new ChatAnthropic({ ...common, clientOptions: { baseURL, fetch: transport } })
  }
  const modelKwargs: Record<string, unknown> = {}
  if (effort) {
    if (isDeepSeek) {
      if (effort === 'none') {
        modelKwargs.thinking = { type: 'disabled' }
      } else {
        modelKwargs.thinking = { type: 'enabled' }
        modelKwargs.reasoning_effort = effort === 'medium' ? 'high' : effort
      }
    } else if (effort !== 'none') {
      modelKwargs.reasoning_effort = effort === 'max' ? 'high' : effort
    }
  }
  return new ChatOpenAI({
    ...common,
    ...(Object.keys(modelKwargs).length ? { modelKwargs } : {}),
    configuration: { baseURL: endpoint, fetch: transport }
  })
}
