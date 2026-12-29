import {
  adminUpdateRuntimeConfigSchema, DEFAULT_AI_BILLING_CURRENCY, DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION,
  DEFAULT_AI_DAILY_TOKEN_QUOTA, DEFAULT_AI_DEFAULT_CREDIT_BALANCE, DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY,
  DEFAULT_AI_MAX_STEPS_PER_RUN, DEFAULT_AI_MODEL_CATALOG, DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY,
  DEFAULT_AI_OUTPUT_TOKEN_WEIGHT, DEFAULT_AI_PROVIDERS, OFFICIAL_MODEL_PRICING,
  defaultModelCatalogForCurrency, providerApiMode,
  type AdminAiProviderConfig, type AdminAiProviderUpdate, type AdminRuntimeConfig,
  type AdminUpdateRuntimeConfigInput, type AiApiMode, type AiBillingCurrency, type AiCloudModelOption,
  type AiCloudProviderId, type AiReasoningEffort
} from '../../../../src/shared/contracts/sync'
import { AdminError } from '../api/adminClient'
import { MB } from './format'

const billingErrors = {
  aiDefaultCreditBalance: '新用户默认赠送余额应在 0 至 1,000,000 之间',
  aiDefaultDailyTokenQuota: '默认每日 Token 额度应为 0 至 500,000,000 之间的整数',
  aiOutputTokenWeight: '输出 Token 折算倍率应在 0.1 至 20 之间',
  aiInputPricePerMillionCny: '输入单价应在 0 至 10,000 之间',
  aiCacheHitPricePerMillion: '缓存命中单价应在 0 至 10,000 之间',
  aiOutputPricePerMillionCny: '输出单价应在 0 至 10,000 之间',
  aiMaxStepsPerRun: '单次 Agent 任务最大步数应为 1 至 30 之间的整数'
}
const billingKeys = Object.keys(billingErrors) as Array<keyof typeof billingErrors>

export const aiUpstreamPresets = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', currency: 'CNY' as AiBillingCurrency },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', currency: 'USD' as AiBillingCurrency },
  { id: 'custom', label: '自定义', baseUrl: '', currency: null }
] as const

export type AiUpstreamPresetId = typeof aiUpstreamPresets[number]['id']

export const reasoningLevelLabels: Record<AiReasoningEffort, string> = {
  none: '关闭',
  low: '低',
  medium: '中',
  high: '高',
  max: '极致'
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase()
}

export function detectAiUpstreamPreset(url: string): AiUpstreamPresetId {
  const normalized = normalizeUrl(url)
  if (normalized.includes('deepseek.com')) return 'deepseek'
  if (normalized.includes('openai.com')) return 'openai'
  return 'custom'
}

export function presetById(id: AiUpstreamPresetId) {
  return aiUpstreamPresets.find(item => item.id === id) ?? aiUpstreamPresets[2]
}

export interface ProviderDraft {
  id: AiCloudProviderId
  label: string
  enabled: boolean
  baseUrl: string
  apiMode: AiApiMode
  apiKeyConfigured: boolean
  apiKey: string
}

export interface ModelDraft {
  id: string
  label: string
  description: string
  provider: AiCloudProviderId
  enabled: boolean
  isDefault: boolean
  inputPrice: string
  cacheHitPrice: string
  outputPrice: string
  offPeakDiscount: boolean
  supportsReasoning: boolean
  reasoningLevels: AiReasoningEffort[]
  defaultReasoningEffort: AiReasoningEffort
}

