import { z } from 'zod'

export const DEFAULT_CLOUD_SERVER_URL = 'https://note.sunwell.best'
export const DEFAULT_STORAGE_QUOTA_BYTES = 500 * 1024 * 1024
export const DEFAULT_MAX_ASSET_SIZE_BYTES = 25 * 1024 * 1024
export const DEFAULT_AI_DAILY_QUOTA = 15
export const DEFAULT_AI_DAILY_TOKEN_QUOTA = 100_000
export const DEFAULT_AI_OUTPUT_TOKEN_WEIGHT = 1
export const DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY = 2
export const DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION = 0.04
export const DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY = 8
export const DEFAULT_AI_MAX_STEPS_PER_RUN = 12
export const DEFAULT_AI_DEFAULT_CREDIT_BALANCE = 5

export const aiBillingCurrencies = ['CNY', 'USD'] as const
export type AiBillingCurrency = typeof aiBillingCurrencies[number]
export const DEFAULT_AI_BILLING_CURRENCY: AiBillingCurrency = 'CNY'

export const aiCloudProviderIds = ['deepseek', 'openai', 'custom'] as const
export type AiCloudProviderId = typeof aiCloudProviderIds[number]

export const aiApiModes = ['responses', 'chat'] as const
export type AiApiMode = typeof aiApiModes[number]

// Only a custom relay may opt into Chat Completions, including in older saved configurations.
export function providerApiMode(provider: AiCloudProviderId, mode?: unknown): AiApiMode {
  return provider === 'custom' && mode === 'chat' ? 'chat' : 'responses'
}

export const aiReasoningEfforts = ['none', 'low', 'medium', 'high', 'max'] as const
export type AiReasoningEffort = typeof aiReasoningEfforts[number]

export const adminAiProviderConfigSchema = z.object({
  id: z.enum(aiCloudProviderIds),
  label: z.string(),
  enabled: z.boolean(),
  baseUrl: z.string(),
  apiMode: z.enum(aiApiModes).optional(),
  apiKeyConfigured: z.boolean()
})
export type AdminAiProviderConfig = z.infer<typeof adminAiProviderConfigSchema>

export const adminAiProviderUpdateSchema = z.strictObject({
  id: z.enum(aiCloudProviderIds),
  label: z.string().trim().min(1).max(64).optional(),
  enabled: z.boolean().optional(),
  baseUrl: z.string().trim().max(256).optional(),
  apiMode: z.enum(aiApiModes).optional(),
  apiKey: z.string().max(512).optional()
})
export type AdminAiProviderUpdate = z.infer<typeof adminAiProviderUpdateSchema>

export const aiCloudModelOptionSchema = z.strictObject({
  id: z.string().trim().min(1).max(128).refine(v => !v.includes('\0'), '模型 ID 不能包含空字符'),
  label: z.string().trim().min(1).max(64).refine(v => !v.includes('\0'), '模型名称不能包含空字符'),
  description: z.string().trim().max(160).optional(),
  provider: z.enum(aiCloudProviderIds),
  enabled: z.boolean(),
  isDefault: z.boolean().optional(),
  inputPricePerMillion: z.number().min(0).max(10_000),
  cacheHitPricePerMillion: z.number().min(0).max(10_000),
  outputPricePerMillion: z.number().min(0).max(10_000),
  offPeakDiscount: z.boolean().optional(),
  supportsReasoning: z.boolean().optional(),
  reasoningLevels: z.array(z.enum(aiReasoningEfforts)).min(1).max(5).optional(),
  defaultReasoningEffort: z.enum(aiReasoningEfforts).optional()
})
export type AiCloudModelOption = z.infer<typeof aiCloudModelOptionSchema>

export const DEFAULT_AI_PROVIDERS: readonly AdminAiProviderConfig[] = [
  { id: 'deepseek', label: 'DeepSeek', enabled: true, baseUrl: 'https://api.deepseek.com/v1', apiMode: 'responses', apiKeyConfigured: false },
  { id: 'openai', label: 'OpenAI', enabled: false, baseUrl: 'https://api.openai.com/v1', apiMode: 'responses', apiKeyConfigured: false },
  { id: 'custom', label: '自定义中转', enabled: false, baseUrl: '', apiMode: 'responses', apiKeyConfigured: false }
] as const

