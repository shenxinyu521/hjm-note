import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION, DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY, DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY,
  DEFAULT_AI_PROVIDERS, aiCloudModelOptionSchema, aiCloudProviderIds, defaultModelCatalogForCurrency, providerApiMode,
  type AdminAiProviderConfig, type AdminRuntimeConfig, type AdminUpdateRuntimeConfigInput,
  type AiApiMode, type AiBillingCurrency, type AiCloudModelOption, type AiCloudProviderId
} from '../../../src/shared/contracts/sync.js'
import { validUpstream, type RuntimeSettings, type ServerConfig } from '../config.js'
import { ApiError } from '../middleware/http.js'
import { fromMicros, toMicros } from './schema.js'

interface StoredProvider {
  id: AiCloudProviderId
  label: string
  enabled: boolean
  baseUrl: string
  apiMode: AiApiMode
  keyEncrypted: string
}

export interface ResolvedCloudModel {
  model: AiCloudModelOption
  provider: AdminAiProviderConfig
  apiKey: string
}

function detectProviderId(url: string): AiCloudProviderId {
  const lower = url.trim().toLowerCase()
  if (lower.includes('deepseek.com')) return 'deepseek'
  if (lower.includes('openai.com')) return 'openai'
  return 'custom'
}

function defaultProvidersFromLegacy(baseUrl: string, keyEncrypted: string): StoredProvider[] {
  const detected = detectProviderId(baseUrl)
  return DEFAULT_AI_PROVIDERS.map(item => ({
    id: item.id,
    label: item.label,
    enabled: item.id === detected,
    baseUrl: item.id === detected ? baseUrl : item.baseUrl,
    apiMode: providerApiMode(item.id, item.apiMode),
    keyEncrypted: item.id === detected ? keyEncrypted : ''
  }))
}

function defaultModelsFromLegacy(
  baseUrl: string,
  modelId: string,
  currency: AiBillingCurrency,
  inputPrice: number,
  cacheHitPrice: number,
  outputPrice: number
): AiCloudModelOption[] {
  const detected = detectProviderId(baseUrl)
  const trimmed = modelId.trim()
  const catalog = defaultModelCatalogForCurrency(currency)
  for (const item of catalog) item.isDefault = false
  // Model IDs are unique even when an official model is served through a relay.
  const matched = catalog.find(item => item.id === trimmed)
  if (matched) {
    matched.provider = detected
    matched.enabled = true
    matched.isDefault = true
    if (detected !== 'deepseek') matched.offPeakDiscount = false
    // The legacy environment defaults are the CNY Flash rates, not a per-model price override.
    if (inputPrice !== DEFAULT_AI_INPUT_PRICE_PER_MILLION_CNY ||
        cacheHitPrice !== DEFAULT_AI_CACHE_HIT_PRICE_PER_MILLION || outputPrice !== DEFAULT_AI_OUTPUT_PRICE_PER_MILLION_CNY) {
      matched.inputPricePerMillion = inputPrice
      matched.cacheHitPricePerMillion = cacheHitPrice
      matched.outputPricePerMillion = outputPrice
    }
    return catalog
  }
  const result = catalog.map(item => ({
    ...item,
    enabled: item.provider === detected ? item.enabled : false
  }))
  if (trimmed) {
    result.unshift({
      id: trimmed,
      label: trimmed,
      description: '当前配置模型',
      provider: detected,
      enabled: true,
      isDefault: true,
      inputPricePerMillion: inputPrice,
      cacheHitPricePerMillion: cacheHitPrice,
      outputPricePerMillion: outputPrice,
      offPeakDiscount: false,
      supportsReasoning: true,
      reasoningLevels: detected === 'deepseek' ? ['none', 'low', 'high', 'max'] : ['none', 'low', 'medium', 'high'],
      defaultReasoningEffort: 'low'
    })
  } else if (result[0]) {
    result[0].isDefault = true
  }
  return result
}