function initialProviders(config: AdminRuntimeConfig): ProviderDraft[] {
  if (config.aiProviders?.length) {
    return DEFAULT_AI_PROVIDERS.map(def => {
      const existing: AdminAiProviderConfig | undefined = config.aiProviders?.find(p => p.id === def.id)
      return {
        id: def.id,
        label: existing?.label ?? def.label,
        enabled: existing?.enabled ?? def.enabled,
        baseUrl: existing?.baseUrl ?? def.baseUrl,
        apiMode: providerApiMode(def.id, existing?.apiMode),
        apiKeyConfigured: existing?.apiKeyConfigured ?? false,
        apiKey: ''
      }
    })
  }
  const detected = detectAiUpstreamPreset(config.aiUpstreamBaseUrl)
  return DEFAULT_AI_PROVIDERS.map(def => ({
    id: def.id,
    label: def.label,
    enabled: def.id === detected,
    baseUrl: def.id === detected ? config.aiUpstreamBaseUrl : def.baseUrl,
    apiMode: providerApiMode(def.id, def.apiMode),
    apiKeyConfigured: def.id === detected ? config.aiUpstreamApiKeyConfigured : false,
    apiKey: ''
  }))
}

function toModelDraft(model: AiCloudModelOption): ModelDraft {
  const levels: AiReasoningEffort[] = model.reasoningLevels?.length
    ? [...model.reasoningLevels]
    : (model.provider === 'deepseek' ? ['none', 'low', 'high', 'max'] : ['none', 'low', 'medium', 'high'])
  return {
    id: model.id,
    label: model.label,
    description: model.description ?? '',
    provider: model.provider,
    enabled: model.enabled,
    isDefault: Boolean(model.isDefault),
    inputPrice: String(model.inputPricePerMillion),
    cacheHitPrice: String(model.cacheHitPricePerMillion),
    outputPrice: String(model.outputPricePerMillion),
    offPeakDiscount: Boolean(model.offPeakDiscount),
    supportsReasoning: model.supportsReasoning ?? true,
    reasoningLevels: levels,
    defaultReasoningEffort: model.defaultReasoningEffort ?? (levels.includes('low') ? 'low' : levels[0] ?? 'low')
  }
}

function initialModels(config: AdminRuntimeConfig): ModelDraft[] {
  if (config.aiModels?.length) {
    return config.aiModels.map(toModelDraft)
  }
  return defaultModelCatalogForCurrency(config.aiBillingCurrency ?? DEFAULT_AI_BILLING_CURRENCY).map(toModelDraft)
}

const emptyPrices = { inputPrice: '', cacheHitPrice: '', outputPrice: '' }

function officialPrices(modelId: string, currency: AiBillingCurrency) {
  const rates = OFFICIAL_MODEL_PRICING[modelId.trim()]?.[currency]
  if (!rates) return
  return {
    inputPrice: String(rates.inputPricePerMillion),
    cacheHitPrice: String(rates.cacheHitPricePerMillion),
    outputPrice: String(rates.outputPricePerMillion)
  }
}

export function applyOfficialPricing(models: ModelDraft[], currency: AiBillingCurrency, provider?: AiCloudProviderId): ModelDraft[] {
  return models.map(model => {
    if (provider && model.provider !== provider) return model
    const prices = officialPrices(model.id, currency)
    return prices ? { ...model, ...prices } : model
  })
}

// Typing a model ID should behave like selecting it from the probe results, without erasing manual prices.
export function changeModelId(model: ModelDraft, id: string, currency: AiBillingCurrency): ModelDraft {
  const previous = officialPrices(model.id, currency) ?? emptyPrices
  const automatic = model.inputPrice === previous.inputPrice && model.cacheHitPrice === previous.cacheHitPrice &&
    model.outputPrice === previous.outputPrice
  return automatic ? { ...model, id, ...(officialPrices(id, currency) ?? emptyPrices) } : { ...model, id }
}

export function isProviderReady(provider: ProviderDraft | undefined): boolean {
  return Boolean(
    provider?.enabled &&
    provider.baseUrl.trim() &&
    (provider.apiKey.trim() || provider.apiKeyConfigured)
  )
}

export function getLiveModels(models: ModelDraft[], providers: ProviderDraft[]): ModelDraft[] {
  const readyIds = new Set(providers.filter(isProviderReady).map(p => p.id))
  return models.filter(m => m.enabled && readyIds.has(m.provider))
}

