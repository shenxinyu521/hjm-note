import { readFileSync } from 'node:fs'
import { createElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { build } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AdminAuditEntry, AdminOverviewStats, AdminRuntimeConfig, AdminUpdateRuntimeConfigInput,
  AdminUpdateUserInput, AdminUserRow, AuthSessionResponse
} from '../../src/shared/contracts/sync'

// Keep the separately compiled DOM project out of the composite Node project.
const { formatTokens, formatCny } = await vi.importActual<{
  formatTokens(value: number): string
  formatCny(value: number): string
}>('../../server/admin-ui/src/utils/format')

type QuotaDraft = { dailyTokens: string; unlimited: boolean; storage: string; delta: string }
const { quotaFields, quotaChanges } = await vi.importActual<{
  quotaFields(row: AdminUserRow): QuotaDraft
  quotaChanges(row: AdminUserRow, draft: QuotaDraft): {
    patch: AdminUpdateUserInput; error: string; bonusAfter: number | null; clamped: boolean
  }
}>('../../server/admin-ui/src/utils/quota')

type ProxyDraft = {
  enabled: boolean; url: string; model: string; daily: string; key: string
  aiDefaultDailyTokenQuota: string; aiOutputTokenWeight: string; aiInputPricePerMillionCny: string
  aiOutputPricePerMillionCny: string; aiMaxStepsPerRun: string
}
const { proxyFields, proxyPatch, billingExample } = await vi.importActual<{
  proxyFields(config: AdminRuntimeConfig): ProxyDraft
  proxyPatch(config: AdminRuntimeConfig, draft: ProxyDraft): AdminUpdateRuntimeConfigInput
  billingExample(draft: ProxyDraft): { billed: number; cost: number } | null
}>('../../server/admin-ui/src/utils/runtime')

const MB = 1024 ** 2
const legacy: AdminUserRow = {
  id: 'user', email: 'ling@example.org', displayName: '小凌', role: 'user', status: 'active',
  storageUsedBytes: 24 * MB, storageQuotaBytes: 500 * MB, aiDailyUsed: 7, aiDailyQuota: 15,
  deviceCount: 2, entityCount: 40, lastActiveAt: null, createdAt: 1
}
const row: AdminUserRow = {
  ...legacy, aiDailyTokensUsed: 18_500, aiDailyTokenQuota: 100_000, aiBonusTokens: 500_000,
  aiInputTokensToday: 12_500, aiOutputTokensToday: 2_000, aiUnlimited: false, aiEstimatedCostCny7d: 12.345
}
const config: AdminRuntimeConfig = {
  registrationMode: 'open', defaultStorageQuotaBytes: 500 * MB, maxAssetSizeBytes: 25 * MB,
  aiProxyEnabled: true, aiUpstreamBaseUrl: 'https://example.org/v1', aiUpstreamModel: 'example',
  aiUpstreamApiKeyConfigured: true, aiDefaultDailyQuota: 15
}
const stats: AdminOverviewStats = {
  totalUsers: 3, activeUsers7d: 2, bannedUsers: 1, totalDevices: 3, totalSyncedEntities: 45, totalAssetsCount: 3,
  totalStorageUsedBytes: 123, deduplicatedBlobBytes: 45, diskFreeBytes: null, diskTotalBytes: null,
  aiRequestsToday: 22, aiRequests7d: 1234, uptimeSeconds: 123, dbSizeBytes: 456
}
const overview: AdminOverviewStats = {
  ...stats, aiInputTokensToday: 31_200, aiOutputTokensToday: 11_600, aiBilledTokensToday: 42_800,
  aiEstimatedCostCnyToday: 0.16, aiInputTokens7d: 1_000_000, aiOutputTokens7d: 250_000,
  aiBilledTokens7d: 1_750_000, aiEstimatedCostCny7d: 23.456,
  aiTopConsumers7d: [
    { userId: row.id, email: row.email, displayName: row.displayName, inputTokens: 820_000,
      outputTokens: 210_000, billedTokens: 1_450_000, estimatedCostCny: 12.345, requestCount: 919 },
    { userId: 'other', email: 'other@example.org', displayName: '<script>', inputTokens: 4500,
      outputTokens: 850, billedTokens: 7050, estimatedCostCny: 0.0042, requestCount: 12 }
  ]
}