// Per million tokens. DeepSeek uses peak rates. OpenAI uses standard rates up to 272K input tokens, with CNY at 7.2 per USD.
export const OFFICIAL_MODEL_PRICING: Record<string, Record<AiBillingCurrency, {
  inputPricePerMillion: number
  cacheHitPricePerMillion: number
  outputPricePerMillion: number
}>> = {
  'deepseek-flash': {
    CNY: { inputPricePerMillion: 2, cacheHitPricePerMillion: 0.04, outputPricePerMillion: 8 },
    USD: { inputPricePerMillion: 0.3, cacheHitPricePerMillion: 0.006, outputPricePerMillion: 1.2 }
  },
  'deepseek-v4-pro': {
    CNY: { inputPricePerMillion: 9, cacheHitPricePerMillion: 0.3, outputPricePerMillion: 27 },
    USD: { inputPricePerMillion: 1.32, cacheHitPricePerMillion: 0.044, outputPricePerMillion: 3.96 }
  },
  'gpt-6-luna': {
    CNY: { inputPricePerMillion: 0.72, cacheHitPricePerMillion: 0.072, outputPricePerMillion: 3.6 },
    USD: { inputPricePerMillion: 0.1, cacheHitPricePerMillion: 0.01, outputPricePerMillion: 0.5 }
  },
  'gpt-6.1-terra': {
    CNY: { inputPricePerMillion: 7.2, cacheHitPricePerMillion: 0.36, outputPricePerMillion: 36 },
    USD: { inputPricePerMillion: 1, cacheHitPricePerMillion: 0.05, outputPricePerMillion: 5 }
  },
  'gpt-6.2-sol': {
    CNY: { inputPricePerMillion: 14.4, cacheHitPricePerMillion: 0.72, outputPricePerMillion: 72 },
    USD: { inputPricePerMillion: 2, cacheHitPricePerMillion: 0.1, outputPricePerMillion: 10 }
  },
  'gpt-6.3-astra': {
    CNY: { inputPricePerMillion: 57.6, cacheHitPricePerMillion: 2.88, outputPricePerMillion: 288 },
    USD: { inputPricePerMillion: 8, cacheHitPricePerMillion: 0.4, outputPricePerMillion: 40 }
  }
}