/**
 * Keep exactly one valid default model whenever enabled models or provider availability change.
 * Prefers a currently live model (enabled + ready provider), then any enabled model.
 */
export function ensureValidDefault(models: ModelDraft[], providers: ProviderDraft[]): ModelDraft[] {
  if (!models.length) return models
  const readyIds = new Set(providers.filter(isProviderReady).map(p => p.id))
  const currentDefault = models.find(m => m.isDefault)
  const currentIsLive = Boolean(currentDefault && currentDefault.enabled && readyIds.has(currentDefault.provider))
  if (currentIsLive) {
    return models.map(m => ({ ...m, isDefault: m === currentDefault }))
  }
  const fallback =
    models.find(m => m.enabled && readyIds.has(m.provider)) ??
    models.find(m => m.enabled)
  if (!fallback) {
    return models.map(m => (m.isDefault ? { ...m, isDefault: false } : m))
  }
  return models.map(m => ({ ...m, isDefault: m === fallback }))
}

export function createBlankModel(
  provider: AiCloudProviderId,
  modelId = '',
  currency: AiBillingCurrency = 'CNY'
): ModelDraft {
  const trimmed = modelId.trim()
  const preset = DEFAULT_AI_MODEL_CATALOG.find(model => model.id === trimmed)
  const levels: AiReasoningEffort[] = preset?.reasoningLevels?.slice() ??
    (provider === 'deepseek' ? ['none', 'low', 'high', 'max'] : ['none', 'low', 'medium', 'high'])
  return {
    id: trimmed,
    label: trimmed || '新模型',
    description: '',
    provider,
    enabled: true,
    isDefault: false,
    ...(officialPrices(trimmed, currency) ?? emptyPrices),
    offPeakDiscount: provider === 'deepseek',
    supportsReasoning: true,
    reasoningLevels: levels,
    defaultReasoningEffort: preset?.defaultReasoningEffort ?? 'low'
  }
}

export function policyFields(config: AdminRuntimeConfig) {
  return {
    registrationMode: config.registrationMode,
    storage: String(config.defaultStorageQuotaBytes / MB),
    attachment: String(config.maxAssetSizeBytes / MB)
  }
}

export function proxyFields(config: AdminRuntimeConfig) {
  return {
    enabled: config.aiProxyEnabled, url: config.aiUpstreamBaseUrl, model: config.aiUpstreamModel,
    daily: String(config.aiDefaultDailyQuota), key: '',
    aiBillingCurrency: (config.aiBillingCurrency ?? DEFAULT_AI_BILLING_CURRENCY) as AiBillingCurrency,
    aiDefaultCreditBalance: String(config.aiDefaultCreditBalance ?? DEFAULT_AI_DEFAULT_CREDIT_BALANCE),
    aiDefaultDailyTokenQuota: String(config.aiDefaultDailyTokenQuota ?? DEFAULT_AI_DAILY_TOKEN_QUOTA),
    aiOutputTokenWeight: String(config.aiOutputTokenWeight ?? DEFAULT_AI_OUTPUT_TOKEN_WEIGHT),
    aiInputPricePerMillionCny: String(config.aiInputPricePerMillionCny ?? DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY),
    aiCacheHitPricePerMillion: String(config.aiCacheHitPricePerMillion ?? DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION),
    aiOutputPricePerMillionCny: String(config.aiOutputPricePerMillionCny ?? DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY),
    aiMaxStepsPerRun: String(config.aiMaxStepsPerRun ?? DEFAULT_AI_MAX_STEPS_PER_RUN),
    providers: initialProviders(config),
    models: initialModels(config)
  }
}

export type ProxyDraft = ReturnType<typeof proxyFields>

function billingError(draft: ProxyDraft) {
  for (const field of billingKeys) {
    const value = draft[field].trim()
    if (!value || !adminUpdateRuntimeConfigSchema.shape[field].safeParse(Number(value)).success) {
      return billingErrors[field]
    }
  }
  return ''
}

