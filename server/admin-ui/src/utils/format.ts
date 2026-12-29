export const MB = 1024 ** 2

const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'] as const
const date = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
})
const thousands = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const millions = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const yuan = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const subYuan = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })

export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—'
  // Promote values that would round up to 1,000 of the smaller unit.
  if (n >= 999_995_000) return `${millions.format(n / 1_000_000_000)}B`
  if (n >= 999_950) return `${millions.format(n / 1_000_000)}M`
  if (n >= 1_000) return `${thousands.format(n / 1_000)}K`
  return String(Math.round(n))
}

export function currencySymbol(currency: 'CNY' | 'USD' = 'CNY'): '¥' | '$' {
  return currency === 'USD' ? '$' : '¥'
}

export function formatMoney(n: number, currency: 'CNY' | 'USD' = 'CNY'): string {
  const symbol = currencySymbol(currency)
  if (!Number.isFinite(n) || n < 0) return '—'
  if (n > 0 && n < 0.0001) return `<${symbol}0.0001`
  return `${symbol}${(n < 1 ? subYuan : yuan).format(n)}`
}

export function formatCny(n: number): string {
  return formatMoney(n, 'CNY')
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—'
  let size = bytes
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit++
  }
  return `${Number(size.toFixed(unit === 0 ? 0 : 2))} ${units[unit]}`
}

// All ratios use [0, 1]. An empty quota is different from a missing disk reading.
export function computeDedupRatio(logical: number, physical: number): number {
  if (!Number.isFinite(logical) || !Number.isFinite(physical) || logical <= 0 || physical < 0) return 0
  return Math.max(0, (logical - physical) / logical)
}

export function quotaRatio(used: number, quota: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(quota) || used <= 0 || quota < 0) return 0
  return quota === 0 ? 1 : Math.min(used / quota, 1)
}

export function quotaLevel(used: number, quota: number): 'normal' | 'warning' | 'danger' {
  const ratio = quotaRatio(used, quota)
  return ratio >= 0.95 ? 'danger' : ratio >= 0.8 ? 'warning' : 'normal'
}

export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio)) return '—'
  if (ratio > 0 && ratio < 0.001) return '<0.1%'
  if (ratio < 1 && ratio > 0.999) return '>99.9%'
  return `${Number((ratio * 100).toFixed(1))}%`
}

export function formatDate(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(new Date(timestamp).getTime())) return '—'
  return date.format(timestamp)
}

export function formatRelativeTime(timestamp: number | null, now = Date.now()): string {
  if (timestamp === null) return '从未活跃'
  const seconds = Math.floor((now - timestamp) / 1000)
  if (!Number.isFinite(seconds)) return '—'
  if (seconds < 60) return '刚刚'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`
  if (seconds < 30 * 86400) return `${Math.floor(seconds / 86400)} 天前`
  return formatDate(timestamp).split(' ')[0] ?? '—'
}

export function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor(seconds / 3600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`
  if (minutes > 0) return `${minutes} 分钟`
  return `${Math.floor(seconds)} 秒`
}
