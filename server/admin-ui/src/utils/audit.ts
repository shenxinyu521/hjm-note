import type { AdminAuditEntry } from '../../../../src/shared/contracts/sync'
import { formatBytes } from './format'

const tokenFields = new Map(Object.entries({
  aiDailyTokenQuota: '每日 Token 额度', aiBonusTokens: '加油包余额', aiBonusTokensDelta: '加油包调整',
  aiDefaultDailyTokenQuota: '新用户默认每日 Token 额度', aiOutputTokenWeight: '输出 Token 折算倍率'
}))
const fields = new Map(Object.entries({
  status: '状态', role: '角色', displayName: '昵称', storageQuotaBytes: '存储配额', aiDailyQuota: 'AI 日限额',
  registrationMode: '注册模式', defaultStorageQuotaBytes: '默认配额', maxAssetSizeBytes: '附件上限',
  aiProxyEnabled: 'AI 代理', aiUpstreamBaseUrl: '上游地址', aiUpstreamModel: '模型', aiDefaultDailyQuota: '默认每日次数',
  aiUnlimited: 'AI 无上限', aiMaxStepsPerRun: '单次 Agent 任务最大步数',
  aiBillingCurrency: '计费币种', aiDefaultCreditBalance: '新用户默认 AI 余额',
  aiCreditBalance: 'AI 余额', aiCreditBalanceDelta: 'AI 余额调整',
  aiInputPricePerMillionCny: '输入单价', aiCacheHitPricePerMillion: '缓存命中单价',
  aiOutputPricePerMillionCny: '输出单价', aiUpstreamApiKey: '上游密钥',
  aiProviders: '上游渠道配置', aiModels: '上架模型目录',
  count: '数量', maxUses: '可用次数', expiresInDays: '有效天数', removedBlobs: '移除附件数', reclaimedBytes: '回收空间',
  filename: '文件名', sizeBytes: '文件大小', deviceId: '设备', userId: '用户', email: '邮箱'
}))
const values = new Map(Object.entries({
  active: '正常', banned: '已封禁', admin: '管理员', user: '用户',
  open: '公开开放注册', invite_only: '仅限邀请码', closed: '暂停新注册',
  CNY: '人民币 (¥)', USD: '美元 ($)'
}))

function describeField(key: string, value: unknown, currency?: string): string {
  if (key === 'aiUpstreamApiKeyConfigured' && typeof value === 'boolean') return value ? '密钥已配置' : '密钥未配置'
  // Only known numeric metering fields may bypass credential redaction.
  const metric = tokenFields.get(key)
  if (metric && typeof value === 'number' && Number.isFinite(value)) {
    if (key === 'aiOutputTokenWeight') return `${metric} ${value} 倍`
    const sign = key === 'aiBonusTokensDelta' && value > 0 ? '+' : ''
    return `${metric} ${sign}${value.toLocaleString('zh-CN')}`
  }
  if (/pass(word)?|token|secret|api[_-]?key/i.test(key)) return '敏感字段已隐藏'
  const label = fields.get(key) ?? key
  const sym = currency === 'USD' ? '$' : '¥'
  if (typeof value === 'boolean') return label + (value ? '已开启' : '已关闭')
  if (typeof value === 'number' && (key === 'aiInputPricePerMillionCny' || key === 'aiOutputPricePerMillionCny' || key === 'aiCacheHitPricePerMillion')) {
    return `${label} ${sym}${value}/1M`
  }
  if (typeof value === 'number' && (key === 'aiCreditBalance' || key === 'aiDefaultCreditBalance')) {
    return `${label} ${sym}${value}`
  }
  if (typeof value === 'number' && key === 'aiCreditBalanceDelta') {
    return `${label} ${value >= 0 ? '+' : '-'}${sym}${Math.abs(value)}`
  }
  if (typeof value === 'number') return `${label} ${key.endsWith('Bytes') ? formatBytes(value) : value}`
  if (typeof value === 'string') {
    const localized = ['role', 'status', 'registrationMode', 'aiBillingCurrency'].includes(key) ? values.get(value) : undefined
    return `${label} ${localized ?? value}`
  }
  if (key === 'expiresInDays' && value === null) return '永久有效'
  return label
}

function summarize(detail: string): { text: string; keys: string[]; delta?: number } {
  // Config updates may list only changed field names. Never require the values of secrets.
  if (!detail.trimStart().startsWith('{')) {
    const keys = detail.split(/,\s*/)
    const labels = keys.map(key => tokenFields.get(key) ?? fields.get(key))
    return labels.every(Boolean) ? { text: labels.join(' · '), keys } : { text: detail, keys: [] }
  }
  try {
    const record: unknown = JSON.parse(detail)
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      const entries: [string, unknown][] = Object.entries(record)
      const currency = 'aiBillingCurrency' in record && typeof record.aiBillingCurrency === 'string'
        ? record.aiBillingCurrency : undefined
      const delta = 'aiCreditBalanceDelta' in record ? record.aiCreditBalanceDelta
        : 'aiBonusTokensDelta' in record ? record.aiBonusTokensDelta : undefined
      return {
        text: entries.map(([key, value]) => describeField(key, value, currency)).join(' · '),
        keys: entries.filter(([key, value]) => key === 'aiUnlimited' ? typeof value === 'boolean'
          : key === 'aiBillingCurrency' ? typeof value === 'string' : Number.isFinite(value))
          .map(([key]) => key),
        delta: typeof delta === 'number' && Number.isFinite(delta) ? delta : undefined
      }
    }
  } catch {
    return { text: '无法读取操作详情', keys: [] }
  }
  return { text: detail, keys: [] }
}

export function formatAuditDetail(detail: string): string {
  return summarize(detail).text
}

// Preserve the server action. Classify legacy generic patches by their field names,
// never by matching user-controlled values such as a display name or model.
export function formatAuditEntry(entry: AdminAuditEntry) {
  const { text, keys, delta } = summarize(entry.detail)
  let billingAction: string | undefined
  if (entry.action === 'user.update') {
    const quota = keys.includes('aiDailyTokenQuota') || keys.includes('aiUnlimited')
    const credit = keys.includes('aiCreditBalance') || keys.includes('aiCreditBalanceDelta')
    const bonus = keys.includes('aiBonusTokens') || keys.includes('aiBonusTokensDelta')
    if (credit) {
      billingAction = delta ? (delta > 0 ? 'user.ai_balance_topup' : 'user.ai_balance_deduct') : 'user.ai_balance'
    } else if (quota && bonus) billingAction = 'user.ai_quota_and_bonus'
    else if (quota) billingAction = 'user.ai_token_quota'
    else if (bonus) {
      billingAction = delta ? (delta > 0 ? 'user.ai_bonus_grant' : 'user.ai_bonus_deduct') : 'user.ai_bonus_tokens'
    }
  }
  if (entry.action === 'config.update') {
    if (keys.includes('aiInputPricePerMillionCny') || keys.includes('aiOutputPricePerMillionCny') ||
      keys.includes('aiCacheHitPricePerMillion')) {
      billingAction = 'config.ai_pricing'
    } else if (keys.some(key => ['aiBillingCurrency', 'aiDefaultCreditBalance', 'aiDefaultDailyTokenQuota',
      'aiOutputTokenWeight', 'aiMaxStepsPerRun'].includes(key))) {
      billingAction = 'config.ai_billing'
    }
  }
  return { ...entry, detail: text, ...(billingAction && { billingAction }) }
}
