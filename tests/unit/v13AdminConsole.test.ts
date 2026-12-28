import { describe, expect, it, vi } from 'vitest'
import type {
  AdminAuditEntry, AdminBackupResult, AdminCreateInvitesInput, AdminGcResult, AdminInviteCode, AdminOverviewStats,
  AdminRuntimeConfig, AdminUpdateRuntimeConfigInput, AdminUpdateUserInput, AdminUserRow, AuthSessionResponse,
  CloudDevice, LoginRequest, RegisterRequest, UserStatus
} from '../../src/shared/contracts/sync'

// The root Node project is composite and deliberately excludes the separately compiled admin project.
type Identity = Pick<AuthSessionResponse, 'user' | 'device'>
interface Client {
  login(input: Pick<LoginRequest, 'email' | 'password'>): Promise<Identity>
  register(input: Omit<RegisterRequest, 'deviceName' | 'platform'>): Promise<Identity>
  restore(): Promise<Identity | null>
  logout(): Promise<void>
  me(): Promise<Identity>
  getOverview(): Promise<AdminOverviewStats>
  getUsers(query?: { q?: string; status?: UserStatus; page?: number; pageSize?: number }): Promise<{ items: AdminUserRow[]; total: number }>
  updateUser(id: string, input: AdminUpdateUserInput): Promise<void>
  resetPassword(id: string, password: string): Promise<void>
  getDevices(id: string): Promise<CloudDevice[]>
  revokeDevice(id: string, deviceId: string): Promise<void>
  getConfig(): Promise<AdminRuntimeConfig>
  updateConfig(input: AdminUpdateRuntimeConfigInput): Promise<AdminRuntimeConfig>
  getInvites(): Promise<AdminInviteCode[]>
  createInvites(input: AdminCreateInvitesInput): Promise<AdminInviteCode[]>
  revokeInvite(code: string): Promise<void>
  getAudit(limit?: number): Promise<AdminAuditEntry[]>
  backup(): Promise<AdminBackupResult>
  gc(): Promise<AdminGcResult>
}

const { AdminClient } = await vi.importActual<{
  AdminClient: new (options: {
    fetchImpl: typeof fetch
    storage: {
      getItem(key: string): string | null
      setItem(key: string, value: string): void
      removeItem(key: string): void
    }
    onSessionChange(identity: Identity | null, reason?: string): void
  }) => Client
}>('../../server/admin-ui/src/api/adminClient')

const {
  formatBytes, computeDedupRatio, quotaRatio, quotaLevel, formatPercent, formatDate, formatUptime, formatRelativeTime
} = await vi.importActual<{
  formatBytes(bytes: number | null): string
  computeDedupRatio(logical: number, physical: number): number
  quotaRatio(used: number, quota: number): number
  quotaLevel(used: number, quota: number): 'normal' | 'warning' | 'danger'
  formatPercent(value: number): string
  formatDate(value: number | null): string
  formatUptime(value: number): string
  formatRelativeTime(value: number | null, now?: number): string
}>('../../server/admin-ui/src/utils/format')