function validPrice(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return false
  const n = Number(trimmed)
  return Number.isFinite(n) && n >= 0 && n <= 10_000
}

export function billingExample(draft: ProxyDraft, model?: ModelDraft) {
  if (billingError(draft)) return null
  const target = model ?? draft.models.find(m => m.enabled && m.isDefault) ?? draft.models.find(m => m.enabled)
  if (target && ![target.inputPrice, target.cacheHitPrice, target.outputPrice].every(validPrice)) return null
  const inPrice = target ? Number(target.inputPrice) : Number(draft.aiInputPricePerMillionCny)
  const cachePrice = target ? Number(target.cacheHitPrice) : Number(draft.aiCacheHitPricePerMillion)
  const outPrice = target ? Number(target.outputPrice) : Number(draft.aiOutputPricePerMillionCny)
  if (![inPrice, cachePrice, outPrice].every(n => Number.isFinite(n) && n >= 0 && n <= 10_000)) return null
  const input = 10_000
  const cached = 6_000
  const uncached = input - cached
  const output = 2_000
  const billed = Math.round(input + output * Number(draft.aiOutputTokenWeight))
  const cost = (uncached * inPrice + cached * cachePrice + output * outPrice) / 1_000_000
  return {
    modelLabel: target?.label ?? (draft.model || '当前模型'),
    input, cached, output, billed, cost, currency: draft.aiBillingCurrency
  }
}

export function policyPatch(config: AdminRuntimeConfig, draft: ReturnType<typeof policyFields>) {
  const patch: AdminUpdateRuntimeConfigInput = {}
  const storage = Math.round(Number(draft.storage) * MB)
  const limit = Math.round(Number(draft.attachment) * MB)
  if (!(storage >= 10 * MB && storage <= 100 * 1024 * MB)) throw new AdminError('默认存储配额应在 10 MB 至 100 GB 之间')
  if (!(limit >= MB && limit <= 256 * MB)) throw new AdminError('单附件上限应在 1 至 256 MB 之间')
  if (draft.registrationMode !== config.registrationMode) patch.registrationMode = draft.registrationMode
  if (storage !== config.defaultStorageQuotaBytes) patch.defaultStorageQuotaBytes = storage
  if (limit !== config.maxAssetSizeBytes) patch.maxAssetSizeBytes = limit
  return patch
}