describe('Token and CNY formatting', () => {
  it('rounds decimal ties, suppresses redundant zeroes and promotes at unit boundaries', () => {
    expect([0, 850, 1000, 12_450, 100_000, 999_950, 1_250_000, 1_000_000_000].map(formatTokens))
      .toEqual(['0', '850', '1K', '12.5K', '100K', '1M', '1.25M', '1B'])
    expect([0, 0.000001, 0.0042, 0.16, 12.345, 1_000].map(formatCny))
      .toEqual(['¥0.00', '<¥0.0001', '¥0.0042', '¥0.16', '¥12.35', '¥1,000.00'])
    for (const invalid of [-1, NaN, Infinity]) {
      expect(formatTokens(invalid)).toBe('—')
      expect(formatCny(invalid)).toBe('—')
    }
  })
})

describe('Quota edits', () => {
  const draft = quotaFields(row)
  it('previews a signed change and patches only edits, never a stale absolute balance', () => {
    expect(quotaChanges(row, draft).patch).toEqual({})
    expect(quotaChanges(row, { ...draft, unlimited: true, dailyTokens: '500000', delta: '+100000' }))
      .toEqual({ patch: { aiUnlimited: true, aiDailyTokenQuota: 500_000, aiBonusTokensDelta: 100_000 },
        error: '', bonusAfter: 600_000, clamped: false })
    expect(quotaChanges(row, { ...draft, delta: '-1000000' }))
      .toEqual({ patch: { aiBonusTokensDelta: -1_000_000 }, bonusAfter: 0, clamped: true, error: '' })
    expect(quotaChanges({ ...row, aiUnlimited: true }, { ...draft, dailyTokens: '0', storage: '2048' }).patch)
      .toEqual({ aiUnlimited: false, aiDailyTokenQuota: 0, storageQuotaBytes: 2048 * MB })
    expect(quotaChanges(legacy, { ...quotaFields(legacy), storage: '250' }).patch).toEqual({ storageQuotaBytes: 250 * MB })
  })

  it('prevents invalid or partial writes while accepting contract boundaries', () => {
    for (const delta of ['+', '-', '12.5', '0x20', '-1000000001', '1000000001']) {
      expect(quotaChanges(row, { ...draft, unlimited: true, delta }))
        .toMatchObject({ patch: {}, error: expect.stringContaining('加油包'), bonusAfter: null })
    }
    for (const dailyTokens of ['', '-1', '0.5', '500000001']) {
      expect(quotaChanges(row, { ...draft, dailyTokens }).error).toContain('每日 Token')
    }
    expect(quotaChanges(row, { ...draft, storage: '512001' }).error).toContain('存储')
    expect(quotaChanges(row, { ...draft, dailyTokens: '500000000', delta: '-1000000000' }).error).toBe('')
  })
})