const MB = 1024 ** 2
const login = { email: 'admin@example.org', password: 'admin-pass' }
const session: AuthSessionResponse = {
  user: {
    id: 'admin', email: login.email, displayName: '管理员', role: 'admin', status: 'active',
    storageUsedBytes: 20, storageQuotaBytes: 500 * MB, aiDailyUsed: 0, aiDailyQuota: 15, createdAt: 1
  },
  device: { id: 'web', name: 'HJM·Cloud Admin', platform: 'web', lastSeenAt: 1, createdAt: 1 },
  accessToken: 'first-access', refreshToken: 'first-refresh-token', expiresAt: 100
}
const identity = { user: session.user, device: session.device }
const renewed = { ...session, accessToken: 'second-access', refreshToken: 'second-refresh-token' }
const config: AdminRuntimeConfig = {
  registrationMode: 'open', defaultStorageQuotaBytes: 500 * MB, maxAssetSizeBytes: 25 * MB, aiProxyEnabled: false,
  aiUpstreamBaseUrl: '', aiUpstreamModel: '', aiUpstreamApiKeyConfigured: false, aiDefaultDailyQuota: 15
}
const stats: AdminOverviewStats = {
  totalUsers: 1, activeUsers7d: 1, bannedUsers: 0, totalDevices: 2, totalSyncedEntities: 10, totalAssetsCount: 4,
  totalStorageUsedBytes: 120, deduplicatedBlobBytes: 90, diskFreeBytes: null, diskTotalBytes: null,
  aiRequestsToday: 0, aiRequests7d: 12, uptimeSeconds: 150, dbSizeBytes: 234
}
const invite: AdminInviteCode = {
  code: 'CLOUD-01', createdBy: 'admin', maxUses: 5, usedCount: 1, createdAt: 100, expiresAt: null, revokedAt: null
}
const audit: AdminAuditEntry = {
  id: 'log', actorEmail: login.email, action: 'backup', targetType: 'db', targetId: null, detail: '成功', createdAt: 1
}
const json = (data: unknown, status = 200) => Response.json(data, { status })
const unauthorized = () => json({ error: '登录已过期' }, 401)

function harness(...queue: Array<Response | Promise<Response> | Error>) {
  const calls: Array<{ path: string; method: string; token: string | null; body: unknown }> = []
  const tokens = new Map<string, string>()
  const storage = {
    getItem: (key: string) => tokens.get(key) ?? null,
    setItem: (key: string, value: string) => { tokens.set(key, value) },
    removeItem: (key: string) => { tokens.delete(key) }
  }
  const onSessionChange = vi.fn<(identity: Identity | null, reason?: string) => void>()
  const fetchImpl: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers)
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path: String(input), method: init?.method ?? 'GET', token: headers.get('Authorization'), body })
    const response = queue.shift()
    if (!response || response instanceof Error) throw response ?? new Error('未预期的请求')
    return response
  }
  const createClient = () => new AdminClient({ fetchImpl, storage, onSessionChange })
  return { client: createClient(), createClient, calls, tokens, onSessionChange, storage }
}

describe('HJM·Cloud 管理员门禁', () => {
  it('normalizes email, sets the web identity, isolates secrets, restores once and revokes the session', async () => {
    const { client, calls, createClient, tokens } = harness(json(session), json(identity), json(renewed), json({ ok: true }))
    expect(await client.restore()).toBeNull()
    expect(await client.login({ ...login, email: '  Admin@example.org ' })).toEqual(identity)
    expect([...tokens.values()]).toEqual([session.refreshToken])
    expect(await client.me()).toEqual(identity)
    const next = createClient()
    expect(await next.restore()).toEqual(identity)
    expect([...tokens.values()]).toEqual([renewed.refreshToken])
    await next.logout()
    expect(tokens.size).toBe(0)
    await expect(next.getOverview()).rejects.toMatchObject({ status: 401 })
    expect(calls).toEqual([
      { path: '/api/v1/auth/login', method: 'POST', token: null, body: { ...login, deviceName: 'HJM·Cloud Admin', platform: 'web' } },
      { path: '/api/v1/auth/me', method: 'GET', token: 'Bearer first-access' },
      { path: '/api/v1/auth/refresh', method: 'POST', token: null, body: { refreshToken: session.refreshToken } },
      { path: '/api/v1/auth/logout', method: 'POST', token: 'Bearer second-access' }
    ])
  })

  it('constructs registration through the same admin gate', async () => {
    const { client, calls } = harness(json(session))
    expect(await client.register({ ...login, inviteCode: invite.code })).toEqual(identity)
    expect(calls[0]).toMatchObject({
      path: '/api/v1/auth/register', method: 'POST', token: null,
      body: { ...login, deviceName: 'HJM·Cloud Admin', platform: 'web', inviteCode: invite.code }
    })
  })

  it.each([{ role: 'user' }, { status: 'banned' }])('rejects %o and clears old credentials', async override => {
    const { client, calls, tokens } = harness(json(session), json({ ...session, user: { ...session.user, ...override } }), json({ ok: true }))
    await client.login(login)
    await expect(client.login(login)).rejects.toThrow('该账号没有管理员权限')
    expect(tokens.size).toBe(0)
    await expect(client.getConfig()).rejects.toMatchObject({ status: 401 })
    expect(calls.map(c => c.path)).toEqual(['/api/v1/auth/login', '/api/v1/auth/login', '/api/v1/auth/logout'])
  })

  it('never refreshes a failed login and clears local tokens even on failed logout', async () => {
    const { client, calls, tokens } = harness(json({ error: '邮箱或密码错误' }, 401), json(session), new Error('offline'))
    await expect(client.login(login)).rejects.toThrow('邮箱或密码错误')
    expect(calls).toHaveLength(1)
    await client.login(login)
    await expect(client.logout()).rejects.toThrow('无法连接')
    expect(tokens.size).toBe(0)
    await expect(client.me()).rejects.toMatchObject({ status: 401 })
  })

  it('keeps memory-only login usable with blocked browser storage', async () => {
    const { client, storage } = harness(json(session), json(stats))
    storage.setItem = () => { throw new Error('blocked') }
    storage.getItem = () => { throw new Error('blocked') }
    expect(await client.restore()).toBeNull()
    await client.login(login)
    expect(await client.getOverview()).toEqual(stats)
  })
})