function parseStoredProviders(raw: unknown, fallbackBaseUrl: string, fallbackKeyEncrypted: string): StoredProvider[] {
  if (typeof raw === 'string' && raw.trim() && raw.trim() !== '[]') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length > 0) {
        const byId = new Map<AiCloudProviderId, StoredProvider>()
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue
          const record = item as Record<string, unknown>
          const id = record.id as AiCloudProviderId
          if (!aiCloudProviderIds.includes(id)) continue
          byId.set(id, {
            id,
            label: typeof record.label === 'string' && record.label.trim()
              ? record.label.trim()
              : (DEFAULT_AI_PROVIDERS.find(p => p.id === id)?.label ?? id),
            enabled: Boolean(record.enabled),
            baseUrl: typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '',
            apiMode: providerApiMode(id, record.apiMode),
            keyEncrypted: typeof record.keyEncrypted === 'string' ? record.keyEncrypted : ''
          })
        }
        if (byId.size > 0) {
          return DEFAULT_AI_PROVIDERS.map(def => byId.get(def.id) ?? {
            id: def.id, label: def.label, enabled: false, baseUrl: def.baseUrl, apiMode: 'responses', keyEncrypted: ''
          })
        }
      }
    } catch { /* fallback below */ }
  }
  return defaultProvidersFromLegacy(fallbackBaseUrl, fallbackKeyEncrypted)
}

function parseStoredModels(
  raw: unknown,
  fallbackBaseUrl: string,
  fallbackModel: string,
  currency: AiBillingCurrency,
  inputPrice: number,
  cacheHitPrice: number,
  outputPrice: number
): AiCloudModelOption[] {
  if (typeof raw === 'string' && raw.trim() && raw.trim() !== '[]') {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed) && parsed.length > 0) {
        const items: AiCloudModelOption[] = []
        for (const entry of parsed) {
          const checked = aiCloudModelOptionSchema.safeParse(entry)
          if (checked.success) items.push(checked.data)
        }
        if (items.length > 0) return items
      }
    } catch { /* fallback below */ }
  }
  return defaultModelsFromLegacy(fallbackBaseUrl, fallbackModel, currency, inputPrice, cacheHitPrice, outputPrice)
}

export class RuntimeConfig {
  private readonly key: Buffer

  constructor(private readonly db: DatabaseSync, config: ServerConfig, now: number) {
    this.key = Buffer.from(hkdfSync('sha256', config.jwtSecret, 'hjm-cloud', 'ai-key-v1', 32))
    const initial = config.initial
    const encryptedKey = this.encrypt(initial.aiUpstreamApiKey)
    const providers = defaultProvidersFromLegacy(initial.aiUpstreamBaseUrl, encryptedKey)
    const models = defaultModelsFromLegacy(
      initial.aiUpstreamBaseUrl,
      initial.aiUpstreamModel,
      initial.aiBillingCurrency,
      initial.aiInputPricePerMillionCny,
      initial.aiCacheHitPricePerMillion,
      initial.aiOutputPricePerMillionCny
    )
    const defaultModel = models.find(model => model.isDefault)
    db.prepare(`INSERT INTO runtime_config (singleton, registration_mode, default_storage_quota_bytes,
      max_asset_size_bytes, ai_proxy_enabled, ai_upstream_base_url, ai_upstream_model,
      ai_key_encrypted, ai_default_daily_quota, ai_billing_currency, ai_default_credit_balance_micros,
      ai_default_daily_token_quota, ai_output_token_weight,
      ai_input_price_per_million_cny, ai_cache_hit_price_per_million, ai_output_price_per_million_cny,
      ai_max_steps_per_run, ai_providers_json, ai_models_json, created_at, updated_at)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(singleton) DO NOTHING`)
      .run(initial.registrationMode, initial.defaultStorageQuotaBytes, initial.maxAssetSizeBytes,
        Number(initial.aiProxyEnabled), initial.aiUpstreamBaseUrl, initial.aiUpstreamModel,
        encryptedKey, initial.aiDefaultDailyQuota,
        initial.aiBillingCurrency, toMicros(initial.aiDefaultCreditBalance),
        initial.aiDefaultDailyTokenQuota, initial.aiOutputTokenWeight,
        defaultModel?.inputPricePerMillion ?? initial.aiInputPricePerMillionCny,
        defaultModel?.cacheHitPricePerMillion ?? initial.aiCacheHitPricePerMillion,
        defaultModel?.outputPricePerMillion ?? initial.aiOutputPricePerMillionCny, initial.aiMaxStepsPerRun,
        JSON.stringify(providers), JSON.stringify(models), now, now)

    // Backfill v3 -> v4 migrated databases so their existing provider/model/key stays intact immediately.
    const existing = db.prepare(`SELECT ai_upstream_base_url, ai_upstream_model, ai_key_encrypted, ai_billing_currency,
      ai_input_price_per_million_cny, ai_cache_hit_price_per_million, ai_output_price_per_million_cny,
      ai_providers_json, ai_models_json FROM runtime_config WHERE singleton = 1`).get()
    if (existing && (String(existing.ai_providers_json) === '[]' || String(existing.ai_models_json) === '[]')) {
      const migratedProviders = parseStoredProviders(
        existing.ai_providers_json,
        String(existing.ai_upstream_base_url),
        String(existing.ai_key_encrypted)
      )
      const migratedModels = parseStoredModels(
        existing.ai_models_json,
        String(existing.ai_upstream_base_url),
        String(existing.ai_upstream_model),
        existing.ai_billing_currency === 'USD' ? 'USD' : 'CNY',
        Number(existing.ai_input_price_per_million_cny),
        Number(existing.ai_cache_hit_price_per_million),
        Number(existing.ai_output_price_per_million_cny)
      )
      db.prepare(`UPDATE runtime_config SET ai_providers_json = ?, ai_models_json = ? WHERE singleton = 1`)
        .run(JSON.stringify(migratedProviders), JSON.stringify(migratedModels))
    }
  }