export const DEFAULT_AI_MODEL_CATALOG: readonly AiCloudModelOption[] = [
  {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash',
    description: '极速轻量，日常写作、知识检索与整理主力',
    provider: 'deepseek',
    enabled: true,
    isDefault: true,
    ...OFFICIAL_MODEL_PRICING['deepseek-flash']!.CNY,
    offPeakDiscount: true,
    supportsReasoning: true,
    reasoningLevels: ['none', 'low', 'high', 'max'],
    defaultReasoningEffort: 'low'
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    description: '旗舰深度推理，适合复杂规划与跨文档综合分析',
    provider: 'deepseek',
    enabled: true,
    ...OFFICIAL_MODEL_PRICING['deepseek-v4-pro']!.CNY,
    offPeakDiscount: true,
    supportsReasoning: true,
    reasoningLevels: ['none', 'low', 'high', 'max'],
    defaultReasoningEffort: 'high'
  },
  {
    id: 'gpt-6-luna',
    label: 'GPT-6 Luna',
    description: 'OpenAI 轻量高速模型，适合快速润色与对话',
    provider: 'openai',
    enabled: false,
    ...OFFICIAL_MODEL_PRICING['gpt-6-luna']!.CNY,
    offPeakDiscount: false,
    supportsReasoning: true,
    reasoningLevels: ['none', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'low'
  },
  {
    id: 'gpt-6.1-terra',
    label: 'GPT-6.1 Terra',
    description: 'OpenAI 均衡主力模型，兼顾速度与推理质量',
    provider: 'openai',
    enabled: false,
    ...OFFICIAL_MODEL_PRICING['gpt-6.1-terra']!.CNY,
    offPeakDiscount: false,
    supportsReasoning: true,
    reasoningLevels: ['none', 'low', 'medium', 'high'],
    defaultReasoningEffort: 'medium'
  },
  {
    id: 'gpt-6.2-sol',
    label: 'GPT-6.2 Sol',
    description: 'OpenAI 深度推理模型，适合高难度分析与规划',
    provider: 'openai',
    enabled: false,
    ...OFFICIAL_MODEL_PRICING['gpt-6.2-sol']!.CNY,
    offPeakDiscount: false,
    supportsReasoning: true,
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'high'
  },
  {
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3 Astra',
    provider: 'openai',
    enabled: false,
    ...OFFICIAL_MODEL_PRICING['gpt-6.3-astra']!.CNY,
    offPeakDiscount: false,
    supportsReasoning: true,
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'high'
  }
] as const

export function defaultModelCatalogForCurrency(currency: AiBillingCurrency): AiCloudModelOption[] {
  return DEFAULT_AI_MODEL_CATALOG.map(model => ({
    ...model, ...OFFICIAL_MODEL_PRICING[model.id]![currency], reasoningLevels: model.reasoningLevels?.slice()
  }))
}

export const syncEntityTypes = [
  'document',
  'tag',
  'database',
  'database_property',
  'database_view',
  'database_row',
  'canvas',
  'canvas_node',
  'canvas_edge',
  'vault_settings'
] as const
export type SyncEntityType = typeof syncEntityTypes[number]

export const devicePlatforms = ['darwin', 'win32', 'linux', 'web'] as const
export type DevicePlatform = typeof devicePlatforms[number]

export const userRoles = ['user', 'admin'] as const
export type UserRole = typeof userRoles[number]

export const userStatuses = ['active', 'banned'] as const
export type UserStatus = typeof userStatuses[number]

export const registrationModes = ['open', 'invite_only', 'closed'] as const
export type RegistrationMode = typeof registrationModes[number]

export const conflictResolutionStrategies = ['keep_local', 'use_remote', 'keep_both'] as const
export type ConflictResolutionStrategy = typeof conflictResolutionStrategies[number]

export const syncConnectionStatuses = ['logged_out', 'idle', 'syncing', 'offline', 'conflict', 'error'] as const
export type SyncConnectionStatus = typeof syncConnectionStatuses[number]

const noNullChars = (label: string) =>
  z.string().refine(value => !value.includes('\0'), `${label}不能包含空字符`)

export const cloudServerUrlSchema = z.string().trim().min(1, '服务器地址不能为空').max(256)
  .refine(value => {
    try {
      const parsed = new URL(value)
      if (parsed.protocol === 'https:') return true
      if (parsed.protocol === 'http:') {
        return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname.startsWith('10.') || parsed.hostname.startsWith('100.') || parsed.hostname.startsWith('192.168.')
      }
      return false
    } catch {
      return false
    }
  }, '仅支持 https:// 或本地/私网 http:// 服务器地址')

export const emailSchema = z.string().trim().toLowerCase().email('请输入有效的邮箱地址').max(180)
export const passwordSchema = z.string().min(8, '密码至少需要 8 位字符').max(128, '密码不能超过 128 位')
export const displayNameSchema = noNullChars('昵称').pipe(z.string().trim().min(1).max(64))
export const deviceNameSchema = noNullChars('设备名称').pipe(z.string().trim().min(1).max(100))
export const inviteCodeSchema = z.string().trim().min(4).max(64).regex(/^[A-Za-z0-9_-]+$/, '邀请码格式无效')
export const sha256HexSchema = z.string().regex(/^[a-f0-9]{64}$/, '无效的 SHA-256 哈希')
export const entityIdSchema = z.string().min(1).max(128).refine(value => !value.includes('\0'), '实体 ID 无效')

export const registerRequestSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema.optional(),
  inviteCode: inviteCodeSchema.optional(),
  deviceName: deviceNameSchema,
  platform: z.enum(devicePlatforms)
})

export const loginRequestSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, '请输入密码').max(128),
  deviceName: deviceNameSchema,
  platform: z.enum(devicePlatforms)
})

export const refreshRequestSchema = z.strictObject({
  refreshToken: z.string().min(16).max(512)
})

