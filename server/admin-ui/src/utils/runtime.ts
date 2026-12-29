import {
  adminUpdateRuntimeConfigSchema, DEFAULT_AI_BILLING_CURRENCY, DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION,
  DEFAULT_AI_DAILY_TOKEN_QUOTA, DEFAULT_AI_DEFAULT_CREDIT_BALANCE, DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY,
  DEFAULT_AI_MAX_STEPS_PER_RUN, DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY, DEFAULT_AI_OUTPUT_TOKEN_WEIGHT,
  type AdminRuntimeConfig, type AdminUpdateRuntimeConfigInput, type AiBillingCurrency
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

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase()
}

export function detectAiUpstreamPreset(url: string): AiUpstreamPresetId {
  const normalized = normalizeUrl(url)
  for (const preset of aiUpstreamPresets) {
    if (preset.baseUrl && normalizeUrl(preset.baseUrl) === normalized) return preset.id
  }
  return 'custom'
}

export function presetById(id: AiUpstreamPresetId) {
  return aiUpstreamPresets.find(item => item.id === id) ?? aiUpstreamPresets[2]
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
    aiMaxStepsPerRun: String(config.aiMaxStepsPerRun ?? DEFAULT_AI_MAX_STEPS_PER_RUN)
  }
}

type ProxyDraft = ReturnType<typeof proxyFields>

function billingError(draft: ProxyDraft) {
  for (const field of billingKeys) {
    const value = draft[field].trim()
    if (!value || !adminUpdateRuntimeConfigSchema.shape[field].safeParse(Number(value)).success) {
      return billingErrors[field]
    }
  }
  return ''
}

export function billingExample(draft: ProxyDraft) {
  if (billingError(draft)) return null
  const input = 10_000
  const cached = 6_000
  const uncached = input - cached
  const output = 2_000
  const billed = Math.round(input + output * Number(draft.aiOutputTokenWeight))
  const cost = (
    uncached * Number(draft.aiInputPricePerMillionCny) +
    cached * Number(draft.aiCacheHitPricePerMillion) +
    output * Number(draft.aiOutputPricePerMillionCny)
  ) / 1_000_000
  return { input, cached, output, billed, cost, currency: draft.aiBillingCurrency }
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
  const url = draft.url.trim()
  const model = draft.model.trim()
  const key = draft.key.trim()
  if (!draft.daily.trim() || !Number.isInteger(daily) || daily < 0 || daily > 10000) {
    throw new AdminError('每日免费次数应为 0 至 10,000 之间的整数')
  }
  if (url) {
    const parsed = URL.canParse(url) ? new URL(url) : null
    if (!parsed || !['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new AdminError('请输入有效的 HTTP 或 HTTPS 上游地址，请勿在地址中包含账号或密码')
    }
  }
  if (draft.enabled && (!url || !model || !(key || config.aiUpstreamApiKeyConfigured))) {
    throw new AdminError('开启代理前，请填写上游地址、模型名称并配置 API Key')
  }
  if (draft.enabled !== config.aiProxyEnabled) patch.aiProxyEnabled = draft.enabled
  if (daily !== config.aiDefaultDailyQuota) patch.aiDefaultDailyQuota = daily
  if (url !== config.aiUpstreamBaseUrl) patch.aiUpstreamBaseUrl = url
  if (model !== config.aiUpstreamModel) patch.aiUpstreamModel = model
  // An empty password field means "keep current key", never "clear key".
  if (key) patch.aiUpstreamApiKey = key
  return patch
}
