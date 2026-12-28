import type { AdminRuntimeConfig, AdminUpdateRuntimeConfigInput } from '../../../../src/shared/contracts/sync'
import { AdminError } from '../api/adminClient'
import { MB } from './format'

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
    daily: String(config.aiDefaultDailyQuota), key: ''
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

export function proxyPatch(config: AdminRuntimeConfig, draft: ReturnType<typeof proxyFields>) {
  const patch: AdminUpdateRuntimeConfigInput = {}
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
