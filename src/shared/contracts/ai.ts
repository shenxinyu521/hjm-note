import { z } from 'zod'
import {
  aiReasoningEfforts,
  type AiBillingCurrency,
  type AiCloudModelOption,
  type AiReasoningEffort
} from './sync.js'

export { aiReasoningEfforts, type AiCloudModelOption, type AiReasoningEffort }

export const activeAiProviderModes = ['cloud', 'byok'] as const
export type ActiveAiProviderMode = typeof activeAiProviderModes[number]

/** @deprecated 'ollama' is retired in v1.4 and auto-migrated to 'byok' | 'cloud'. */
export const aiProviderModes = ['cloud', 'byok', 'ollama'] as const
export type AiProviderMode = typeof aiProviderModes[number]

export const aiTrustModes = ['strict', 'light_trust'] as const
export type AiTrustMode = typeof aiTrustModes[number]

export const mcpTransportTypes = ['stdio', 'http'] as const
export type McpTransportType = typeof mcpTransportTypes[number]

export const byokPresets = ['deepseek', 'openai', 'anthropic', 'qwen', 'openrouter', 'custom'] as const
export type ByokPreset = typeof byokPresets[number]

export const aiInlineActions = [
  'polish',
  'summarize',
  'expand',
  'shorten',
  'fix_grammar',
  'translate_en',
  'translate_zh',
  'continue',
  'custom'
] as const
export type AiInlineAction = typeof aiInlineActions[number]

export const aiVaultScopes = ['vault', 'folder', 'document'] as const
export type AiVaultScope = typeof aiVaultScopes[number]

export const aiReviewPeriods = ['today', 'week'] as const
export type AiReviewPeriod = typeof aiReviewPeriods[number]

export const byokPresetDefaults: Record<ByokPreset, { label: string; baseUrl: string; model: string }> = {
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  anthropic: { label: 'Claude (Anthropic)', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-3-5-sonnet-latest' },
  qwen: { label: '通义千问 (DashScope)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  openrouter: { label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  custom: { label: '自定义 OpenAI 兼容接口', baseUrl: 'https://api.openai.com/v1', model: '' }
}

const endpointUrlSchema = z.string().trim().min(1).max(256).refine(value => {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}, '请输入有效的 http:// 或 https:// 接口地址')

const ollamaUrlSchema = z.string().trim().min(1).max(256).refine(value => {
  try {
    const parsed = new URL(value)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname.startsWith('192.168.') || parsed.hostname.startsWith('10.'))
  } catch {
    return false
  }
}, 'Ollama 地址需指向本机或局域网服务')

const safeText = (max: number) =>
  z.string().max(max).refine(value => !value.includes('\0'), '内容不能包含空字符')

const imageDataUrlSchema = z.string().min(22).max(6_000_000).refine(
  value => /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(value),
  '仅支持 PNG/JPEG/WebP/GIF 图片数据'
)

export const aiInlinePresetSchema = z.strictObject({
  id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, '预设 ID 格式无效'),
  label: safeText(32).pipe(z.string().trim().min(1, '请输入指令名称')),
  prompt: safeText(1_000).pipe(z.string().trim().min(1, '请输入指令提示词'))
})
export type AiInlinePreset = z.infer<typeof aiInlinePresetSchema>

export const mcpServerConfigSchema = z.strictObject({
  id: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'MCP ID 格式无效'),
  name: safeText(64).pipe(z.string().trim().min(1, '请输入 MCP 服务名称')),
  enabled: z.boolean().default(true),
  transport: z.enum(mcpTransportTypes),
  command: safeText(256).optional(),
  args: z.array(safeText(256)).max(32).optional(),
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), safeText(1024)).optional(),
  url: endpointUrlSchema.optional(),
  headers: z.record(z.string().min(1).max(64), safeText(1024)).optional(),
  requireApproval: z.boolean().default(true)
}).superRefine((value, ctx) => {
  if (value.transport === 'stdio' && !value.command?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['command'], message: 'stdio 模式必须填写启动命令' })
  }
  if (value.transport === 'http' && !value.url?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['url'], message: 'HTTP 模式必须填写服务地址' })
  }
})
export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>

export interface McpToolInfo {
  name: string
  description: string
  serverId: string
  serverName: string
  requireApproval: boolean
}

export interface McpServerStatus {
  id: string
  name: string
  enabled: boolean
  transport: McpTransportType
  connected: boolean
  toolCount: number
  tools: McpToolInfo[]
  error: string | null
  checkedAt: number
}

export const updateAiSettingsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  provider: z.enum(aiProviderModes).optional(),
  byokPreset: z.enum(byokPresets).optional(),
  byokBaseUrl: endpointUrlSchema.optional(),
  byokModel: safeText(128).optional(),
  cloudModel: safeText(128).optional(),
  reasoningEffort: z.enum(aiReasoningEfforts).optional(),
  ollamaBaseUrl: ollamaUrlSchema.optional(),
  ollamaModel: safeText(128).optional(),
  temperature: z.number().min(0).max(1.5).optional(),
  customSystemPrompt: safeText(1000).optional(),
  trustMode: z.enum(aiTrustModes).optional(),
  maxStepsPerRun: z.int().min(2).max(25).optional(),
  customInlinePresets: z.array(aiInlinePresetSchema).max(20).optional(),
  mcpServers: z.array(mcpServerConfigSchema).max(20).optional()
})