describe('单次刷新与跨会话隔离', () => {
  it('replays the exact PATCH with the rotated token once', async () => {
    const { client, calls, tokens } = harness(json(session), unauthorized(), json(renewed), new Response(null, { status: 204 }))
    await client.login(login)
    await client.updateUser('001', { aiDailyQuota: 0 })
    expect(calls.map(c => c.path)).toEqual([
      '/api/v1/auth/login', '/api/v1/admin/users/001', '/api/v1/auth/refresh', '/api/v1/admin/users/001'
    ])
    expect(calls[2]).toMatchObject({ body: { refreshToken: session.refreshToken }, token: null })
    expect(calls[3]).toEqual({ ...calls[1], token: 'Bearer second-access' })
    expect([...tokens.values()]).toEqual([renewed.refreshToken])
  })

  it('shares one rotation across simultaneous and late 401s', async () => {
    const slow = Promise.withResolvers<Response>()
    const { client, calls } = harness(
      json(session), unauthorized(), unauthorized(), slow.promise, json(renewed), json(stats), json(config), json([audit])
    )
    await client.login(login)
    const first = client.getOverview()
    const second = client.getConfig()
    const third = client.getAudit()
    expect(await Promise.all([first, second])).toEqual([stats, config])
    slow.resolve(unauthorized())
    expect(await third).toEqual([audit])
    expect(calls.filter(c => c.path.endsWith('/refresh'))).toHaveLength(1)
    expect(calls.slice(-3).every(c => c.token === 'Bearer second-access')).toBe(true)
  })

  it.each(['refresh', 'retry', 'role'])('clears both tokens when %s validation fails', async failure => {
    const refreshed = failure === 'role' ? { ...renewed, user: { ...session.user, role: 'user' } } : renewed
    const { client, calls, tokens, onSessionChange } = harness(
      json(session), unauthorized(), failure === 'refresh' ? unauthorized() : json(refreshed), unauthorized()
    )
    await client.login(login)
    await expect(client.getOverview()).rejects.toMatchObject({ status: failure === 'role' ? 403 : 401 })
    expect(tokens.size).toBe(0)
    expect(onSessionChange).toHaveBeenLastCalledWith(null, failure === 'role' ? '该账号没有管理员权限' : '登录已过期，请重新登录')
    expect(calls.filter(c => c.path.endsWith('/refresh'))).toHaveLength(1)
    expect(calls.filter(c => c.path.endsWith('/overview'))).toHaveLength(failure === 'retry' ? 2 : 1)
    await expect(client.getOverview()).rejects.toMatchObject({ status: 401 })
  })

  it.each(['user', 'device'] as const)('does not replay under a different %s returned by refresh', async field => {
    const other = { ...renewed, [field]: { ...renewed[field], id: 'other' } }
    const { client, calls, tokens } = harness(json(session), unauthorized(), json(other))
    await client.login(login)
    await expect(client.updateUser('another', { status: 'banned' })).rejects.toMatchObject({ status: 401 })
    expect(tokens.size).toBe(0)
    expect(calls.map(c => c.method)).toEqual(['POST', 'PATCH', 'POST'])
  })

  it('never replays a pending write under a new login', async () => {
    const slow = Promise.withResolvers<Response>()
    const { client, calls, tokens } = harness(json(session), slow.promise, json(renewed))
    await client.login(login)
    const pending = client.updateUser('another', { status: 'banned' })
    await client.login(login)
    slow.resolve(unauthorized())
    await expect(pending).rejects.toThrow('登录状态已更改')
    expect(calls).toHaveLength(3)
    expect([...tokens.values()]).toEqual([renewed.refreshToken])
  })

  it('will not revive a tab logged out during a refresh', async () => {
    const slow = Promise.withResolvers<Response>()
    const { client, calls, tokens } = harness(json(session), unauthorized(), slow.promise, json({ ok: true }))
    await client.login(login)
    const pending = client.getOverview()
    await vi.waitFor(() => expect(calls.at(-1)?.path).toBe('/api/v1/auth/refresh'))
    await client.logout()
    slow.resolve(json(renewed))
    await expect(pending).rejects.toThrow('登录状态已更改')
    expect(tokens.size).toBe(0)
    expect(await client.restore()).toBeNull()
  })
})

