import type { CallbackManagerForLLMRun } from '@langchain/core/callbacks/manager'
import { BaseChatModel, type BaseChatModelCallOptions, type BindToolsInput } from '@langchain/core/language_models/chat_models'
import { AIMessage, AIMessageChunk, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import { ChatGenerationChunk, type ChatResult } from '@langchain/core/outputs'
import { convertToOpenAITool } from '@langchain/core/utils/function_calling'
import {
  aiContentPartSchema, aiToolChoiceSchema, aiToolDefinitionSchema,
  type AiReasoningEffort, type AiToolDefinition, type CloudAiMessage, type CloudAiStreamRequest
} from '../../../../../shared/contracts/ai'
import { uuidv7 } from '../../../../../shared/ids'
import { AiStreamError } from '../../providers/sseParser'
import { streamCloudProxy, type CloudAuth, type TransportOptions } from '../../providers/streamProviders'

export interface HjmCloudChatModelOptions extends CloudAuth, TransportOptions {
  model?: string
  reasoningEffort?: AiReasoningEffort
  runId?: string
  stepIndex?: number
  temperature?: number
  maxTokens?: number
}

interface CloudCallOptions extends BaseChatModelCallOptions {
  tools?: AiToolDefinition[]
  temperature?: number
  maxTokens?: number
}

function toCloudMessage(message: BaseMessage): CloudAiMessage {
  if (SystemMessage.isInstance(message)) return { role: 'system', content: message.text }
  if (ToolMessage.isInstance(message)) {
    return { role: 'tool', content: message.text, tool_call_id: message.tool_call_id, name: message.name }
  }
  if (AIMessage.isInstance(message)) {
    const calls = message.tool_calls?.map(call => ({
      id: call.id ?? uuidv7(), type: 'function' as const,
      function: { name: call.name, arguments: JSON.stringify(call.args) }
    }))
    const reasoning = typeof message.additional_kwargs?.reasoning_content === 'string'
      ? message.additional_kwargs.reasoning_content : undefined
    return {
      role: 'assistant', content: message.text || (calls?.length ? null : ''),
      ...(reasoning ? { reasoning_content: reasoning } : {}),
      ...(calls?.length ? { tool_calls: calls } : {})
    }
  }
  if (HumanMessage.isInstance(message)) {
    if (typeof message.content === 'string') return { role: 'user', content: message.content }
    const content = message.content.map(part => {
      const normalized = part.type === 'image_url' && typeof part.image_url === 'string'
        ? { type: 'image_url', image_url: { url: part.image_url } }
        : part.type === 'text' ? { type: 'text', text: part.text } : part
      const parsed = aiContentPartSchema.safeParse(normalized)
      if (!parsed.success) throw new AiStreamError('消息内容无效，请检查图片格式或文字长度')
      return parsed.data
    })
    return { role: 'user', content }
  }
  throw new AiStreamError('云端模型不支持此消息类型')
}

function toolDefinition(input: BindToolsInput): AiToolDefinition {
  const { name, description, parameters } = convertToOpenAITool(input).function
  return aiToolDefinitionSchema.parse({
    type: 'function', function: { name, description: description?.slice(0, 2000), parameters }
  })
}

function toolChoice(choice: CloudCallOptions['tool_choice']): CloudAiStreamRequest['tool_choice'] {
  if (choice === undefined) return undefined
  if (choice === 'any') return 'required'
  if (typeof choice === 'string' && !['auto', 'none', 'required'].includes(choice)) {
    return { type: 'function', function: { name: choice } }
  }
  return aiToolChoiceSchema.parse(choice)
}

/** The auth token never enters LangChain's serializable constructor arguments or graph state. */
export class HjmCloudChatModel extends BaseChatModel<CloudCallOptions> {
  readonly #options: HjmCloudChatModelOptions
  private stepIndex: number

  constructor(options: HjmCloudChatModelOptions) {
    super({})
    this.#options = { ...options, runId: options.runId ?? uuidv7() }
    this.stepIndex = options.stepIndex ?? 0
  }

  override _llmType() { return 'hjm-cloud' }

  override bindTools(tools: BindToolsInput[], kwargs?: Partial<CloudCallOptions>) {
    return this.withConfig({ ...kwargs, tools: tools.map(toolDefinition) })
  }

  override async *_streamResponseChunks(messages: BaseMessage[], options: this['ParsedCallOptions'],
    runManager?: CallbackManagerForLLMRun): AsyncGenerator<ChatGenerationChunk> {
    const fields = this.#options
    const signal = options.signal && fields.signal ? AbortSignal.any([options.signal, fields.signal]) :
      options.signal ?? fields.signal
    signal?.throwIfAborted()
    const stream = streamCloudProxy({
      ...fields, signal, messages: messages.map(toCloudMessage), tools: options.tools,
      tool_choice: toolChoice(options.tool_choice), stepIndex: this.stepIndex++,
      temperature: options.temperature ?? fields.temperature, maxTokens: options.maxTokens ?? fields.maxTokens
    })
    try {
      while (true) {
        const next = await stream.next()
        if (next.done) {
          const { usage } = next.value
          yield new ChatGenerationChunk({
            text: '', message: new AIMessageChunk({
              content: '', response_metadata: { ...next.value },
              usage_metadata: usage && {
                input_tokens: usage.inputTokens, output_tokens: usage.outputTokens, total_tokens: usage.totalTokens
              }
            })
          })
          return
        }
        const value = next.value
        if (typeof value !== 'string' && 'reasoningDelta' in value) {
          yield new ChatGenerationChunk({
            text: '',
            message: new AIMessageChunk({
              content: '',
              additional_kwargs: { reasoning_content: value.reasoningDelta }
            })
          })
          continue
        }
        const text = typeof value === 'string' ? value : ''
        const chunk = new ChatGenerationChunk({
          text, message: new AIMessageChunk({
            content: text, tool_call_chunks: typeof value === 'string' ? [] : [{
              type: 'tool_call_chunk', index: value.index, id: value.id, name: value.name, args: value.argumentsDelta ?? ''
            }]
          })
        })
        yield chunk
        await runManager?.handleLLMNewToken(text, undefined, undefined, undefined, undefined, { chunk })
      }
    } finally { await stream.return({}) }
  }

  override async _generate(messages: BaseMessage[], options: this['ParsedCallOptions'],
    runManager?: CallbackManagerForLLMRun): Promise<ChatResult> {
    let result: ChatGenerationChunk | undefined
    for await (const chunk of this._streamResponseChunks(messages, options, runManager)) {
      result = result ? result.concat(chunk) : chunk
    }
    if (!result) throw new AiStreamError('云端未返回模型结果，请重试')
    return { generations: [result] }
  }
}