export interface AiSettings {
  enabled: boolean
  provider: AiProviderMode
  byokPreset: ByokPreset
  byokBaseUrl: string
  byokModel: string
  byokApiKeyConfigured: boolean
  byokApiKeyHint: string | null
  cloudModel?: string
  reasoningEffort?: AiReasoningEffort
  /** @deprecated Retired in v1.4. */
  ollamaBaseUrl: string
  /** @deprecated Retired in v1.4. */
  ollamaModel: string
  temperature: number
  customSystemPrompt: string
  trustMode?: AiTrustMode
  maxStepsPerRun?: number
  customInlinePresets?: AiInlinePreset[]
  mcpServers?: McpServerConfig[]
}

export const defaultAgentAiPreferences = {
  trustMode: 'strict' as AiTrustMode,
  maxStepsPerRun: 12,
  customInlinePresets: [] as AiInlinePreset[],
  mcpServers: [] as McpServerConfig[]
}

export const defaultAiSettings: AiSettings = {
  enabled: true,
  provider: 'cloud',
  byokPreset: 'deepseek',
  byokBaseUrl: byokPresetDefaults.deepseek.baseUrl,
  byokModel: byokPresetDefaults.deepseek.model,
  byokApiKeyConfigured: false,
  byokApiKeyHint: null,
  ollamaBaseUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen2.5:7b',
  temperature: 0.4,
  customSystemPrompt: ''
}

export interface AiTokenUsage {
  inputTokens: number
  cachedInputTokens?: number
  outputTokens: number
  totalTokens: number
  billedTokens?: number
  cost?: number
  currency?: AiBillingCurrency
  estimated?: boolean
}

export interface AiLocalUsageStats {
  inputTokensToday: number
  outputTokensToday: number
  totalTokensToday: number
  totalTokensAllTime: number
  requestCountToday: number
}

export interface AiCloudQuota {
  enabled: boolean
  usedToday: number
  dailyLimit: number
  model: string
  defaultModel?: string
  models?: AiCloudModelOption[]
  currency?: AiBillingCurrency
  creditBalance?: number
  creditSpentToday?: number
  creditSpentTotal?: number
  dailyTokenLimit?: number
  usedTokensToday?: number
  inputTokensToday?: number
  cachedInputTokensToday?: number
  outputTokensToday?: number
  bonusTokens?: number
  unlimited?: boolean
  outputTokenWeight?: number
  maxStepsPerRun?: number
  estimatedCostCnyToday?: number
}

export interface OllamaModelInfo {
  name: string
  sizeBytes: number
  modifiedAt: string
}

export const aiContentPartSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('text'),
    text: safeText(64_000)
  }),
  z.strictObject({
    type: z.literal('image_url'),
    image_url: z.strictObject({
      url: imageDataUrlSchema,
      detail: z.enum(['auto', 'low', 'high']).optional()
    })
  })
])
export type AiContentPart = z.infer<typeof aiContentPartSchema>

export const aiToolCallSchema = z.strictObject({
  id: z.string().min(1).max(128),
  type: z.literal('function'),
  function: z.strictObject({
    name: z.string().min(1).max(128),
    arguments: safeText(64_000)
  })
})
export type AiToolCall = z.infer<typeof aiToolCallSchema>

export const aiToolDefinitionSchema = z.strictObject({
  type: z.literal('function'),
  function: z.strictObject({
    name: z.string().min(1).max(128),
    description: safeText(2_000).optional(),
    parameters: z.record(z.string(), z.unknown()).optional()
  })
})
export type AiToolDefinition = z.infer<typeof aiToolDefinitionSchema>

export const aiChatMessageSchema = z.strictObject({
  role: z.enum(['system', 'user', 'assistant']),
  content: safeText(64_000)
})
export type AiChatMessage = z.infer<typeof aiChatMessageSchema>

export const cloudAiMessageSchema = z.strictObject({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.union([safeText(64_000), z.array(aiContentPartSchema).min(1).max(12), z.null()]),
  reasoning_content: safeText(64_000).nullable().optional(),
  tool_calls: z.array(aiToolCallSchema).max(32).optional(),
  tool_call_id: z.string().min(1).max(128).optional(),
  name: z.string().min(1).max(128).optional()
})
export type CloudAiMessage = z.infer<typeof cloudAiMessageSchema>

export const aiToolChoiceSchema = z.union([
  z.enum(['auto', 'none', 'required']),
  z.strictObject({
    type: z.literal('function'),
    function: z.strictObject({ name: z.string().min(1).max(128) })
  })
])
export type AiToolChoice = z.infer<typeof aiToolChoiceSchema>