  private encrypt(value: string): string {
    if (!value) return ''
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
  }

  private decrypt(encoded: string): string {
    if (!encoded) return ''
    try {
      const bytes = Buffer.from(encoded, 'base64')
      const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      throw new ApiError(503, 'AI 服务密钥不可用，请联系管理员重新配置')
    }
  }

  private storedProviders(): StoredProvider[] {
    const row = this.db.prepare(`SELECT ai_upstream_base_url, ai_key_encrypted, ai_providers_json
      FROM runtime_config WHERE singleton = 1`).get()
    if (!row) return []
    return parseStoredProviders(row.ai_providers_json, String(row.ai_upstream_base_url), String(row.ai_key_encrypted))
  }

  providerKey(providerId: AiCloudProviderId): string {
    const provider = this.storedProviders().find(item => item.id === providerId)
    if (!provider?.keyEncrypted) return ''
    return this.decrypt(provider.keyEncrypted)
  }

  upstreamKey(): string {
    const encoded = this.db.prepare('SELECT ai_key_encrypted FROM runtime_config').get()?.ai_key_encrypted
    return encoded ? this.decrypt(String(encoded)) : ''
  }

  read(): RuntimeSettings {
    const row = this.db.prepare(`SELECT registration_mode AS registrationMode,
      default_storage_quota_bytes AS defaultStorageQuotaBytes, max_asset_size_bytes AS maxAssetSizeBytes,
      ai_proxy_enabled AS aiProxyEnabled, ai_upstream_base_url AS aiUpstreamBaseUrl,
      ai_upstream_model AS aiUpstreamModel, length(ai_key_encrypted) > 0 AS aiUpstreamApiKeyConfigured,
      ai_default_daily_quota AS aiDefaultDailyQuota, ai_billing_currency AS aiBillingCurrency,
      ai_default_credit_balance_micros AS aiDefaultCreditBalanceMicros,
      ai_default_daily_token_quota AS aiDefaultDailyTokenQuota,
      ai_output_token_weight AS aiOutputTokenWeight, ai_input_price_per_million_cny AS aiInputPricePerMillionCny,
      ai_cache_hit_price_per_million AS aiCacheHitPricePerMillion,
      ai_output_price_per_million_cny AS aiOutputPricePerMillionCny, ai_max_steps_per_run AS aiMaxStepsPerRun,
      ai_key_encrypted AS aiKeyEncrypted, ai_providers_json AS aiProvidersJson, ai_models_json AS aiModelsJson
      FROM runtime_config`).get()!
    const storedProviders = parseStoredProviders(
      row.aiProvidersJson, String(row.aiUpstreamBaseUrl), String(row.aiKeyEncrypted)
    )
    const aiProviders: AdminAiProviderConfig[] = storedProviders.map(({ keyEncrypted, ...rest }) => ({
      ...rest,
      apiKeyConfigured: Boolean(keyEncrypted)
    }))
    const aiBillingCurrency = row.aiBillingCurrency === 'USD' ? 'USD' : 'CNY'
    const aiModels = parseStoredModels(
      row.aiModelsJson, String(row.aiUpstreamBaseUrl), String(row.aiUpstreamModel),
      aiBillingCurrency,
      Number(row.aiInputPricePerMillionCny), Number(row.aiCacheHitPricePerMillion),
      Number(row.aiOutputPricePerMillionCny)
    )
    return {
      registrationMode: row.registrationMode as AdminRuntimeConfig['registrationMode'],
      defaultStorageQuotaBytes: Number(row.defaultStorageQuotaBytes),
      maxAssetSizeBytes: Number(row.maxAssetSizeBytes),
      aiProxyEnabled: Boolean(row.aiProxyEnabled),
      aiUpstreamBaseUrl: String(row.aiUpstreamBaseUrl),
      aiUpstreamModel: String(row.aiUpstreamModel),
      aiUpstreamApiKeyConfigured: Boolean(row.aiUpstreamApiKeyConfigured),
      aiDefaultDailyQuota: Number(row.aiDefaultDailyQuota),
      aiBillingCurrency,
      aiDefaultCreditBalance: fromMicros(Number(row.aiDefaultCreditBalanceMicros)),
      aiDefaultDailyTokenQuota: Number(row.aiDefaultDailyTokenQuota),
      aiOutputTokenWeight: Number(row.aiOutputTokenWeight),
      aiInputPricePerMillionCny: Number(row.aiInputPricePerMillionCny),
      aiCacheHitPricePerMillion: Number(row.aiCacheHitPricePerMillion),
      aiOutputPricePerMillionCny: Number(row.aiOutputPricePerMillionCny),
      aiMaxStepsPerRun: Number(row.aiMaxStepsPerRun),
      aiProviders,
      aiModels
    }
  }

