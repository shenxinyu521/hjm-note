import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AdminRuntimeConfig, AdminUpdateRuntimeConfigInput } from '../../../src/shared/contracts/sync.js'
import { validUpstream, type RuntimeSettings, type ServerConfig } from '../config.js'
import { ApiError } from '../middleware/http.js'
import { fromMicros, toMicros } from './schema.js'

export class RuntimeConfig {
  private readonly key: Buffer

  constructor(private readonly db: DatabaseSync, config: ServerConfig, now: number) {
    this.key = Buffer.from(hkdfSync('sha256', config.jwtSecret, 'hjm-cloud', 'ai-key-v1', 32))
    const initial = config.initial
    db.prepare(`INSERT INTO runtime_config (singleton, registration_mode, default_storage_quota_bytes,
      max_asset_size_bytes, ai_proxy_enabled, ai_upstream_base_url, ai_upstream_model,
      ai_key_encrypted, ai_default_daily_quota, ai_billing_currency, ai_default_credit_balance_micros,
      ai_default_daily_token_quota, ai_output_token_weight,
      ai_input_price_per_million_cny, ai_cache_hit_price_per_million, ai_output_price_per_million_cny,
      ai_max_steps_per_run, created_at, updated_at)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(singleton) DO NOTHING`)
      .run(initial.registrationMode, initial.defaultStorageQuotaBytes, initial.maxAssetSizeBytes,
        Number(initial.aiProxyEnabled), initial.aiUpstreamBaseUrl, initial.aiUpstreamModel,
        this.encrypt(initial.aiUpstreamApiKey), initial.aiDefaultDailyQuota,
        initial.aiBillingCurrency, toMicros(initial.aiDefaultCreditBalance),
        initial.aiDefaultDailyTokenQuota, initial.aiOutputTokenWeight,
        initial.aiInputPricePerMillionCny, initial.aiCacheHitPricePerMillion,
        initial.aiOutputPricePerMillionCny, initial.aiMaxStepsPerRun, now, now)
  }

  private encrypt(value: string): string {
    if (!value) return ''
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
  }

  upstreamKey(): string {
    const encoded = this.db.prepare('SELECT ai_key_encrypted FROM runtime_config').get()?.ai_key_encrypted
    if (!encoded) return ''
    try {
      const bytes = Buffer.from(String(encoded), 'base64')
      const decipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      throw new ApiError(503, 'AI 服务密钥不可用，请联系管理员重新配置')
    }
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
      ai_output_price_per_million_cny AS aiOutputPricePerMillionCny, ai_max_steps_per_run AS aiMaxStepsPerRun
      FROM runtime_config`).get()!
    return {
      registrationMode: row.registrationMode as AdminRuntimeConfig['registrationMode'],
      defaultStorageQuotaBytes: Number(row.defaultStorageQuotaBytes),
      maxAssetSizeBytes: Number(row.maxAssetSizeBytes),
      aiProxyEnabled: Boolean(row.aiProxyEnabled),
      aiUpstreamBaseUrl: String(row.aiUpstreamBaseUrl),
      aiUpstreamModel: String(row.aiUpstreamModel),
      aiUpstreamApiKeyConfigured: Boolean(row.aiUpstreamApiKeyConfigured),
      aiDefaultDailyQuota: Number(row.aiDefaultDailyQuota),
      aiBillingCurrency: (row.aiBillingCurrency === 'USD' ? 'USD' : 'CNY'),
      aiDefaultCreditBalance: fromMicros(Number(row.aiDefaultCreditBalanceMicros)),
      aiDefaultDailyTokenQuota: Number(row.aiDefaultDailyTokenQuota),
      aiOutputTokenWeight: Number(row.aiOutputTokenWeight),
      aiInputPricePerMillionCny: Number(row.aiInputPricePerMillionCny),
      aiCacheHitPricePerMillion: Number(row.aiCacheHitPricePerMillion),
      aiOutputPricePerMillionCny: Number(row.aiOutputPricePerMillionCny),
      aiMaxStepsPerRun: Number(row.aiMaxStepsPerRun)
    }
  }

  update(patch: AdminUpdateRuntimeConfigInput, now: number): RuntimeSettings {
    const previous = this.read()
    const value = { ...previous, ...patch }
    if (!validUpstream(value.aiUpstreamBaseUrl) || /[\0\r\n]/.test(value.aiUpstreamModel)) {
      throw new ApiError(400, '请检查 AI 模型与上游地址，公网接口必须使用 HTTPS')
    }
    const key = patch.aiUpstreamApiKey?.trim()
    if (key !== undefined && !/^[\x21-\x7e]*$/.test(key)) throw new ApiError(400, '上游密钥格式无效')
    // Never forward a saved secret to a replacement provider.
    const changed = previous.aiUpstreamBaseUrl.replace(/\/+$/, '') !== value.aiUpstreamBaseUrl.replace(/\/+$/, '')
    const encrypted = key !== undefined ? this.encrypt(key) : changed ? '' : null
    this.db.prepare(`UPDATE runtime_config SET registration_mode = ?, default_storage_quota_bytes = ?,
      max_asset_size_bytes = ?, ai_proxy_enabled = ?, ai_upstream_base_url = ?, ai_upstream_model = ?,
      ai_key_encrypted = COALESCE(?, ai_key_encrypted), ai_default_daily_quota = ?,
      ai_billing_currency = ?, ai_default_credit_balance_micros = ?,
      ai_default_daily_token_quota = ?, ai_output_token_weight = ?, ai_input_price_per_million_cny = ?,
      ai_cache_hit_price_per_million = ?, ai_output_price_per_million_cny = ?, ai_max_steps_per_run = ?, updated_at = ?,
      revision = revision + 1 WHERE singleton = 1`)
      .run(value.registrationMode, value.defaultStorageQuotaBytes, value.maxAssetSizeBytes,
        Number(value.aiProxyEnabled), value.aiUpstreamBaseUrl, value.aiUpstreamModel,
        encrypted, value.aiDefaultDailyQuota, value.aiBillingCurrency, toMicros(value.aiDefaultCreditBalance),
        value.aiDefaultDailyTokenQuota, value.aiOutputTokenWeight,
        value.aiInputPricePerMillionCny, value.aiCacheHitPricePerMillion,
        value.aiOutputPricePerMillionCny, value.aiMaxStepsPerRun, now)
    return this.read()
  }
}

export const dayMs = 86_400_000

export function dayKey(now: number): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
}