export const cloudAiStreamRequestSchema = z.strictObject({
  messages: z.array(cloudAiMessageSchema).min(1).max(80),
  model: safeText(128).optional(),
  reasoningEffort: z.enum(aiReasoningEfforts).optional(),
  tools: z.array(aiToolDefinitionSchema).max(64).optional(),
  tool_choice: aiToolChoiceSchema.optional(),
  temperature: z.number().min(0).max(1.5).optional(),
  maxTokens: z.int().min(64).max(16_384).optional(),
  runId: z.string().min(4).max(128).regex(/^[A-Za-z0-9_-]+$/, '无效的运行 ID').optional(),
  stepIndex: z.int().min(0).max(30).optional()
})
export type CloudAiStreamRequest = z.infer<typeof cloudAiStreamRequestSchema>

export interface CloudAiToolCallDelta {
  index: number
  id?: string
  name?: string
  argumentsDelta?: string
}

export interface CloudAiReasoningDelta {
  reasoningDelta: string
}

export const aiRequestIdSchema = z.string().min(4).max(128).regex(/^[A-Za-z0-9_-]+$/, '无效的请求 ID')

export const aiInlineRequestSchema = z.strictObject({
  requestId: aiRequestIdSchema,
  action: z.enum(aiInlineActions),
  selectionText: safeText(24_000),
  surroundingContext: safeText(8_000).optional(),
  docTitle: safeText(256).optional(),
  customPrompt: safeText(2_000).optional()
})

export interface VaultCitation {
  index: number
  docId: string
  title: string
  icon: string | null
  blockId: string | null
  snippet: string
  score: number
}

export const aiAskVaultRequestSchema = z.strictObject({
  requestId: aiRequestIdSchema,
  question: safeText(4_000).pipe(z.string().trim().min(1, '请输入提问内容')),
  scope: z.enum(aiVaultScopes).default('vault'),
  scopeId: z.uuidv7().optional(),
  history: z.array(z.strictObject({
    role: z.enum(['user', 'assistant']),
    content: safeText(16_000)
  })).max(20).optional()
})

export const aiOrganizeDocRequestSchema = z.strictObject({
  docId: z.uuidv7()
})

export interface AiOrganizeSuggestion {
  docId: string
  summary: string
  suggestedTags: Array<{ name: string; existingTagId: string | null; reason: string }>
  suggestedLinks: Array<{ docId: string; title: string; icon: string | null; reason: string }>
  extractedTasks: string[]
}

export const aiReviewRequestSchema = z.strictObject({
  requestId: aiRequestIdSchema,
  period: z.enum(aiReviewPeriods),
  dailyKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
})

export type AiStreamEvent =
  | { requestId: string; type: 'delta'; delta: string }
  | { requestId: string; type: 'citations'; citations: VaultCitation[] }
  | { requestId: string; type: 'done'; fullText: string; quota?: AiCloudQuota; usage?: AiTokenUsage }
  | { requestId: string; type: 'error'; message: string }
  | { requestId: string; type: 'aborted' }

export type UpdateAiSettingsInput = z.infer<typeof updateAiSettingsSchema>
export type AiInlineRequest = z.infer<typeof aiInlineRequestSchema>
export type AiAskVaultRequest = z.input<typeof aiAskVaultRequestSchema>
export type AiOrganizeDocRequest = z.infer<typeof aiOrganizeDocRequestSchema>
export type AiReviewRequest = z.infer<typeof aiReviewRequestSchema>

export interface AiIpcContract {
  'ai:getSettings': () => AiSettings
  'ai:updateSettings': (patch: UpdateAiSettingsInput) => AiSettings
  'ai:setByokApiKey': (apiKey: string) => AiSettings
  'ai:testConnection': () => { ok: boolean; message: string; latencyMs: number }
  'ai:getCloudQuota': () => AiCloudQuota
  'ai:startInlineStream': (input: AiInlineRequest) => { requestId: string }
  'ai:askVaultStream': (input: AiAskVaultRequest) => { requestId: string; citations: VaultCitation[] }
  'ai:reviewStream': (input: AiReviewRequest) => { requestId: string; citations: VaultCitation[] }
  'ai:organizeDocument': (input: AiOrganizeDocRequest) => AiOrganizeSuggestion
  'ai:abortStream': (requestId: string) => { ok: true }
}

export type AiApi = {
  [K in keyof AiIpcContract as K extends `ai:${infer Method}` ? Method : never]:
    (...args: Parameters<AiIpcContract[K]>) => Promise<ReturnType<AiIpcContract[K]>>
}

const empty = z.tuple([])
export const aiArgValidators = {
  'ai:getSettings': empty,
  'ai:updateSettings': z.tuple([updateAiSettingsSchema]),
  'ai:setByokApiKey': z.tuple([safeText(512)]),
  'ai:testConnection': empty,
  'ai:getCloudQuota': empty,
  'ai:startInlineStream': z.tuple([aiInlineRequestSchema]),
  'ai:askVaultStream': z.tuple([aiAskVaultRequestSchema]),
  'ai:reviewStream': z.tuple([aiReviewRequestSchema]),
  'ai:organizeDocument': z.tuple([aiOrganizeDocRequestSchema]),
  'ai:abortStream': z.tuple([aiRequestIdSchema])
} satisfies { [K in keyof AiIpcContract]: z.ZodType<Parameters<AiIpcContract[K]>> }