describe('管理接口', () => {
  it('uses same-origin paths, encoded parameters, strict payloads and bearer auth on all routes', async () => {
    const row: AdminUserRow = { ...session.user, deviceCount: 1, entityCount: 42, lastActiveAt: null }
    const page = { items: [row], total: 21 }
    const backup = { filename: 'cloud.db', sizeBytes: 24, createdAt: 1 }
    const gc = { removedBlobs: 2, reclaimedBytes: MB }
    const ok = () => json({ ok: true })
    const { client, calls } = harness(
      json(session), json(stats), json(page), json(page), ok(), ok(), json({ devices: [session.device] }), ok(),
      json(config), json({ ...config, aiUpstreamApiKeyConfigured: true, aiUpstreamApiKey: 'never-return' }),
      json([invite]), json({ items: [invite] }), ok(), json({ items: [audit] }), json(backup), json(gc)
    )
    await client.login(login)
    expect(await client.getOverview()).toEqual(stats)
    expect(await client.getUsers()).toEqual(page)
    expect(await client.getUsers({ q: ' a+b &名 ', status: 'banned', page: 2, pageSize: 10 })).toEqual(page)
    const patch = { storageQuotaBytes: 2 * 1024 * MB, aiDailyQuota: 0, status: 'active' } as const
    await client.updateUser('a/b', patch)
    await client.resetPassword('a/b', 'new-password')
    expect(await client.getDevices('a/b')).toEqual([session.device])
    await client.revokeDevice('a/b', 'web?1')
    expect(await client.getConfig()).toEqual(config)
    const update = { aiUpstreamApiKey: 'new-key', aiUpstreamModel: 'example' }
    expect(await client.updateConfig(update)).toEqual({ ...config, aiUpstreamApiKeyConfigured: true })
    expect(await client.getInvites()).toEqual([invite])
    const generation = { count: 5, maxUses: 1, expiresInDays: null }
    expect(await client.createInvites(generation)).toEqual([invite])
    await client.revokeInvite('Z +?')
    expect(await client.getAudit()).toEqual([audit])
    expect(await client.backup()).toEqual(backup)
    expect(await client.gc()).toEqual(gc)
    expect(calls.slice(1).every(call => call.token === 'Bearer first-access')).toBe(true)
    expect(calls.slice(1).map(({ method, path, body }) => [method, path, body])).toEqual([
      ['GET', '/api/v1/admin/overview', undefined],
      ['GET', '/api/v1/admin/users?page=1&pageSize=20', undefined],
      ['GET', '/api/v1/admin/users?q=a%2Bb+%26%E5%90%8D&status=banned&page=2&pageSize=10', undefined],
      ['PATCH', '/api/v1/admin/users/a%2Fb', patch],
      ['POST', '/api/v1/admin/users/a%2Fb/reset-password', { newPassword: 'new-password' }],
      ['GET', '/api/v1/admin/users/a%2Fb/devices', undefined],
      ['DELETE', '/api/v1/admin/users/a%2Fb/devices/web%3F1', undefined],
      ['GET', '/api/v1/admin/config', undefined],
      ['PATCH', '/api/v1/admin/config', update],
      ['GET', '/api/v1/admin/invites', undefined],
      ['POST', '/api/v1/admin/invites', generation],
      ['DELETE', '/api/v1/admin/invites/Z%20%2B%3F', undefined],
      ['GET', '/api/v1/admin/audit?limit=100', undefined],
      ['POST', '/api/v1/admin/ops/backup', undefined],
      ['POST', '/api/v1/admin/ops/gc', undefined]
    ])
  })

  it('rejects inputs outside the shared contracts before dispatch', async () => {
    const { client, calls } = harness(json(session))
    await client.login(login)
    await expect(client.createInvites({ count: 51 })).rejects.toThrow()
    await expect(client.updateUser('a', { storageQuotaBytes: -1 })).rejects.toThrow()
    await expect(client.updateConfig({ maxAssetSizeBytes: 256 * MB + 1 })).rejects.toThrow()
    await expect(client.resetPassword('a', '1234567')).rejects.toThrow('密码至少需要 8 位字符')
    expect(calls).toHaveLength(1)
  })

  it('handles nested Chinese errors, plain text, non-JSON gateways, invalid data and rate limits', async () => {
    const { client, calls } = harness(
      json(session), json({ error: { message: '无权访问' } }, 403), json({ message: '操作冲突' }, 409),
      new Response('当前服务不可用', { status: 503 }), new Response('<html>gateway</html>', { status: 502 }),
      json({}), new Response('bad'), new Response(null, { status: 429 })
    )
    await client.login(login)
    for (const message of ['无权访问', '操作冲突', '当前服务不可用', '服务请求失败（502）', '数据格式异常', '数据格式异常', '操作太频繁']) {
      await expect(client.getConfig()).rejects.toThrow(message)
    }
    expect(calls.some(c => c.path.endsWith('refresh'))).toBe(false)
  })

  it('drops a downgraded profile when its identity is rechecked', async () => {
    const { client, tokens } = harness(json(session), json({ ...identity, user: { ...session.user, role: 'user' } }))
    await client.login(login)
    await expect(client.me()).rejects.toThrow('该账号没有管理员权限')
    expect(tokens.size).toBe(0)
    await expect(client.getOverview()).rejects.toMatchObject({ status: 401 })
  })

  it('prevents server errors from echoing a password or API key', async () => {
    const { client } = harness(json(session), json({ error: '新密码 new-secret 不可用' }, 400),
      json({ error: { message: '上游密钥 key-example 无效' } }, 422))
    await client.login(login)
    await expect(client.resetPassword('a', 'new-secret')).rejects.toThrow('新密码 •••• 不可用')
    await expect(client.updateConfig({ aiUpstreamApiKey: 'key-example' })).rejects.toThrow('上游密钥 •••• 无效')
  })

  it('summarizes structured audit patches without exposing secrets', async () => {
    const detail = JSON.stringify({
      registrationMode: 'invite_only', maxAssetSizeBytes: 5 * MB, aiUpstreamApiKeyConfigured: true,
      aiUpstreamApiKey: 'test-secret', newPassword: 'test-password', refreshToken: 'test-refresh'
    })
    const { client } = harness(json(session), json({ entries: [{ ...audit, detail }] }))
    await client.login(login)
    const result = await client.getAudit(25)
    expect(result[0]?.detail).toContain('注册模式 仅限邀请码 · 附件上限 5 MB · 密钥已配置')
    expect(result[0]?.detail).not.toContain('test-')
  })

  it('re-reads the configuration if a successful PATCH only returns an acknowledgement', async () => {
    const changed = { ...config, registrationMode: 'closed' }
    const { client, calls } = harness(json(session), json({ ok: true }), json(changed))
    await client.login(login)
    expect(await client.updateConfig({ registrationMode: 'closed' })).toEqual(changed)
    expect(calls.slice(1).map(c => [c.path, c.method])).toEqual([
      ['/api/v1/admin/config', 'PATCH'], ['/api/v1/admin/config', 'GET']
    ])
  })

  it('drops the current session on its own password reset', async () => {
    const { client, tokens } = harness(json(session), json({ ok: true }))
    await client.login(login)
    await client.resetPassword(session.user.id, 'new-secret')
    expect(tokens.size).toBe(0)
    await expect(client.me()).rejects.toMatchObject({ status: 401 })
  })
})