export const clientRegisterInputSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema,
  displayName: displayNameSchema.optional(),
  inviteCode: inviteCodeSchema.optional(),
  serverUrl: cloudServerUrlSchema.optional()
})

export const clientLoginInputSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1, '请输入密码').max(128),
  serverUrl: cloudServerUrlSchema.optional()
})

export interface CloudUserProfile {
  id: string
  email: string
  displayName: string
  role: UserRole
  status: UserStatus
  storageUsedBytes: number
  storageQuotaBytes: number
  aiDailyUsed: number
  aiDailyQuota: number
  aiDailyTokenQuota?: number
  aiDailyTokensUsed?: number
  aiBonusTokens?: number
  aiBillingCurrency?: AiBillingCurrency
  aiCreditBalance?: number
  aiCreditSpentTotal?: number
  aiUnlimited?: boolean
  createdAt: number
}

export interface CloudDevice {
  id: string
  name: string
  platform: DevicePlatform
  lastSeenAt: number
  createdAt: number
  isCurrent?: boolean
}

export interface AuthSessionResponse {
  user: CloudUserProfile
  device: CloudDevice
  accessToken: string
  refreshToken: string
  expiresAt: number
}

export const syncMutationSchema = z.strictObject({
  entityType: z.enum(syncEntityTypes),
  entityId: entityIdSchema,
  baseRevision: z.int().min(0),
  clientRevision: z.int().min(1),
  updatedAt: z.int().min(0),
  deletedAt: z.int().min(0).nullable(),
  payload: z.record(z.string(), z.unknown())
})

export const syncPushRequestSchema = z.strictObject({
  vaultId: entityIdSchema,
  clientCursor: z.int().min(0),
  mutations: z.array(syncMutationSchema).max(500)
})

export const syncPullQuerySchema = z.strictObject({
  vaultId: entityIdSchema,
  since: z.int().min(0).default(0),
  limit: z.int().min(1).max(500).default(200)
})

export const assetCheckRequestSchema = z.strictObject({
  hashes: z.array(sha256HexSchema).max(200)
})

export interface SyncAppliedItem {
  entityType: SyncEntityType
  entityId: string
  revision: number
  syncSeq: number
}

export interface SyncConflictItem {
  entityType: SyncEntityType
  entityId: string
  title: string
  baseRevision: number
  localRevision: number
  remoteRevision: number
  localUpdatedAt: number
  remoteUpdatedAt: number
  localPayload: Record<string, unknown>
  remotePayload: Record<string, unknown>
}

export interface SyncConflictRecord extends SyncConflictItem {
  id: string
  detectedAt: number
  localPreviewText: string
  remotePreviewText: string
}

export interface SyncPushResponse {
  cursor: number
  applied: SyncAppliedItem[]
  conflicts: SyncConflictItem[]
}

export interface SyncRemoteChange {
  syncSeq: number
  entityType: SyncEntityType
  entityId: string
  revision: number
  updatedAt: number
  deletedAt: number | null
  payload: Record<string, unknown>
}

export interface SyncPullResponse {
  cursor: number
  hasMore: boolean
  changes: SyncRemoteChange[]
}

export interface AssetCheckResponse {
  existing: string[]
  missing: string[]
}

export interface SyncConnectionState {
  status: SyncConnectionStatus
  serverUrl: string
  user: CloudUserProfile | null
  device: CloudDevice | null
  lastSyncedAt: number | null
  pendingCount: number
  conflictCount: number
  lastError: string | null
}

// ---------------------------------------------------------------------------
// Admin Console API contracts (shared between server/ and server/admin-ui/)
// ---------------------------------------------------------------------------

export interface AdminRuntimeConfig {
  registrationMode: RegistrationMode
  defaultStorageQuotaBytes: number
  maxAssetSizeBytes: number
  aiProxyEnabled: boolean
  aiUpstreamBaseUrl: string
  aiUpstreamModel: string
  aiUpstreamApiKeyConfigured: boolean
  aiDefaultDailyQuota: number
  aiBillingCurrency?: AiBillingCurrency
  aiDefaultCreditBalance?: number
  aiDefaultDailyTokenQuota?: number
  aiOutputTokenWeight?: number
  aiInputPricePerMillionCny?: number
  aiCacheHitPricePerMillion?: number
  aiOutputPricePerMillionCny?: number
  aiMaxStepsPerRun?: number
  aiProviders?: AdminAiProviderConfig[]
  aiModels?: AiCloudModelOption[]
}