describe('Runtime billing settings', () => {
  it('uses contract defaults for old servers without overwriting omissions or zero prices', () => {
    const draft = proxyFields(config)
    expect(draft).toMatchObject({ aiDefaultDailyTokenQuota: '100000', aiOutputTokenWeight: '1',
      aiInputPricePerMillionCny: '2', aiOutputPricePerMillionCny: '8', aiMaxStepsPerRun: '12', key: '' })
    expect(proxyPatch(config, draft)).toEqual({})
    expect(proxyPatch(config, { ...draft, key: ' rotated ' })).toEqual({ aiUpstreamApiKey: 'rotated' })
    const zero = { ...config, aiDefaultDailyTokenQuota: 0, aiInputPricePerMillionCny: 0, aiOutputPricePerMillionCny: 0 }
    expect(proxyFields(zero)).toMatchObject({ aiDefaultDailyTokenQuota: '0', aiInputPricePerMillionCny: '0', aiOutputPricePerMillionCny: '0' })
    expect(proxyPatch(zero, proxyFields(zero))).toEqual({})
  })

  it('applies output weight to the quota and raw token prices to the provider estimate', () => {
    const draft = proxyFields(config)
    expect(billingExample(draft)).toMatchObject({ billed: 12_000, cost: 0.036 })
    expect(billingExample({ ...draft, aiOutputTokenWeight: '3' })).toMatchObject({ billed: 16_000, cost: 0.036 })
    expect(billingExample({ ...draft, aiInputPricePerMillionCny: '0.5' })).toMatchObject({ billed: 12_000, cost: 0.021 })
    expect(proxyPatch(config, { ...draft, aiDefaultDailyTokenQuota: '0', aiOutputTokenWeight: '0.1',
      aiInputPricePerMillionCny: '0', aiOutputPricePerMillionCny: '10000', aiMaxStepsPerRun: '1' }))
      .toEqual({ aiDefaultDailyTokenQuota: 0, aiOutputTokenWeight: 0.1,
        aiInputPricePerMillionCny: 0, aiOutputPricePerMillionCny: 10_000, aiMaxStepsPerRun: 1 })
  })

  it.each([
    ['aiDefaultDailyTokenQuota', ['', '1.5', '-1', '500000001'], '默认每日'],
    ['aiOutputTokenWeight', ['0.09', '20.01', 'NaN'], '折算倍率'],
    ['aiInputPricePerMillionCny', ['', '-0.1', 'Infinity'], '输入单价'],
    ['aiOutputPricePerMillionCny', [' ', '-0.01', '10000.1'], '输出单价'],
    ['aiMaxStepsPerRun', ['0', '31', '1.5'], '最大步数']
  ] as const)('rejects invalid %s before saving', (field, values, message) => {
    for (const value of values) {
      const draft = { ...proxyFields(config), [field]: value }
      expect(() => proxyPatch(config, draft)).toThrow(message)
      expect(billingExample(draft)).toBeNull()
    }
  })
})

interface Client {
  login(input: { email: string; password: string }): Promise<Pick<AuthSessionResponse, 'user' | 'device'>>
  getOverview(): Promise<AdminOverviewStats>
  getUsers(): Promise<{ items: AdminUserRow[]; total: number }>
  getConfig(): Promise<AdminRuntimeConfig>
  getAudit(): Promise<AdminAuditEntry[]>
  updateUser(id: string, input: AdminUpdateUserInput): Promise<AdminUserRow | undefined>
  updateConfig(input: AdminUpdateRuntimeConfigInput): Promise<AdminRuntimeConfig>
}
const { AdminClient } = await vi.importActual<{
  AdminClient: new (options: { fetchImpl: typeof fetch }) => Client
}>('../../server/admin-ui/src/api/adminClient')