describe('指标格式化', () => {
  it('distinguishes missing data from zero and uses binary units consistently', () => {
    expect([null, -1, Infinity, NaN, 0, 1023, 1024, 1536, MB, 1024 * MB, 1024 ** 4].map(formatBytes))
      .toEqual(['—', '—', '—', '—', '0 B', '1023 B', '1 KB', '1.5 KB', '1 MB', '1 GB', '1 TB'])
  })

  it('computes savings from logical bytes, clamps malformed readings and keeps tiny fractions visible', () => {
    expect(computeDedupRatio(1000, 250)).toBe(0.75)
    expect(computeDedupRatio(1000, 0)).toBe(1)
    expect(computeDedupRatio(0, 0)).toBe(0)
    expect(computeDedupRatio(1, 2)).toBe(0)
    expect(computeDedupRatio(1, -1)).toBe(0)
    expect(computeDedupRatio(Infinity, 1)).toBe(0)
    expect([0, 0.0001, 0.2514, 0.9999, 1, NaN].map(formatPercent))
      .toEqual(['0%', '<0.1%', '25.1%', '>99.9%', '100%', '—'])
  })

  it('marks 80% and 95% inclusively and clamps progress at the quota', () => {
    expect([0, 79, 80, 94, 95, 105].map(value => quotaLevel(value, 100)))
      .toEqual(['normal', 'normal', 'warning', 'warning', 'danger', 'danger'])
    expect(quotaRatio(0, 0)).toBe(0)
    expect(quotaRatio(1, 0)).toBe(1)
    expect(quotaLevel(1, 0)).toBe('danger')
    expect(quotaRatio(110, 100)).toBe(1)
    expect(quotaRatio(-1, 100)).toBe(0)
    expect(quotaRatio(NaN, 10)).toBe(0)
  })

  it('formats relative times and uptime across unit boundaries', () => {
    const now = 1_750_000_000_000
    expect(formatRelativeTime(null, now)).toBe('从未活跃')
    expect(formatDate(null)).toBe('—')
    expect(formatDate(Infinity)).toBe('—')
    expect([-1, 59, 60, 3600, 86400].map(seconds => formatRelativeTime(now - seconds * 1000, now)))
      .toEqual(['刚刚', '刚刚', '1 分钟前', '1 小时前', '1 天前'])
    expect(formatRelativeTime(0, now)).toContain('1970')
    expect([-1, 0, 59.9, 60, 3720, 90000].map(formatUptime))
      .toEqual(['—', '0 秒', '59 秒', '1 分钟', '1 小时 2 分钟', '1 天 1 小时'])
  })
})