  availableModels(settings = this.read()): AiCloudModelOption[] {
    const activeProviders = new Set(
      settings.aiProviders
        .filter(p => p.enabled && !!p.baseUrl.trim() && p.apiKeyConfigured)
        .map(p => p.id)
    )
    return settings.aiModels.filter(m => m.enabled && activeProviders.has(m.provider))
  }

  resolveModel(requestedModelId?: string, settings = this.read()): ResolvedCloudModel {
    if (!settings.aiProxyEnabled) throw new ApiError(503, '云端 AI 体验暂未开放，请联系管理员')
    const available = this.availableModels(settings)
    const target = requestedModelId?.trim()
      ? available.find(m => m.id === requestedModelId.trim())
      : (available.find(m => m.isDefault) ?? available[0])
    if (!target) {
      if (requestedModelId?.trim()) {
        throw new ApiError(400, `模型「${requestedModelId.trim()}」未上架或所属上游渠道未启用`)
      }
      throw new ApiError(503, '云端 AI 体验暂未配置可用模型，请联系管理员')
    }
    const provider = settings.aiProviders.find(p => p.id === target.provider)
    const apiKey = this.providerKey(target.provider)
    if (!provider || !provider.enabled || !provider.baseUrl.trim() || !apiKey) {
      throw new ApiError(503, '云端 AI 体验暂未配置上游密钥，请联系管理员')
    }
    return { model: target, provider, apiKey }
  }