export const adminUpdateRuntimeConfigSchema = z.strictObject({
  registrationMode: z.enum(registrationModes).optional(),
  defaultStorageQuotaBytes: z.int().min(10 * 1024 * 1024).max(100 * 1024 * 1024 * 1024).optional(),
  maxAssetSizeBytes: z.int().min(1024 * 1024).max(256 * 1024 * 1024).optional(),
  aiProxyEnabled: z.boolean().optional(),
  aiUpstreamBaseUrl: z.string().trim().max(256).optional(),
  aiUpstreamModel: z.string().trim().max(128).optional(),
  aiUpstreamApiKey: z.string().max(512).optional(),
  aiDefaultDailyQuota: z.int().min(0).max(10_000).optional(),
  aiBillingCurrency: z.enum(aiBillingCurrencies).optional(),
  aiDefaultCreditBalance: z.number().min(0).max(1_000_000).optional(),
  aiDefaultDailyTokenQuota: z.int().min(0).max(500_000_000).optional(),
  aiOutputTokenWeight: z.number().min(0.1).max(20).optional(),
  aiInputPricePerMillionCny: z.number().min(0).max(10_000).optional(),
  aiCacheHitPricePerMillion: z.number().min(0).max(10_000).optional(),
  aiOutputPricePerMillionCny: z.number().min(0).max(10_000).optional(),
  aiMaxStepsPerRun: z.int().min(1).max(30).optional(),
  aiProviders: z.array(adminAiProviderUpdateSchema).max(6).optional(),
  aiModels: z.array(aiCloudModelOptionSchema).max(30).optional()
})

export interface AdminTopAiConsumer {
  userId: string
  email: string
  displayName: string
  inputTokens: number
  cachedInputTokens?: number
  outputTokens: number
  billedTokens: number
  estimatedCostCny: number
  requestCount: number
}

export interface AdminOverviewStats {
  totalUsers: number
  activeUsers7d: number
  bannedUsers: number
  totalDevices: number
  totalSyncedEntities: number
  totalAssetsCount: number
  totalStorageUsedBytes: number
  deduplicatedBlobBytes: number
  diskFreeBytes: number | null
  diskTotalBytes: number | null
  aiRequestsToday: number
  aiRequests7d: number
  aiBillingCurrency?: AiBillingCurrency
  aiInputTokensToday?: number
  aiCachedInputTokensToday?: number
  aiOutputTokensToday?: number
  aiBilledTokensToday?: number
  aiEstimatedCostCnyToday?: number
  aiInputTokens7d?: number
  aiCachedInputTokens7d?: number
  aiOutputTokens7d?: number
  aiBilledTokens7d?: number
  aiEstimatedCostCny7d?: number
  aiTopConsumers7d?: AdminTopAiConsumer[]
  uptimeSeconds: number
  dbSizeBytes: number
}

export interface AdminUserRow {
  id: string
  email: string
  displayName: string
  role: UserRole
  status: UserStatus
  deviceCount: number
  entityCount: number
  storageUsedBytes: number
  storageQuotaBytes: number
  aiDailyUsed: number
  aiDailyQuota: number
  aiBillingCurrency?: AiBillingCurrency
  aiCreditBalance?: number
  aiCreditSpentTotal?: number
  aiDailyTokenQuota?: number
  aiDailyTokensUsed?: number
  aiInputTokensToday?: number
  aiCachedInputTokensToday?: number
  aiOutputTokensToday?: number
  aiBonusTokens?: number
  aiUnlimited?: boolean
  aiEstimatedCostCny7d?: number
  lastActiveAt: number | null
  createdAt: number
}

