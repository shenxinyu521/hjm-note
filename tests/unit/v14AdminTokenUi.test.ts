import { readFileSync } from 'node:fs'
import { createElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { build } from 'vite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AI_PROVIDERS, defaultModelCatalogForCurrency } from '../../src/shared/contracts/sync'
import type {
  AdminAiProviderConfig, AdminAuditEntry, AdminOverviewStats, AdminRuntimeConfig, AdminUpdateRuntimeConfigInput,
  AdminUpdateUserInput, AdminUserRow, AiApiMode, AiBillingCurrency, AiCloudProviderId, AuthSessionResponse
} from '../../src/shared/contracts/sync'

// Keep the separately compiled DOM project out of the composite Node project.
const { formatTokens, formatCny, formatMoney } = await vi.importActual<{
  formatTokens(value: number): string
  formatCny(value: number): string
  formatMoney(value: number, currency?: AiBillingCurrency): string
}>('../../server/admin-ui/src/utils/format')

type QuotaDraft = { storage: string; creditBalance: string; creditDelta: string; unlimited: boolean }
const { quotaFields, quotaChanges } = await vi.importActual<{
  quotaFields(row: AdminUserRow): QuotaDraft
  quotaChanges(row: AdminUserRow, draft: QuotaDraft): {
    patch: AdminUpdateUserInput; error: string; balanceAfter: number | null; clamped: boolean
  }
}>('../../server/admin-ui/src/utils/quota')

type ModelDraft = {
  id: string; inputPrice: string; cacheHitPrice: string; outputPrice: string
}
type ProxyDraft = {
  enabled: boolean; url: string; model: string; daily: string; key: string
  aiBillingCurrency: AiBillingCurrency; aiDefaultCreditBalance: string
  aiDefaultDailyTokenQuota: string; aiOutputTokenWeight: string
  aiInputPricePerMillionCny: string; aiCacheHitPricePerMillion: string
  aiOutputPricePerMillionCny: string; aiMaxStepsPerRun: string
  providers: Array<AdminAiProviderConfig & { apiMode: AiApiMode; apiKey: string }>
  models: ModelDraft[]
}
const {
  aiUpstreamPresets, applyOfficialPricing, changeModelId, createBlankModel, detectAiUpstreamPreset, proxyFields, proxyPatch, billingExample
} = await vi.importActual<{
  aiUpstreamPresets: ReadonlyArray<{ id: string; label: string; baseUrl: string; currency: AiBillingCurrency | null }>
  applyOfficialPricing(models: ModelDraft[], currency: AiBillingCurrency, provider?: AiCloudProviderId): ModelDraft[]
  changeModelId(model: ModelDraft, id: string, currency: AiBillingCurrency): ModelDraft
  createBlankModel(provider: AiCloudProviderId, id: string, currency: AiBillingCurrency): ModelDraft
  detectAiUpstreamPreset(url: string): string
  proxyFields(config: AdminRuntimeConfig): ProxyDraft
  proxyPatch(config: AdminRuntimeConfig, draft: ProxyDraft): AdminUpdateRuntimeConfigInput
  billingExample(draft: ProxyDraft, model?: ModelDraft): {
    input: number; cached: number; output: number; billed: number; cost: number; currency: AiBillingCurrency
  } | null
}>('../../server/admin-ui/src/utils/runtime')

const MB = 1024 ** 2
const legacy: AdminUserRow = {
  id: 'user', email: 'ling@example.org', displayName: '小凌', role: 'user', status: 'active',
  storageUsedBytes: 24 * MB, storageQuotaBytes: 500 * MB, aiDailyUsed: 7, aiDailyQuota: 15,
  deviceCount: 2, entityCount: 40, lastActiveAt: null, createdAt: 1
}
const row: AdminUserRow = {
  ...legacy, aiBillingCurrency: 'CNY', aiCreditBalance: 3.75, aiCreditSpentTotal: 1.25,
  aiDailyTokensUsed: 18_500, aiDailyTokenQuota: 100_000, aiBonusTokens: 0,
  aiInputTokensToday: 12_500, aiOutputTokensToday: 2_000, aiUnlimited: false, aiEstimatedCostCny7d: 12.345
}
const config: AdminRuntimeConfig = {
  registrationMode: 'open', defaultStorageQuotaBytes: 500 * MB, maxAssetSizeBytes: 25 * MB,
  aiProxyEnabled: true, aiUpstreamBaseUrl: 'https://api.deepseek.com/v1', aiUpstreamModel: 'deepseek-flash',
  aiUpstreamApiKeyConfigured: true, aiDefaultDailyQuota: 15, aiBillingCurrency: 'CNY',
  aiDefaultCreditBalance: 5, aiInputPricePerMillionCny: 2, aiCacheHitPricePerMillion: 0.2,
  aiOutputPricePerMillionCny: 8, aiMaxStepsPerRun: 12
}
const stats: AdminOverviewStats = {
  totalUsers: 3, activeUsers7d: 2, bannedUsers: 1, totalDevices: 3, totalSyncedEntities: 45, totalAssetsCount: 3,
  totalStorageUsedBytes: 123, deduplicatedBlobBytes: 45, diskFreeBytes: null, diskTotalBytes: null,
  aiRequestsToday: 22, aiRequests7d: 1234, uptimeSeconds: 123, dbSizeBytes: 456
}
const overview: AdminOverviewStats = {
  ...stats, aiBillingCurrency: 'CNY', aiInputTokensToday: 31_200, aiCachedInputTokensToday: 18_000,
  aiOutputTokensToday: 11_600, aiBilledTokensToday: 42_800,
  aiEstimatedCostCnyToday: 0.16, aiInputTokens7d: 1_000_000, aiCachedInputTokens7d: 600_000,
  aiOutputTokens7d: 250_000, aiBilledTokens7d: 1_250_000, aiEstimatedCostCny7d: 23.456,
  aiTopConsumers7d: [
    { userId: row.id, email: row.email, displayName: row.displayName, inputTokens: 820_000,
      cachedInputTokens: 480_000, outputTokens: 210_000, billedTokens: 1_030_000, estimatedCostCny: 12.345, requestCount: 919 },
    { userId: 'other', email: 'other@example.org', displayName: '<script>', inputTokens: 4500,
      cachedInputTokens: 2000, outputTokens: 850, billedTokens: 5350, estimatedCostCny: 0.0042, requestCount: 12 }
  ]
}

describe('Token and currency formatting', () => {
  it('rounds decimal ties, suppresses redundant zeroes and formats CNY and USD cleanly', () => {
    expect([0, 850, 1000, 12_450, 100_000, 999_950, 1_250_000, 1_000_000_000].map(formatTokens))
      .toEqual(['0', '850', '1K', '12.5K', '100K', '1M', '1.25M', '1B'])
    expect([0, 0.000001, 0.0042, 0.16, 12.345, 1_000].map(formatCny))
      .toEqual(['¥0.00', '<¥0.0001', '¥0.0042', '¥0.16', '¥12.35', '¥1,000.00'])
    expect([0, 0.000001, 0.0042, 5, 12.345].map(v => formatMoney(v, 'USD')))
      .toEqual(['$0.00', '<$0.0001', '$0.0042', '$5.00', '$12.35'])
    for (const invalid of [-1, NaN, Infinity]) {
      expect(formatTokens(invalid)).toBe('—')
      expect(formatCny(invalid)).toBe('—')
    }
  })
})

describe('User balance edits', () => {
  const draft = quotaFields(row)
  it('previews signed credit deltas and patches only changed fields', () => {
    expect(quotaChanges(row, draft).patch).toEqual({})
    expect(quotaChanges(row, { ...draft, unlimited: true, creditDelta: '+5.25' }))
      .toEqual({ patch: { aiUnlimited: true, aiCreditBalanceDelta: 5.25 },
        error: '', balanceAfter: 9, clamped: false })
    expect(quotaChanges(row, { ...draft, creditDelta: '-10' }))
      .toEqual({ patch: { aiCreditBalanceDelta: -10 }, balanceAfter: 0, clamped: true, error: '' })
    expect(quotaChanges({ ...row, aiUnlimited: true }, { ...draft, storage: '2048' }).patch)
      .toEqual({ aiUnlimited: false, storageQuotaBytes: 2048 * MB })
    expect(quotaChanges(legacy, { ...quotaFields(legacy), storage: '250' }).patch).toEqual({ storageQuotaBytes: 250 * MB })
  })

  it('rejects malformed credit deltas and invalid storage quotas', () => {
    for (const creditDelta of ['+', '-', '1.23456', '0x20', '-1000001', '1000001']) {
      expect(quotaChanges(row, { ...draft, unlimited: true, creditDelta }))
        .toMatchObject({ patch: {}, error: expect.stringContaining('余额调整量'), balanceAfter: null })
    }
    expect(quotaChanges(row, { ...draft, storage: '512001' }).error).toContain('存储')
    expect(quotaChanges(row, { ...draft, creditDelta: '+50.5' }).error).toBe('')
  })
})

describe('Runtime billing settings and upstream presets', () => {
  it('prices all six built-ins in both currencies and keeps Astra disabled by default', () => {
    const rates = [
      ['deepseek-flash', [2, 0.04, 8], [0.3, 0.006, 1.2]],
      ['deepseek-v4-pro', [9, 0.3, 27], [1.32, 0.044, 3.96]],
      ['gpt-6-luna', [0.72, 0.072, 3.6], [0.1, 0.01, 0.5]],
      ['gpt-6.1-terra', [7.2, 0.36, 36], [1, 0.05, 5]],
      ['gpt-6.2-sol', [14.4, 0.72, 72], [2, 0.1, 10]],
      ['gpt-6.3-astra', [57.6, 2.88, 288], [8, 0.4, 40]]
    ] as const
    for (const currency of ['CNY', 'USD'] as const) {
      const catalog = defaultModelCatalogForCurrency(currency)
      const draft = proxyFields({ ...config, aiBillingCurrency: currency })
      for (const [id, cny, usd] of rates) {
        const [input, cached, output] = currency === 'USD' ? usd : cny
        expect(catalog.find(m => m.id === id)).toMatchObject({
          inputPricePerMillion: input, cacheHitPricePerMillion: cached, outputPricePerMillion: output
        })
        const prices = { inputPrice: String(input), cacheHitPrice: String(cached), outputPrice: String(output) }
        expect(draft.models.find(m => m.id === id)).toMatchObject(prices)
        expect(createBlankModel('custom', id, currency)).toMatchObject(prices)
      }
      expect(catalog.find(m => m.id === 'gpt-6.3-astra')).toMatchObject({
        label: 'GPT-6.3 Astra', enabled: false, provider: 'openai', supportsReasoning: true,
        reasoningLevels: ['low', 'medium', 'high'], defaultReasoningEffort: 'high'
      })
    }
  })

  it('requires actual prices for unknown models, distinguishes a blank from zero and preserves manual rates', () => {
    const draft = proxyFields(config)
    for (const id of ['', 'unknown-model']) {
      for (const currency of ['CNY', 'USD'] as const) {
        expect(createBlankModel('custom', id, currency)).toMatchObject({ inputPrice: '', cacheHitPrice: '', outputPrice: '' })
      }
    }
    const model = createBlankModel('custom', 'unknown-model', 'CNY')
    draft.models.push(model)
    expect(billingExample(draft, model)).toBeNull()
    expect(() => proxyPatch(config, draft)).toThrow('输入单价')
    model.inputPrice = '1.25'
    expect(() => proxyPatch(config, draft)).toThrow('缓存命中单价')
    model.cacheHitPrice = '0'
    expect(() => proxyPatch(config, draft)).toThrow('输出单价')
    model.outputPrice = '6'
    expect(applyOfficialPricing([model], 'USD')).toEqual([model])
    expect(proxyPatch(config, draft).aiModels?.at(-1)).toMatchObject({
      id: 'unknown-model', inputPricePerMillion: 1.25, cacheHitPricePerMillion: 0, outputPricePerMillion: 6
    })
  })

  it('updates automatic prices when typing an ID and only resets prices for the selected provider', () => {
    const blank = createBlankModel('custom', '', 'USD')
    const astra = changeModelId(blank, 'gpt-6.3-astra', 'USD')
    expect(astra).toMatchObject({ inputPrice: '8', cacheHitPrice: '0.4', outputPrice: '40' })
    expect(changeModelId(astra, 'gpt-6.3-astra-custom', 'USD')).toMatchObject({
      inputPrice: '', cacheHitPrice: '', outputPrice: ''
    })
    const manual = { ...astra, inputPrice: '4' }
    expect(changeModelId(manual, 'my-model', 'USD')).toMatchObject({ inputPrice: '4', cacheHitPrice: '0.4', outputPrice: '40' })
    const flash = createBlankModel('deepseek', 'deepseek-flash', 'CNY')
    expect(applyOfficialPricing([manual, flash], 'USD', 'custom')).toEqual([astra, flash])
  })

  it('provides exactly three upstream presets (DeepSeek, OpenAI, 自定义) with zero hardcoded models', () => {
    expect(aiUpstreamPresets.map(p => p.id)).toEqual(['deepseek', 'openai', 'custom'])
    expect(aiUpstreamPresets.map(p => p.label)).toEqual(['DeepSeek', 'OpenAI', '自定义'])
    expect(detectAiUpstreamPreset('https://api.deepseek.com/v1/')).toBe('deepseek')
    expect(detectAiUpstreamPreset('https://api.openai.com/v1')).toBe('openai')
    expect(detectAiUpstreamPreset('https://custom.example/v1')).toBe('custom')
    expect(JSON.stringify(aiUpstreamPresets)).not.toMatch(/gpt-|deepseek-|claude-|qwen/i)
  })

  it('uses contract defaults for old servers and computes 3-part cache-hit cost examples', () => {
    const oldConfig: AdminRuntimeConfig = {
      registrationMode: 'open', defaultStorageQuotaBytes: 500 * MB, maxAssetSizeBytes: 25 * MB,
      aiProxyEnabled: true, aiUpstreamBaseUrl: 'https://example.org/v1', aiUpstreamModel: 'example',
      aiUpstreamApiKeyConfigured: true, aiDefaultDailyQuota: 15
    }
    const draft = proxyFields(oldConfig)
    expect(draft).toMatchObject({
      aiBillingCurrency: 'CNY', aiDefaultCreditBalance: '5',
      aiInputPricePerMillionCny: '2', aiCacheHitPricePerMillion: '0.04', aiOutputPricePerMillionCny: '8',
      aiMaxStepsPerRun: '12', key: ''
    })
    expect(proxyPatch(oldConfig, draft)).toEqual({})
    expect(proxyPatch(oldConfig, { ...draft, key: ' rotated ' })).toEqual({ aiUpstreamApiKey: 'rotated' })
    // DeepSeek Flash official CNY default: 4K*2 + 6K*0.04 + 2K*8 = 0.02424
    expect(billingExample(draft)).toMatchObject({ input: 10_000, cached: 6_000, output: 2_000, cost: 0.02424, currency: 'CNY' })
    const usdModels = applyOfficialPricing(draft.models, 'USD')
    expect(usdModels.find(m => m.id === 'deepseek-flash')).toMatchObject({
      inputPrice: '0.3', cacheHitPrice: '0.006', outputPrice: '1.2'
    })
    expect(proxyPatch(oldConfig, {
      ...draft, aiBillingCurrency: 'USD', aiDefaultCreditBalance: '10',
      aiInputPricePerMillionCny: '0', aiCacheHitPricePerMillion: '0', aiOutputPricePerMillionCny: '10000', aiMaxStepsPerRun: '1'
    })).toEqual({
      aiBillingCurrency: 'USD', aiDefaultCreditBalance: 10,
      aiInputPricePerMillionCny: 0, aiCacheHitPricePerMillion: 0, aiOutputPricePerMillionCny: 10_000, aiMaxStepsPerRun: 1
    })
  })

  it.each([
    ['aiDefaultCreditBalance', ['', '-1', '1000001'], '默认赠送余额'],
    ['aiInputPricePerMillionCny', ['', '-0.1', 'Infinity'], '输入单价'],
    ['aiCacheHitPricePerMillion', ['', '-0.1', '10000.1'], '缓存命中单价'],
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
  listAiModels(input?: { aiUpstreamBaseUrl?: string; aiUpstreamApiKey?: string }): Promise<string[]>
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
  it('round-trips the custom relay protocol without sending a blank key or retaining server secrets', async () => {
    const provider = { id: 'custom', label: '自定义中转', baseUrl: 'https://relay.example/v1', enabled: true, apiKeyConfigured: true }
    const original = { ...config, aiProviders: [provider] }
    const saved = { ...config, aiProviders: [{ ...provider, apiMode: 'chat', apiKey: 'private', keyEncrypted: 'secret' }] }
    const { client, calls } = await login(original, saved, saved)
    const loaded = await client.getConfig()
    const draft = proxyFields(loaded)
    expect(draft.providers.map(p => p.apiMode)).toEqual(['responses', 'responses', 'responses'])
    expect(proxyPatch(loaded, draft)).toEqual({})
    draft.providers.find(p => p.id === 'custom')!.apiMode = 'chat'
    const updated = await client.updateConfig(proxyPatch(loaded, draft))
    expect(calls.at(-1)).toEqual({
      path: '/api/v1/admin/config', method: 'PATCH', body: { aiProviders: [
        { id: 'custom', label: provider.label, enabled: true, baseUrl: provider.baseUrl, apiMode: 'chat' }
      ] }
    })
    expect(updated.aiProviders).toEqual([{ ...provider, apiMode: 'chat' }])
    const reloaded = await client.getConfig()
    expect(reloaded).toEqual(updated)
    const again = proxyFields(reloaded)
    expect(again.providers.find(p => p.id === 'custom')?.apiMode).toBe('chat')
    expect(proxyPatch(reloaded, again)).toEqual({})
  })

  it('treats null readings like missing values and rejects malformed numeric readings', async () => {
    const { client } = await login(
      { ...stats, aiBilledTokensToday: null, aiEstimatedCostCny7d: null, aiTopConsumers7d: null, aiCachedInputTokens7d: null },
      { items: [{ ...legacy, aiUnlimited: null, aiCreditBalance: null, aiCreditSpentTotal: null }], total: 1 },
      { ...config, aiCacheHitPricePerMillion: null, aiInputPricePerMillionCny: 0, aiMaxStepsPerRun: null },
      { ...stats, aiOutputTokens7d: 'not-a-number' }
    )
    expect(await client.getOverview()).toEqual(stats)
    expect(await client.getUsers()).toEqual({ items: [legacy], total: 1 })
    expect(proxyFields(await client.getConfig())).toMatchObject({
      aiCacheHitPricePerMillion: '0.04', aiInputPricePerMillionCny: '0', aiMaxStepsPerRun: '12'
    })
    await expect(client.getOverview()).rejects.toThrow('数据格式异常')
  })

  it('retains metering, currency balance, cache-hit stats, and pulls live upstream models', async () => {
    const current = { ...config, aiBillingCurrency: 'USD' as const, aiDefaultCreditBalance: 10, aiCacheHitPricePerMillion: 0.125 }
    const { client, identity, calls } = await login(overview, { items: [row, legacy], total: 2 },
      { ...current, aiUpstreamApiKey: 'never-return' }, { models: ['deepseek-flash', 'deepseek-pro'] })
    expect(identity.user).toMatchObject({ aiBillingCurrency: 'CNY', aiCreditBalance: 3.75, aiCreditSpentTotal: 1.25 })
    expect(await client.getOverview()).toEqual(overview)
    expect(await client.getUsers()).toEqual({ items: [row, legacy], total: 2 })
    expect(await client.getConfig()).toEqual(current)
    expect(await client.listAiModels({ aiUpstreamBaseUrl: 'https://api.deepseek.com/v1' })).toEqual(['deepseek-flash', 'deepseek-pro'])
    expect(calls.at(-1)).toEqual({
      path: '/api/v1/admin/ai/models', method: 'POST', body: { aiUpstreamBaseUrl: 'https://api.deepseek.com/v1' }
    })
  })

  it('sends signed credit deltas and 3-part pricing fields with PATCH', async () => {
    const receipt = { ...row, aiCreditBalance: 8.75, aiUnlimited: true }
    const billing = {
      aiBillingCurrency: 'USD' as const, aiDefaultCreditBalance: 10, aiMaxStepsPerRun: 30,
      aiInputPricePerMillionCny: 0.125, aiCacheHitPricePerMillion: 0.025, aiOutputPricePerMillionCny: 9.375
    }
    const { client, calls } = await login(receipt, { ...config, ...billing, aiUpstreamApiKey: 'hidden' })
    const { patch } = quotaChanges(row, { ...quotaFields(row), creditDelta: '+5', unlimited: true })
    expect(await client.updateUser(row.id, patch)).toEqual(receipt)
    const settings = proxyPatch(config, {
      ...proxyFields(config), aiBillingCurrency: 'USD', aiDefaultCreditBalance: '10',
      aiMaxStepsPerRun: '30', aiInputPricePerMillionCny: '0.125',
      aiCacheHitPricePerMillion: '0.025', aiOutputPricePerMillionCny: '9.375'
    })
    expect(await client.updateConfig(settings)).toEqual({ ...config, ...billing })
    await expect(client.updateConfig({ aiMaxStepsPerRun: 31 })).rejects.toThrow()
    expect(calls.slice(1)).toEqual([
      { path: '/api/v1/admin/users/user', method: 'PATCH', body: { aiUnlimited: true, aiCreditBalanceDelta: 5 } },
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
  TokenQuota: ComponentType<{ row: AdminUserRow; currency?: AiBillingCurrency }>
}>('../../server/admin-ui/src/pages/UsersPage')
const { UserActions } = await vi.importActual<{
  UserActions: ComponentType<{
    action: 'quota'; row: AdminUserRow; currency?: AiBillingCurrency; client: Client; close: () => void; updated: () => void
  }>
}>('../../server/admin-ui/src/components/UserActions')
const { ControlsPage } = await vi.importActual<{
  ControlsPage: ComponentType<{ client: Client; onDirty: () => void }>
}>('../../server/admin-ui/src/pages/ControlsPage')
const { AiSettingsPage } = await vi.importActual<{
  AiSettingsPage: ComponentType<{ client: Client; onDirty: () => void }>
}>('../../server/admin-ui/src/pages/AiSettingsPage')
const { OpsAuditPage } = await vi.importActual<{
  OpsAuditPage: ComponentType<{ client: Client }>
}>('../../server/admin-ui/src/pages/OpsAuditPage')

describe('Admin money-balance and cache-hit console rendering', () => {
  it('offers a protocol selector only on the custom relay and keeps the API key hidden on every channel', async () => {
    const { client } = await login()
    function render(id: AiCloudProviderId, apiMode?: AiApiMode) {
      resource.mockReturnValueOnce({ data: {
        ...config, aiProviders: DEFAULT_AI_PROVIDERS.map(p => ({
          ...p, enabled: p.id === id, apiKeyConfigured: p.id === id, baseUrl: p.baseUrl || 'https://relay.example/v1', apiMode
        }))
      } })
      const html = renderToStaticMarkup(createElement(AiSettingsPage, { client, onDirty: vi.fn() }))
      expect(html).toContain('type="password"')
      expect(html).toContain('aria-label="显示 API Key"')
      return html
    }
    for (const id of ['deepseek', 'openai'] as const) {
      expect(render(id, 'chat')).not.toMatch(/接口协议|Chat Completions|Responses API/)
    }
    const html = render('custom')
    expect(html).toContain('aria-label="接口协议"')
    expect(html).toContain('Responses API（推荐）')
    expect(html).toContain('Chat Completions（兼容）')
    const choices = (markup: string) => markup.split('aria-label="接口协议"')[1]?.split('</div>')[0]
    expect(choices(html)).toMatch(/aria-pressed="true".*Responses API.*aria-pressed="false".*Chat Completions/)
    expect(choices(render('custom', 'chat'))).toMatch(/aria-pressed="false".*Responses API.*aria-pressed="true".*Chat Completions/)
  })

  it('shows money spend, cache-hit rates, ranks and escaped identities', () => {
    const render = (data: AdminOverviewStats) => renderToStaticMarkup(createElement(TokenOverview, { stats: data, navigate: vi.fn() }))
    const html = render(overview)
    for (const value of ['今日 AI 消费', '近 7 日 AI 消费', '¥0.16', '¥23.46', '缓存命中', '18K', '600K',
      '60%', '调用 1,234 次', '高消耗用户', '小凌', row.email, '820K', '480K', '210K', '919', '¥12.35', '¥0.0042']) {
      expect(html).toContain(value)
    }
    expect(html.indexOf(row.email)).toBeLessThan(html.indexOf('other@example.org'))
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>')
    for (const data of [stats, { ...stats, aiTopConsumers7d: [] }]) {
      expect(render(data)).toContain('暂无 AI 消费记录')
      expect(render(data)).toContain('¥0.00')
      expect(render(data)).not.toMatch(/NaN|undefined|<table/)
    }
  })

  it('distinguishes remaining balance, exhausted balance, USD currency and unlimited accounts', () => {
    const render = (user: AdminUserRow, currency?: AiBillingCurrency) =>
      renderToStaticMarkup(createElement(TokenQuota, { row: user, currency }))
    const limited = render(row, 'CNY')
    expect(limited).toContain('余 ¥3.75')
    expect(limited).toContain('已用 ¥1.25')
    expect(limited).toContain('role="meter"')
    expect(limited).toContain('aria-valuenow="25"')
    expect(limited).toContain('近 7 日 ¥12.35')
    const usd = render({ ...row, aiBillingCurrency: 'USD', aiCreditBalance: 5, aiCreditSpentTotal: 0 }, 'USD')
    expect(usd).toContain('余 $5.00')
    expect(render({ ...row, aiCreditBalance: 0, aiCreditSpentTotal: 5 }, 'CNY')).toContain('aria-valuenow="100"')
    const unlimited = render({ ...row, aiUnlimited: true }, 'CNY')
    expect(unlimited).toContain('无上限')
    expect(unlimited).toContain('累计已用 ¥1.25')
    expect(unlimited).not.toContain('role="meter"')
  })

  it('renders 3 provider presets, pull-models button, currency switch, 3-part pricing and balance recharge dialog', async () => {
    const { client } = await login()
    const form = renderToStaticMarkup(createElement(UserActions, {
      action: 'quota', row: { ...row, aiBillingCurrency: 'USD', aiUnlimited: true },
      currency: 'USD', client, close: vi.fn(), updated: vi.fn()
    }))
    for (const label of ['AI 无上限', '账户余额调整（$）', '+$5', '+$10', '+$20', '+$50',
      '当前余额 $3.75', '调整后', '存储配额', '自定义']) expect(form).toContain(label)
    resource.mockReturnValueOnce({ data: { ...config, aiUpstreamApiKey: 'not-a-default' } })
    const settings = renderToStaticMarkup(createElement(AiSettingsPage, { client, onDirty: vi.fn() }))
    for (const label of ['AI 与模型', '云端 AI 与模型目录', '桌面端当前可见', 'DeepSeek', 'OpenAI', '自定义中转', '探测上游模型 ID',
      '上架模型与独立计价', 'DeepSeek Flash', 'DeepSeek V4 Pro', '套用官方参考价', '新增模型',
      '输入 ¥2 · 缓存 ¥0.04 · 输出 ¥8 /1M', '推理 关闭/低/高/极致', '空闲 5 折', '编辑',
      '全局计费与新用户额度', '人民币 (¥)', '美元 ($)', '新用户默认赠送余额（¥）', '¥1', '¥5', '¥10', '¥20',
      '单次 Agent 任务最大步数', 'value="12"', '¥0.0242', 'type="password"']) {
      expect(settings).toContain(label)
    }
    // DeepSeek tab must only display DeepSeek models, never mixing OpenAI models into the same list
    expect(settings).not.toContain('GPT-6 Luna')
    expect(settings).not.toMatch(/not-a-default|输出 Token 折算倍率|每日免费次数|NaN|undefined/)
    resource.mockReturnValueOnce({ data: config }).mockReturnValueOnce({ data: [] })
    const registration = renderToStaticMarkup(createElement(ControlsPage, { client, onDirty: vi.fn() }))
    for (const label of ['注册与邀请', '注册与存储策略', '邀请码工作室']) expect(registration).toContain(label)
    expect(registration).not.toContain('云端 AI 与模型目录')
  })

  it('translates balance, cache pricing and legacy billing audit entries while redacting credentials', async () => {
    const entries = [
      ['user.update', JSON.stringify({ aiCreditBalanceDelta: 5, aiBillingCurrency: 'USD', apiKey: 'private-key' })],
      ['user.update', JSON.stringify({ aiBonusTokensDelta: 100_000, refreshToken: 'private-refresh' })],
      ['user.update', JSON.stringify({ aiBonusTokensDelta: -50, password: 'private-password', aiDailyTokenQuota: 'private-invalid' })],
      ['user.ai_token_quota', JSON.stringify({ aiDailyTokenQuota: 123_456, aiUnlimited: true })],
      ['user.update', JSON.stringify({ displayName: '加油包调整 +20' })],
      ['config.update', 'aiInputPricePerMillionCny, aiCacheHitPricePerMillion, aiOutputPricePerMillionCny, aiUpstreamApiKey'],
      ['config.ai_billing', JSON.stringify({ aiBillingCurrency: 'USD', aiDefaultCreditBalance: 5, aiMaxStepsPerRun: 15, aiCacheHitPricePerMillion: 0.125 })]
    ].map(([action, detail], index) => ({
      action, detail, id: String(index), actorEmail: 'admin@example.org', targetType: 'user', targetId: 'id', createdAt: 1
    }))
    const { client } = await login(entries)
    const data = await client.getAudit()
    expect(data[0]?.action).toBe('user.update')
    resource.mockReturnValueOnce({ data })
    const html = renderToStaticMarkup(createElement(OpsAuditPage, { client }))
    for (const label of ['AI 余额充值', '+$5', '发放加油包', '+100,000', '扣减加油包', '调整 Token 额度',
      '123,456', 'AI 无上限已开启', '修改上游单价', '输入单价 · 缓存命中单价 · 输出单价 · 上游密钥',
      '美元 ($)', '$0.125/1M', '最大步数 15']) {
      expect(html).toContain(label)
    }
    expect(html).toContain('>更新用户<')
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