function validateUrl(url: string, label: string) {
  if (!url) return
  const parsed = URL.canParse(url) ? new URL(url) : null
  if (!parsed || !['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new AdminError(`${label}的上游地址无效，请填写 HTTP 或 HTTPS 地址且不要包含账号密码`)
  }
}

function serializeModel(m: ModelDraft): AiCloudModelOption {
  const id = m.id.trim()
  const label = m.label.trim()
  if (!id) throw new AdminError('请填写每个模型的上游模型 ID')
  if (!label) throw new AdminError(`请填写模型「${id}」的显示名称`)
  if (!validPrice(m.inputPrice)) throw new AdminError(`模型「${label}」的输入单价应在 0 至 10,000 之间`)
  if (!validPrice(m.cacheHitPrice)) throw new AdminError(`模型「${label}」的缓存命中单价应在 0 至 10,000 之间`)
  if (!validPrice(m.outputPrice)) throw new AdminError(`模型「${label}」的输出单价应在 0 至 10,000 之间`)
  const levels: AiReasoningEffort[] = m.reasoningLevels.length ? m.reasoningLevels : ['none']
  const defaultEffort = levels.includes(m.defaultReasoningEffort) ? m.defaultReasoningEffort : levels[0]!
  return {
    id,
    label,
    ...(m.description.trim() ? { description: m.description.trim() } : {}),
    provider: m.provider,
    enabled: m.enabled,
    ...(m.isDefault ? { isDefault: true } : {}),
    inputPricePerMillion: Number(m.inputPrice),
    cacheHitPricePerMillion: Number(m.cacheHitPrice),
    outputPricePerMillion: Number(m.outputPrice),
    offPeakDiscount: m.offPeakDiscount,
    supportsReasoning: m.supportsReasoning,
    reasoningLevels: levels,
    defaultReasoningEffort: defaultEffort
  }
}

export function proxyPatch(config: AdminRuntimeConfig, draft: ProxyDraft) {
  const patch: AdminUpdateRuntimeConfigInput = {}
  const error = billingError(draft)
  if (error) throw new AdminError(error)
  const initial = proxyFields(config)
  if (draft.aiBillingCurrency !== initial.aiBillingCurrency) patch.aiBillingCurrency = draft.aiBillingCurrency
  for (const field of billingKeys) {
    const value = Number(draft[field])
    if (value !== Number(initial[field])) patch[field] = value
  }
  const daily = Number(draft.daily)
  if (!draft.daily.trim() || !Number.isInteger(daily) || daily < 0 || daily > 10000) {
    throw new AdminError('每日免费次数应为 0 至 10,000 之间的整数')
  }
  if (daily !== config.aiDefaultDailyQuota) patch.aiDefaultDailyQuota = daily
  if (draft.enabled !== config.aiProxyEnabled) patch.aiProxyEnabled = draft.enabled

  // Check multi-provider updates
  const providerUpdates: AdminAiProviderUpdate[] = []
  for (const p of draft.providers) {
    const url = p.baseUrl.trim()
    const key = p.apiKey.trim()
    validateUrl(url, p.label)
    const orig = initial.providers.find(item => item.id === p.id)
    const apiMode = providerApiMode(p.id, p.apiMode)
    const changed = !orig || orig.enabled !== p.enabled || orig.baseUrl !== url || orig.apiMode !== apiMode || Boolean(key)
    if (changed) {
      providerUpdates.push({
        id: p.id,
        label: p.label,
        enabled: p.enabled,
        baseUrl: url,
        apiMode,
        ...(key ? { apiKey: key } : {})
      })
    }
  }
  if (providerUpdates.length) patch.aiProviders = providerUpdates

  // Check curated model catalog updates
  const serializedModels = draft.models.map(serializeModel)
  const seen = new Set<string>()
  for (const item of serializedModels) {
    if (seen.has(item.id)) throw new AdminError(`模型 ID「${item.id}」重复，请修改后再保存`)
    seen.add(item.id)
  }
  const origModels = initial.models.map(serializeModel)
  if (JSON.stringify(serializedModels) !== JSON.stringify(origModels)) {
    patch.aiModels = serializedModels
  }

  // Legacy single-field path (if edited directly without touching providers/models)
  const url = draft.url.trim()
  const model = draft.model.trim()
  const key = draft.key.trim()
  validateUrl(url, '上游')
  if (!patch.aiProviders && !patch.aiModels) {
    if (url !== config.aiUpstreamBaseUrl) patch.aiUpstreamBaseUrl = url
    if (model !== config.aiUpstreamModel) patch.aiUpstreamModel = model
    if (key) patch.aiUpstreamApiKey = key
  }

  if (draft.enabled) {
    const activeProviderIds = new Set(
      draft.providers
        .filter(p => p.enabled && p.baseUrl.trim() && (p.apiKey.trim() || p.apiKeyConfigured))
        .map(p => p.id)
    )
    const hasReadyCatalogModel = serializedModels.some(m => m.enabled && activeProviderIds.has(m.provider))
    const hasLegacyReady = Boolean(url && model && (key || config.aiUpstreamApiKeyConfigured))
    if (!hasReadyCatalogModel && !hasLegacyReady) {
      throw new AdminError('开启代理前，请至少启用一个已配置 API 地址与 API Key 的上游渠道，并上架至少一个该渠道的模型')
    }
  }
  return patch
}