export const adminUpdateUserSchema = z.strictObject({
  status: z.enum(userStatuses).optional(),
  storageQuotaBytes: z.int().min(0).max(500 * 1024 * 1024 * 1024).optional(),
  aiDailyQuota: z.int().min(0).max(100_000).optional(),
  aiCreditBalance: z.number().min(0).max(1_000_000).optional(),
  aiCreditBalanceDelta: z.number().min(-1_000_000).max(1_000_000).optional(),
  aiDailyTokenQuota: z.int().min(0).max(500_000_000).optional(),
  aiBonusTokens: z.int().min(0).max(1_000_000_000).optional(),
  aiBonusTokensDelta: z.int().min(-1_000_000_000).max(1_000_000_000).optional(),
  aiUnlimited: z.boolean().optional(),
  displayName: displayNameSchema.optional(),
  role: z.enum(userRoles).optional()
})

export const adminResetPasswordSchema = z.strictObject({
  newPassword: passwordSchema
})

export interface AdminInviteCode {
  code: string
  createdBy: string
  maxUses: number
  usedCount: number
  expiresAt: number | null
  revokedAt: number | null
  createdAt: number
}

export const adminCreateInvitesSchema = z.strictObject({
  count: z.int().min(1).max(50).default(5),
  maxUses: z.int().min(1).max(1000).default(1),
  expiresInDays: z.int().min(1).max(365).nullable().optional()
})

export interface AdminAuditEntry {
  id: string
  actorEmail: string
  action: string
  targetType: string
  targetId: string | null
  detail: string
  createdAt: number
}

export interface AdminBackupResult {
  filename: string
  sizeBytes: number
  createdAt: number
}

export interface AdminGcResult {
  removedBlobs: number
  reclaimedBytes: number
}

export type RegisterRequest = z.infer<typeof registerRequestSchema>
export type LoginRequest = z.infer<typeof loginRequestSchema>
export type ClientRegisterInput = z.infer<typeof clientRegisterInputSchema>
export type ClientLoginInput = z.infer<typeof clientLoginInputSchema>
export type SyncMutation = z.infer<typeof syncMutationSchema>
export type SyncPushRequest = z.infer<typeof syncPushRequestSchema>
export type SyncPullQuery = z.input<typeof syncPullQuerySchema>
export type AdminUpdateRuntimeConfigInput = z.infer<typeof adminUpdateRuntimeConfigSchema>
export type AdminUpdateUserInput = z.infer<typeof adminUpdateUserSchema>
export type AdminCreateInvitesInput = z.input<typeof adminCreateInvitesSchema>

// ---------------------------------------------------------------------------
// Desktop Client IPC Contract
// ---------------------------------------------------------------------------

export interface SyncIpcContract {
  'sync:getState': () => SyncConnectionState
  'sync:setServerUrl': (serverUrl: string) => SyncConnectionState
  'sync:register': (input: ClientRegisterInput) => SyncConnectionState
  'sync:login': (input: ClientLoginInput) => SyncConnectionState
  'sync:logout': () => SyncConnectionState
  'sync:syncNow': () => SyncConnectionState
  'sync:listDevices': () => CloudDevice[]
  'sync:revokeDevice': (deviceId: string) => { ok: true }
  'sync:listConflicts': () => SyncConflictRecord[]
  'sync:resolveConflict': (conflictId: string, strategy: ConflictResolutionStrategy) => SyncConnectionState
}

export type SyncApi = {
  [K in keyof SyncIpcContract as K extends `sync:${infer Method}` ? Method : never]:
    (...args: Parameters<SyncIpcContract[K]>) => Promise<ReturnType<SyncIpcContract[K]>>
}

const empty = z.tuple([])
export const syncArgValidators = {
  'sync:getState': empty,
  'sync:setServerUrl': z.tuple([cloudServerUrlSchema]),
  'sync:register': z.tuple([clientRegisterInputSchema]),
  'sync:login': z.tuple([clientLoginInputSchema]),
  'sync:logout': empty,
  'sync:syncNow': empty,
  'sync:listDevices': empty,
  'sync:revokeDevice': z.tuple([entityIdSchema]),
  'sync:listConflicts': empty,
  'sync:resolveConflict': z.tuple([entityIdSchema, z.enum(conflictResolutionStrategies)])
} satisfies { [K in keyof SyncIpcContract]: z.ZodType<Parameters<SyncIpcContract[K]>> }
