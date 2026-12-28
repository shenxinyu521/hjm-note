import { formatBytes } from './format'

const fields = new Map(Object.entries({
  status: '状态', role: '角色', displayName: '昵称', storageQuotaBytes: '存储配额', aiDailyQuota: 'AI 日限额',
  registrationMode: '注册模式', defaultStorageQuotaBytes: '默认配额', maxAssetSizeBytes: '附件上限',
  aiProxyEnabled: 'AI 代理', aiUpstreamBaseUrl: '上游地址', aiUpstreamModel: '模型', aiDefaultDailyQuota: '默认每日次数',
  count: '数量', maxUses: '可用次数', expiresInDays: '有效天数', removedBlobs: '移除附件数', reclaimedBytes: '回收空间',
  filename: '文件名', sizeBytes: '文件大小', deviceId: '设备', userId: '用户', email: '邮箱'
}))
const values = new Map(Object.entries({
  active: '正常', banned: '已封禁', admin: '管理员', user: '用户',
  open: '公开开放注册', invite_only: '仅限邀请码', closed: '暂停新注册'
}))

function describeField(key: string, value: unknown): string {
  if (key === 'aiUpstreamApiKeyConfigured' && typeof value === 'boolean') return value ? '密钥已配置' : '密钥未配置'
  if (/pass(word)?|token|secret|api[_-]?key/i.test(key)) return '敏感字段已隐藏'
  const label = fields.get(key) ?? key
  if (typeof value === 'boolean') return label + (value ? '已开启' : '已关闭')
  if (typeof value === 'number') return `${label} ${key.endsWith('Bytes') ? formatBytes(value) : value}`
  if (typeof value === 'string') {
    const localized = ['role', 'status', 'registrationMode'].includes(key) ? values.get(value) : undefined
    return `${label} ${localized ?? value}`
  }
  if (key === 'expiresInDays' && value === null) return '永久有效'
  return label
}

export function formatAuditDetail(detail: string): string {
  // Older entries may contain an encoded patch instead of a human-readable summary.
  if (!detail.trimStart().startsWith('{')) return detail
  try {
    const record: unknown = JSON.parse(detail)
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      return Object.entries(record).map(([key, value]) => describeField(key, value)).join(' · ')
    }
  } catch {
    return '无法读取操作详情'
  }
  return detail
}
