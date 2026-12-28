import { z } from 'zod'

export const aiProviderModes = ['cloud', 'byok', 'ollama'] as const
export type AiProviderMode = typeof aiProviderModes[number]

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

export const updateAiSettingsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  provider: z.enum(aiProviderModes).optional(),
  byokPreset: z.enum(byokPresets).optional(),
  byokBaseUrl: endpointUrlSchema.optional(),
  byokModel: safeText(128).optional(),
  ollamaBaseUrl: ollamaUrlSchema.optional(),
  ollamaModel: safeText(128).optional(),
  temperature: z.number().min(0).max(1.5).optional(),
  customSystemPrompt: safeText(1000).optional()
})

export interface AiSettings {
  enabled: boolean
  provider: AiProviderMode
  byokPreset: ByokPreset
  byokBaseUrl: string
  byokModel: string
  byokApiKeyConfigured: boolean
  byokApiKeyHint: string | null
  ollamaBaseUrl: string
  ollamaModel: string
  temperature: number
  customSystemPrompt: string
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

export interface AiCloudQuota {
  enabled: boolean
  usedToday: number
  dailyLimit: number
  model: string
}

export interface OllamaModelInfo {
  name: string
  sizeBytes: number
  modifiedAt: string
}

export const aiChatMessageSchema = z.strictObject({
  role: z.enum(['system', 'user', 'assistant']),
  content: safeText(32_000)
})
export type AiChatMessage = z.infer<typeof aiChatMessageSchema>

export const cloudAiStreamRequestSchema = z.strictObject({
  messages: z.array(aiChatMessageSchema).min(1).max(30),
  temperature: z.number().min(0).max(1.5).optional(),
  maxTokens: z.int().min(64).max(4096).optional()
})
export type CloudAiStreamRequest = z.infer<typeof cloudAiStreamRequestSchema>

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
  | { requestId: string; type: 'done'; fullText: string; quota?: AiCloudQuota }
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
  'ai:listOllamaModels': (baseUrl?: string) => OllamaModelInfo[]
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
  'ai:listOllamaModels': z.tuple([ollamaUrlSchema.optional()]),
  'ai:getCloudQuota': empty,
  'ai:startInlineStream': z.tuple([aiInlineRequestSchema]),
  'ai:askVaultStream': z.tuple([aiAskVaultRequestSchema]),
  'ai:reviewStream': z.tuple([aiReviewRequestSchema]),
  'ai:organizeDocument': z.tuple([aiOrganizeDocRequestSchema]),
  'ai:abortStream': z.tuple([aiRequestIdSchema])
} satisfies { [K in keyof AiIpcContract]: z.ZodType<Parameters<AiIpcContract[K]>> }