  update(patch: AdminUpdateRuntimeConfigInput, now: number): RuntimeSettings {
    const previous = this.read()
    const storedProviders = this.storedProviders()
    let nextProviders = storedProviders.map(p => ({ ...p }))
    let nextModels = previous.aiModels.map(m => ({ ...m }))

    // Apply explicit multi-provider updates if provided
    if (patch.aiProviders) {
      for (const update of patch.aiProviders) {
        const target = nextProviders.find(p => p.id === update.id)
        if (!target) continue
        if (update.label !== undefined) target.label = update.label.trim() || target.label
        if (update.enabled !== undefined) target.enabled = update.enabled
        target.apiMode = providerApiMode(target.id, update.apiMode ?? target.apiMode)
        const nextUrl = update.baseUrl !== undefined ? update.baseUrl.trim() : target.baseUrl
        if (!validUpstream(nextUrl)) {
          throw new ApiError(400, `渠道 ${target.label} 的上游地址无效，公网接口必须使用 HTTPS`)
        }
        const urlChanged = target.baseUrl.replace(/\/+$/, '') !== nextUrl.replace(/\/+$/, '')
        target.baseUrl = nextUrl
        if (update.apiKey !== undefined) {
          const trimmedKey = update.apiKey.trim()
          if (!/^[\x21-\x7e]*$/.test(trimmedKey)) throw new ApiError(400, '上游密钥格式无效')
          target.keyEncrypted = trimmedKey ? this.encrypt(trimmedKey) : ''
        } else if (urlChanged) {
          // Never forward a saved secret to a replacement provider URL.
          target.keyEncrypted = ''
        }
      }
    }

    // Apply explicit model catalog updates if provided
    if (patch.aiModels) {
      const seen = new Set<string>()
      const validated: AiCloudModelOption[] = []
      for (const item of patch.aiModels) {
        const id = item.id.trim()
        if (!id || /[\0\r\n]/.test(id)) throw new ApiError(400, '模型 ID 格式无效')
        if (seen.has(id)) throw new ApiError(400, `模型 ID「${id}」不能重复`)
        seen.add(id)
        validated.push({ ...item, id })
      }
      nextModels = validated
    }

    // Legacy single-field patch compatibility (keeps tests & older admin clients in sync)
    let legacyBaseUrl = patch.aiUpstreamBaseUrl ?? previous.aiUpstreamBaseUrl
    let legacyModel = patch.aiUpstreamModel ?? previous.aiUpstreamModel
    let legacyInputPrice = patch.aiInputPricePerMillionCny ?? previous.aiInputPricePerMillionCny
    let legacyCacheHitPrice = patch.aiCacheHitPricePerMillion ?? previous.aiCacheHitPricePerMillion
    let legacyOutputPrice = patch.aiOutputPricePerMillionCny ?? previous.aiOutputPricePerMillionCny

    if (!validUpstream(legacyBaseUrl) || /[\0\r\n]/.test(legacyModel)) {
      throw new ApiError(400, '请检查 AI 模型与上游地址，公网接口必须使用 HTTPS')
    }
    const legacyKey = patch.aiUpstreamApiKey?.trim()
    if (legacyKey !== undefined && !/^[\x21-\x7e]*$/.test(legacyKey)) throw new ApiError(400, '上游密钥格式无效')

    if (!patch.aiProviders && (patch.aiUpstreamBaseUrl !== undefined || patch.aiUpstreamApiKey !== undefined)) {
      const detected = detectProviderId(legacyBaseUrl)
      const target = nextProviders.find(p => p.id === detected)!
      const urlChanged = target.baseUrl.replace(/\/+$/, '') !== legacyBaseUrl.replace(/\/+$/, '')
      target.enabled = true
      target.baseUrl = legacyBaseUrl
      if (legacyKey !== undefined) {
        target.keyEncrypted = legacyKey ? this.encrypt(legacyKey) : ''
      } else if (urlChanged) {
        target.keyEncrypted = ''
      }
    }

    if (!patch.aiModels && (
      patch.aiUpstreamModel !== undefined ||
      patch.aiUpstreamBaseUrl !== undefined ||
      patch.aiInputPricePerMillionCny !== undefined ||
      patch.aiCacheHitPricePerMillion !== undefined ||
      patch.aiOutputPricePerMillionCny !== undefined
    )) {
      const detected = detectProviderId(legacyBaseUrl)
      const activeDefault = nextModels.find(m => m.isDefault) ?? nextModels.find(m => m.enabled) ?? nextModels[0]
      if (patch.aiUpstreamModel !== undefined && activeDefault?.id !== legacyModel) {
        for (const m of nextModels) m.isDefault = false
        const existing = nextModels.find(m => m.id === legacyModel)
        if (existing) {
          existing.provider = detected
          existing.enabled = true
          existing.isDefault = true
          existing.inputPricePerMillion = legacyInputPrice
          existing.cacheHitPricePerMillion = legacyCacheHitPrice
          existing.outputPricePerMillion = legacyOutputPrice
        } else if (legacyModel.trim()) {
          nextModels.unshift({
            id: legacyModel.trim(),
            label: legacyModel.trim(),
            provider: detected,
            enabled: true,
            isDefault: true,
            inputPricePerMillion: legacyInputPrice,
            cacheHitPricePerMillion: legacyCacheHitPrice,
            outputPricePerMillion: legacyOutputPrice,
            offPeakDiscount: false,
            supportsReasoning: true,
            reasoningLevels: ['none', 'low', 'medium', 'high'],
            defaultReasoningEffort: 'low'
          })
        }
      } else if (activeDefault) {
        if (patch.aiUpstreamBaseUrl !== undefined) activeDefault.provider = detected
        if (patch.aiInputPricePerMillionCny !== undefined) activeDefault.inputPricePerMillion = legacyInputPrice
        if (patch.aiCacheHitPricePerMillion !== undefined) activeDefault.cacheHitPricePerMillion = legacyCacheHitPrice
        if (patch.aiOutputPricePerMillionCny !== undefined) activeDefault.outputPricePerMillion = legacyOutputPrice
      }
    }

    // Sync legacy columns from the effective default model & its provider when new fields changed
    const effectiveDefault = nextModels.find(m => m.enabled && m.isDefault) ??
      nextModels.find(m => m.enabled) ?? nextModels[0]
    const effectiveProvider = effectiveDefault
      ? nextProviders.find(p => p.id === effectiveDefault.provider)
      : nextProviders.find(p => p.enabled)
    if (patch.aiModels || patch.aiProviders) {
      if (effectiveDefault) {
        legacyModel = effectiveDefault.id
        legacyInputPrice = effectiveDefault.inputPricePerMillion
        legacyCacheHitPrice = effectiveDefault.cacheHitPricePerMillion
        legacyOutputPrice = effectiveDefault.outputPricePerMillion
      }
      if (effectiveProvider) {
        legacyBaseUrl = effectiveProvider.baseUrl || legacyBaseUrl
      }
    }

    const legacyChanged = previous.aiUpstreamBaseUrl.replace(/\/+$/, '') !== legacyBaseUrl.replace(/\/+$/, '')
    const encryptedLegacy = effectiveProvider
      ? effectiveProvider.keyEncrypted
      : (legacyKey !== undefined ? this.encrypt(legacyKey) : legacyChanged ? '' : null)

    const value = { ...previous, ...patch }
    this.db.prepare(`UPDATE runtime_config SET registration_mode = ?, default_storage_quota_bytes = ?,
      max_asset_size_bytes = ?, ai_proxy_enabled = ?, ai_upstream_base_url = ?, ai_upstream_model = ?,
      ai_key_encrypted = COALESCE(?, ai_key_encrypted), ai_default_daily_quota = ?,
      ai_billing_currency = ?, ai_default_credit_balance_micros = ?,
      ai_default_daily_token_quota = ?, ai_output_token_weight = ?, ai_input_price_per_million_cny = ?,
      ai_cache_hit_price_per_million = ?, ai_output_price_per_million_cny = ?, ai_max_steps_per_run = ?,
      ai_providers_json = ?, ai_models_json = ?, updated_at = ?,
      revision = revision + 1 WHERE singleton = 1`)
      .run(value.registrationMode, value.defaultStorageQuotaBytes, value.maxAssetSizeBytes,
        Number(value.aiProxyEnabled), legacyBaseUrl, legacyModel,
        encryptedLegacy, value.aiDefaultDailyQuota, value.aiBillingCurrency, toMicros(value.aiDefaultCreditBalance),
        value.aiDefaultDailyTokenQuota, value.aiOutputTokenWeight,
        legacyInputPrice, legacyCacheHitPrice, legacyOutputPrice, value.aiMaxStepsPerRun,
        JSON.stringify(nextProviders), JSON.stringify(nextModels), now)
    return this.read()
  }
}

export const dayMs = 86_400_000

export function dayKey(now: number): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
}