const session: AuthSessionResponse = {
  user: { ...row, id: 'admin', role: 'admin' },
  device: { id: 'web', name: 'Browser', platform: 'web', lastSeenAt: 1, createdAt: 1 },
  accessToken: 'first', refreshToken: 'first-refresh-token', expiresAt: 100
}
async function login(...responses: unknown[]) {
  const calls: Array<{ path: string; method: string; body: unknown }> = []
  const queue = [session, ...responses]
  const client = new AdminClient({ fetchImpl: async (input, init) => {
    calls.push({ path: String(input), method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
    return Response.json(queue.shift())
  } })
  const identity = await client.login({ email: 'admin@example.org', password: 'password' })
  return { client, identity, calls }
}

describe('Admin API contracts', () => {
  it('treats null readings like missing values and rejects malformed numeric readings', async () => {
    const { client } = await login(
      { ...stats, aiBilledTokensToday: null, aiEstimatedCostCny7d: null, aiTopConsumers7d: null },
      { items: [{ ...legacy, aiUnlimited: null, aiBonusTokens: null, aiDailyTokensUsed: null }], total: 1 },
      { ...config, aiOutputTokenWeight: null, aiInputPricePerMillionCny: 0, aiMaxStepsPerRun: null },
      { ...stats, aiOutputTokens7d: 'not-a-number' }
    )
    expect(await client.getOverview()).toEqual(stats)
    expect(await client.getUsers()).toEqual({ items: [legacy], total: 1 })
    expect(proxyFields(await client.getConfig())).toMatchObject({
      aiOutputTokenWeight: '1', aiInputPricePerMillionCny: '0', aiMaxStepsPerRun: '12'
    })
    await expect(client.getOverview()).rejects.toThrow('数据格式异常')
  })

  it('retains metering results, accepts legacy payloads and removes unknown secrets', async () => {
    const current = { ...config, aiOutputTokenWeight: 2.5, aiMaxStepsPerRun: 24, aiInputPricePerMillionCny: 0 }
    const { client, identity } = await login(overview, { items: [row, legacy], total: 2 },
      { ...current, aiUpstreamApiKey: 'never-return' }, stats, { ...stats, aiTopConsumers7d: [{ userId: 'bad' }] })
    expect(identity.user).toMatchObject({ aiDailyTokenQuota: 100_000, aiDailyTokensUsed: 18_500, aiBonusTokens: 500_000 })
    expect(await client.getOverview()).toEqual(overview)
    expect(await client.getUsers()).toEqual({ items: [row, legacy], total: 2 })
    expect(await client.getConfig()).toEqual(current)
    expect(await client.getOverview()).toEqual(stats)
    await expect(client.getOverview()).rejects.toThrow('数据格式异常')
  })

  it('sends signed deltas and decimal billing fields with PATCH, accepting the settled server balance', async () => {
    const receipt = { ...row, aiDailyTokenQuota: 50_000, aiUnlimited: true, aiBonusTokens: 398_000 }
    const billing = { aiDefaultDailyTokenQuota: 200_000, aiOutputTokenWeight: 2.5, aiMaxStepsPerRun: 30,
      aiInputPricePerMillionCny: 0.125, aiOutputPricePerMillionCny: 9.375 }
    const { client, calls } = await login(receipt, { ok: true }, { ...config, ...billing, aiUpstreamApiKey: 'hidden' })
    const { patch } = quotaChanges(row, { ...quotaFields(row), dailyTokens: '50000', delta: '-100000', unlimited: true })
    expect(await client.updateUser(row.id, patch)).toEqual(receipt)
    await client.updateUser(row.id, { aiBonusTokens: 0, aiUnlimited: false })
    const settings = proxyPatch(config, { ...proxyFields(config), aiDefaultDailyTokenQuota: '200000',
      aiOutputTokenWeight: '2.5', aiMaxStepsPerRun: '30', aiInputPricePerMillionCny: '0.125', aiOutputPricePerMillionCny: '9.375' })
    expect(await client.updateConfig(settings)).toEqual({ ...config, ...billing })
    await expect(client.updateUser(row.id, { aiBonusTokensDelta: 1.5 })).rejects.toThrow()
    await expect(client.updateConfig({ aiMaxStepsPerRun: 31 })).rejects.toThrow()
    expect(calls.slice(1)).toEqual([
      { path: '/api/v1/admin/users/user', method: 'PATCH',
        body: { aiDailyTokenQuota: 50_000, aiBonusTokensDelta: -100_000, aiUnlimited: true } },
      { path: '/api/v1/admin/users/user', method: 'PATCH', body: { aiBonusTokens: 0, aiUnlimited: false } },
      { path: '/api/v1/admin/config', method: 'PATCH', body: billing }
    ])
  })
})

// Render the real forms without mounting Radix portals or making network requests in Node.
const resource = vi.hoisted(() => vi.fn())
vi.mock('../../server/admin-ui/src/components/useRequest', async importOriginal => ({
  ...await importOriginal<object>(), useResource: resource
}))
vi.mock('../../server/admin-ui/src/components/Overlay', () => ({
  Overlay: ({ children }: { children: ReactNode }) => children
}))
afterEach(() => { resource.mockReset() })

const { TokenOverview } = await vi.importActual<{
  TokenOverview: ComponentType<{ stats: AdminOverviewStats; navigate: () => void }>
}>('../../server/admin-ui/src/pages/OverviewPage')
const { TokenQuota } = await vi.importActual<{
  TokenQuota: ComponentType<{ row: AdminUserRow }>
}>('../../server/admin-ui/src/pages/UsersPage')
const { UserActions } = await vi.importActual<{
  UserActions: ComponentType<{ action: 'quota'; row: AdminUserRow; client: Client; close: () => void; updated: () => void }>
}>('../../server/admin-ui/src/components/UserActions')
const { ControlsPage } = await vi.importActual<{
  ControlsPage: ComponentType<{ client: Client; onDirty: () => void }>
}>('../../server/admin-ui/src/pages/ControlsPage')
const { OpsAuditPage } = await vi.importActual<{
  OpsAuditPage: ComponentType<{ client: Client }>
}>('../../server/admin-ui/src/pages/OpsAuditPage')

describe('Token console rendering', () => {
  it('shows billed totals separately from raw usage, ranks and escaped identities', () => {
    const render = (data: AdminOverviewStats) => renderToStaticMarkup(createElement(TokenOverview, { stats: data, navigate: vi.fn() }))
    const html = render(overview)
    for (const value of ['今日 AI Token', '近 7 日 AI Token', '42.8K', '31.2K', '11.6K', '¥0.16', '1.75M',
      '¥23.46', '调用 1,234 次', '高消耗用户', '小凌', row.email, '820K', '210K', '1.45M', '919', '¥12.35', '¥0.0042']) {
      expect(html).toContain(value)
    }
    expect(html.indexOf(row.email)).toBeLessThan(html.indexOf('other@example.org'))
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
    for (const data of [stats, { ...stats, aiTopConsumers7d: [] }]) {
      expect(render(data)).toContain('暂无 AI Token 消耗记录')
      expect(render(data)).toContain('¥0.00')
      expect(render(data)).not.toMatch(/NaN|undefined|<table/)
    }
  })

  it('distinguishes unlimited usage, exhausted daily quotas and bonus tokens', () => {
    const render = (user: AdminUserRow) => renderToStaticMarkup(createElement(TokenQuota, { row: user }))
    const limited = render(row)
    expect(limited).toContain('role="meter"')
    expect(limited).toContain('aria-valuenow="18.5"')
    expect(limited).toContain('加油包 +500K')
    expect(limited).toContain('近 7 日预估 ¥12.35')
    expect(render({ ...row, aiDailyTokensUsed: 105_000 })).toContain('aria-valuenow="100"')
    const unlimited = render({ ...row, aiUnlimited: true })
    expect(unlimited).toContain('无上限')
    expect(unlimited).toContain('今日已用 18.5K')
    expect(unlimited).not.toContain('role="meter"')
    expect(render(legacy)).toContain('aria-valuenow="0"')
    expect(render(legacy)).not.toMatch(/NaN|undefined|加油包|无上限/)
  })

  it('renders both sets of presets, keyboard switches, storage and the write-only key', async () => {
    const { client } = await login()
    const form = renderToStaticMarkup(createElement(UserActions, { action: 'quota', row: { ...row, aiUnlimited: true },
      client, close: vi.fn(), updated: vi.fn() }))
    for (const label of ['每日 Token 额度', '>50K<', '>100K<', '>500K<', '>1M<', 'aria-checked="true"',
      '+100K', '+500K', '+1M', '当前余额 500,000', '调整后', '存储配额', '自定义']) expect(form).toContain(label)
    resource.mockReturnValueOnce({ data: { ...config, aiUpstreamApiKey: 'not-a-default' } }).mockReturnValueOnce({ data: [] })
    const settings = renderToStaticMarkup(createElement(ControlsPage, { client, onDirty: vi.fn() }))
    for (const label of ['新用户默认每日 Token 额度', '>50K<', '>100K<', '>200K<', '>500K<', '输出 Token 折算倍率',
      '输入单价（¥/1M）', '输出单价（¥/1M）', '单次 Agent 任务最大步数', 'value="12"', '¥0.036', 'type="password"']) {
      expect(settings).toContain(label)
    }
    expect(settings).not.toMatch(/not-a-default|每日免费次数|NaN|undefined/)
  })

  it('translates billing and quota audit entries while redacting credentials', async () => {
    const entries = [
      ['user.update', JSON.stringify({ aiBonusTokensDelta: 100_000, refreshToken: 'private-refresh', apiKey: 'private-key' })],
      ['user.update', JSON.stringify({ aiBonusTokensDelta: -50, password: 'private-password', aiDailyTokenQuota: 'private-invalid' })],
      ['user.ai_token_quota', JSON.stringify({ aiDailyTokenQuota: 123_456, aiUnlimited: true })],
      ['user.update', JSON.stringify({ displayName: '加油包调整 +20' })],
      ['user.update', JSON.stringify({ aiDailyTokenQuota: 500_000, aiBonusTokensDelta: 2000 })],
      ['config.update', 'aiInputPricePerMillionCny, aiOutputPricePerMillionCny, aiUpstreamApiKey'],
      ['config.ai_billing', JSON.stringify({ aiOutputTokenWeight: 2.5, aiMaxStepsPerRun: 15, aiInputPricePerMillionCny: 1.125 })]
    ].map(([action, detail], index) => ({
      action, detail, id: String(index), actorEmail: 'admin@example.org', targetType: 'user', targetId: 'id', createdAt: 1
    }))
    const { client } = await login(entries)
    const data = await client.getAudit()
    expect(data[0]?.action).toBe('user.update')
    resource.mockReturnValueOnce({ data })
    const html = renderToStaticMarkup(createElement(OpsAuditPage, { client }))
    for (const label of ['发放加油包', '+100,000', '扣减加油包', '调整 Token 额度', '123,456', 'Token 无上限已开启',
      '修改上游单价', '输入单价 · 输出单价 · 上游密钥', '输出 Token 折算倍率 2.5 倍', '¥1.125/1M', '最大步数 15']) {
      expect(html).toContain(label)
    }
    expect(html).toContain('>更新用户<')
    expect(html).toContain('调整 Token 额度与加油包')
    expect(html).not.toMatch(/private-|refreshToken|apiKey|password/)
  })
})

it('keeps the source and Vite production entry points compatible with self-only scripts', async () => {
  const result = await build({ configFile: 'server/admin-ui/vite.config.ts', logLevel: 'silent', build: { write: false } })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const entry = outputs.find(item => item.type === 'asset' && item.fileName === 'index.html')
  if (!entry || entry.type !== 'asset') throw new Error('Missing admin production entry')
  const production = String(entry.source)
  expect(production).toMatch(/src="\.\/assets\/.+\.js"/)
  for (const html of [readFileSync('server/admin-ui/index.html', 'utf8'), production]) {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
    expect(scripts.length).toBeGreaterThan(0)
    for (const [, attributes, body] of scripts) {
      expect(attributes).toMatch(/\ssrc="\.\/[^"]+"/)
      expect(body?.trim()).toBe('')
    }
  }
}, 15_000)