type PolicyFields = { registrationMode: AdminRuntimeConfig['registrationMode']; storage: string; attachment: string }
type ProxyFields = { enabled: boolean; url: string; model: string; daily: string; key: string }
const { policyFields, policyPatch, proxyFields, proxyPatch } = await vi.importActual<{
  policyFields(config: AdminRuntimeConfig): PolicyFields
  policyPatch(config: AdminRuntimeConfig, fields: PolicyFields): AdminUpdateRuntimeConfigInput
  proxyFields(config: AdminRuntimeConfig): ProxyFields
  proxyPatch(config: AdminRuntimeConfig, fields: ProxyFields): AdminUpdateRuntimeConfigInput
}>('../../server/admin-ui/src/utils/runtime')

describe('注册与 AI 热更新', () => {
  it('sends only modified policy fields and preserves sub-MB precision', () => {
    const initial = { ...config, maxAssetSizeBytes: 25 * MB + 1 }
    const draft = policyFields(initial)
    expect(policyPatch(initial, draft)).toEqual({})
    expect(policyPatch(initial, { ...draft, storage: '102400', registrationMode: 'closed' }))
      .toEqual({ defaultStorageQuotaBytes: 100 * 1024 * MB, registrationMode: 'closed' })
    expect(policyPatch(initial, { ...draft, attachment: '1', storage: '10' }))
      .toEqual({ defaultStorageQuotaBytes: 10 * MB, maxAssetSizeBytes: MB })
    expect(() => policyPatch(initial, { ...draft, storage: '9' })).toThrow('默认存储配额')
    expect(() => policyPatch(initial, { ...draft, attachment: '257' })).toThrow('单附件上限')
  })

  it('never pre-fills a secret, omits a blank replacement, and separates daily quota from key rotation', () => {
    const initial = { ...config, aiUpstreamApiKeyConfigured: true, aiUpstreamApiKey: 'secret' }
    const draft = proxyFields(initial)
    expect(draft.key).toBe('')
    expect(JSON.stringify(draft)).not.toContain('secret')
    expect(proxyPatch(initial, { ...draft, key: '  ', daily: '0' })).toEqual({ aiDefaultDailyQuota: 0 })
    expect(proxyPatch(initial, { ...draft, key: 'replacement' })).toEqual({ aiUpstreamApiKey: 'replacement' })
    expect(proxyPatch(initial, { ...draft, daily: '10000' })).toEqual({ aiDefaultDailyQuota: 10000 })
    for (const daily of ['', '0.1', '10001', '-1']) {
      expect(() => proxyPatch(initial, { ...draft, daily })).toThrow('每日免费次数')
    }
  })

  it('checks the proxy before enabling it and permits disabling it without a new credential', () => {
    const draft = { ...proxyFields(config), enabled: true, model: ' model ', url: ' https://example.org/v1 ' }
    expect(() => proxyPatch(config, draft)).toThrow('API Key')
    for (const url of ['file:///test', 'https://u:p@example.org/v1', 'invalid']) {
      expect(() => proxyPatch(config, { ...draft, url })).toThrow('上游地址')
    }
    expect(proxyPatch(config, { ...draft, key: 'test' })).toEqual({
      aiUpstreamBaseUrl: 'https://example.org/v1', aiUpstreamModel: 'model', aiProxyEnabled: true, aiUpstreamApiKey: 'test'
    })
    const running = { ...config, aiProxyEnabled: true }
    expect(proxyPatch(running, { ...proxyFields(running), enabled: false })).toEqual({ aiProxyEnabled: false })
  })
})
