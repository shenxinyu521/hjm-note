import { createElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_FEEDBACK_IMAGE_BYTES,
  type AdminClearUpdateCacheResult, type AdminCreateNotificationInput, type AdminFeedbackListResponse,
  type AdminNotificationListResponse, type AdminNotificationRow, type AdminUpdateFeedbackInput,
  type AdminUpdateGovernancePatch, type AdminUpdatesStatus, type FeedbackCategory, type FeedbackStatus,
  type FeedbackTicket, type NotificationScope, type NotificationStatus, type UpdatePolicy
} from '../../src/shared/contracts/community'
import type { AdminAuditEntry, AuthSessionResponse } from '../../src/shared/contracts/sync'

// The DOM console is a separate TypeScript project from this composite Node test suite.
type PageQuery = { page?: number; pageSize?: number }
interface Client {
  login(input: { email: string; password: string }): Promise<unknown>
  logout(): Promise<void>
  getUpdatesStatus(): Promise<AdminUpdatesStatus>
  syncUpdates(): Promise<AdminUpdatesStatus>
  updateUpdatesPolicy(patch: AdminUpdateGovernancePatch): Promise<AdminUpdatesStatus>
  clearUpdatesCache(): Promise<AdminClearUpdateCacheResult>
  listFeedback(query?: PageQuery & { status?: FeedbackStatus; category?: FeedbackCategory; q?: string }): Promise<AdminFeedbackListResponse>
  updateFeedback(id: string, input: AdminUpdateFeedbackInput): Promise<FeedbackTicket>
  fetchAttachmentBlobUrl(url: string): Promise<string>
  listNotifications(query?: PageQuery & { scope?: NotificationScope; status?: NotificationStatus }): Promise<AdminNotificationListResponse>
  createNotification(input: AdminCreateNotificationInput): Promise<AdminNotificationRow>
  recallNotification(id: string): Promise<AdminNotificationRow>
  getAudit(): Promise<AdminAuditEntry[]>
}

const { AdminClient } = await vi.importActual<{
  AdminClient: new (options?: { fetchImpl: typeof fetch }) => Client
}>('../../server/admin-ui/src/api/adminClient')

const session: AuthSessionResponse = {
  user: {
    id: '019b018e-0000-7000-8000-000000000001', email: 'admin@example.org', displayName: '站长', role: 'admin',
    status: 'active', storageUsedBytes: 0, storageQuotaBytes: 2048, aiDailyUsed: 0, aiDailyQuota: 5, createdAt: 1
  },
  device: { id: 'web', name: 'Browser', platform: 'web', lastSeenAt: 1, createdAt: 1 },
  accessToken: 'original-access', refreshToken: 'original-refresh', expiresAt: 100
}
const target = { id: '019b018e-0000-7000-8000-000000000002', email: 'reader@example.org' }
const imageId = '019b018e-0000-7000-8000-000000000003'
const attachmentUrl = `/api/v1/feedback/attachments/${imageId}`
const ticket: FeedbackTicket = {
  id: '019b018e-0000-7000-8000-000000000004', userId: target.id, userEmail: target.email, userDisplayName: '小林',
  category: 'bug', title: '同步时卡住 <script>', description: '从休眠唤醒后无法同步。', status: 'in_progress',
  clientVersion: '1.4.2', osInfo: 'macOS 15 (arm64)', adminReply: null, repliedAt: null, createdAt: 1, updatedAt: 2,
  attachments: [{ id: imageId, filename: '示例.png', mimeType: 'image/png', sizeBytes: 32, url: attachmentUrl }]
}
const feedback = { items: [ticket], total: 1, openCount: 8 }
const notification: AdminNotificationRow = {
  id: '019b018e-0000-7000-8000-000000000005', scope: 'broadcast', targetUserId: null, targetUserEmail: null,
  kind: 'announcement', title: '新功能上线', body: '欢迎试用新版编辑器', actionType: 'none', actionPayload: null,
  readCount: 42, status: 'active', createdAt: 1, expiresAt: null
}
const personal: AdminNotificationRow = {
  ...notification, id: '019b018e-0000-7000-8000-000000000006', scope: 'user', targetUserId: target.id,
  targetUserEmail: target.email, kind: 'feedback_reply', title: '回复工单', status: 'recalled', readCount: 1
}
const notifications = { items: [notification, personal], total: 2 }
const release = {
  tag: 'v1.5.0', version: '1.5.0', name: '秋季更新', notes: '优化同步性能', htmlUrl: 'https://github.com/example/note',
  publishedAt: '2026-12-01T00:00:00Z', assets: [{ name: 'latest-mac.yml', size: 256, cached: true }]
}
const updates: AdminUpdatesStatus = {
  repo: 'example/note', feedUrl: 'https://note.example.org/api/v1/updates',
  policy: {
    paused: false, pinnedTag: null, minRequiredVersion: null, customNotes: null, latestVersion: release.version,
    releaseUrl: release.htmlUrl, publishedAt: release.publishedAt, syncedAt: 1
  },
  activeRelease: release, availableReleases: [release, { ...release, tag: 'v1.4.2', version: '1.4.2', name: '' }],
  cacheFilesCount: 3, cacheBytes: 1048576,
  clientVersions: [{ version: '1.5.0', devices: 20, active7d: 12 }, { version: '1.4.2', devices: 5, active7d: 0 }]
}
const png = () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })
const denied = (status = 401) => Response.json({ error: '无权访问' }, { status })

async function login(...queue: Array<unknown>) {
  const calls: Array<{ path: string; method: string; token: string | null; body: unknown }> = []
  const client = new AdminClient({ fetchImpl: async (path, init) => {
    if (path === '/api/v1/auth/login') return Response.json(session)
    calls.push({ path: String(path), method: init?.method ?? 'GET', token: new Headers(init?.headers).get('Authorization'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined })
    const next = await queue.shift()
    return next instanceof Response ? next : Response.json(next)
  } })
  await client.login({ email: session.user.email, password: 'password' })
  return { client, calls }
}

describe('v1.5 运营管理 API', () => {
  it('loads and syncs releases, sends a minimal governance patch and clears the cache', async () => {
    const patch = { paused: true, pinnedTag: 'v1.4.2', minRequiredVersion: null, customNotes: '请升级' }
    const saved = { ...updates, policy: { ...updates.policy, ...patch } }
    const cleared = { removedFiles: 3, reclaimedBytes: 1048576 }
    const { client, calls } = await login({ ...updates, githubToken: 'hidden' }, updates, saved, cleared)
    expect(await client.getUpdatesStatus()).toEqual(updates)
    expect(await client.syncUpdates()).toEqual(updates)
    expect(await client.updateUpdatesPolicy(patch)).toEqual(saved)
    expect(await client.clearUpdatesCache()).toEqual(cleared)
    expect(calls).toMatchObject([
      { path: '/api/v1/admin/updates', method: 'GET' },
      { path: '/api/v1/admin/updates/sync', method: 'POST', body: undefined },
      { path: '/api/v1/admin/updates/policy', method: 'PATCH', body: patch },
      { path: '/api/v1/admin/updates/cache/clear', method: 'POST', body: undefined }
    ])
    expect(calls.every(call => call.token === 'Bearer original-access')).toBe(true)
  })

  it('encodes filters, paging and replies without an extra notification request', async () => {
    const saved = { ...ticket, status: 'resolved', adminReply: '问题已修复' }
    const { client, calls } = await login(feedback, saved, feedback)
    expect(await client.listFeedback({ q: ' 同步 & AI ', status: 'in_progress', category: 'bug', page: 2, pageSize: 8 })).toEqual(feedback)
    expect(await client.updateFeedback(ticket.id, { adminReply: ' 问题已修复 ', status: 'resolved' })).toEqual(saved)
    await client.listFeedback({ q: '  ' })
    expect(calls).toMatchObject([
      { path: '/api/v1/admin/feedback?status=in_progress&category=bug&q=%E5%90%8C%E6%AD%A5+%26+AI&page=2&pageSize=8', method: 'GET' },
      { path: `/api/v1/admin/feedback/${ticket.id}`, method: 'PATCH', body: { status: 'resolved', adminReply: '问题已修复' } },
      { path: '/api/v1/admin/feedback', method: 'GET' }
    ])
    expect(calls.every(call => call.token === 'Bearer original-access')).toBe(true)
  })

  it('lists, publishes, targets and recalls notifications', async () => {
    const broadcast: AdminCreateNotificationInput = {
      scope: 'broadcast', kind: 'release', title: '发布新版', body: '立即更新', actionType: 'open_url',
      actionPayload: 'https://example.org/update', expiresInDays: 7
    }
    const direct: AdminCreateNotificationInput = {
      scope: 'user', targetUserId: target.id, kind: 'system', title: '专属提醒', body: '您好', actionType: 'none'
    }
    const { client, calls } = await login(notifications, { ...notification, ...broadcast }, { ...personal, ...direct }, personal)
    expect(await client.listNotifications({ scope: 'user', status: 'active', page: 1, pageSize: 10 })).toEqual(notifications)
    expect(await client.createNotification(broadcast)).toMatchObject({ title: broadcast.title })
    expect(await client.createNotification(direct)).toMatchObject({ targetUserId: target.id })
    expect(await client.recallNotification(personal.id)).toEqual(personal)
    expect(calls).toMatchObject([
      { path: '/api/v1/admin/notifications?scope=user&status=active&page=1&pageSize=10', method: 'GET' },
      { path: '/api/v1/admin/notifications', method: 'POST', body: broadcast },
      { path: '/api/v1/admin/notifications', method: 'POST', body: direct },
      { path: `/api/v1/admin/notifications/${personal.id}/recall`, method: 'POST', body: undefined }
    ])
    expect(calls.every(call => call.token === 'Bearer original-access')).toBe(true)
  })

  it('rejects invalid dates, counters, tickets and responses at the JSON boundary', async () => {
    const { client } = await login(
      { ...updates, policy: { ...updates.policy, syncedAt: 'today' } }, { ...updates, clientVersions: [{ devices: -1 }] },
      { ...updates, availableReleases: [null] }, { removedFiles: -1, reclaimedBytes: 2 },
      { ...feedback, openCount: -1 }, { ...ticket, status: 'invalid' },
      { ...notifications, items: [{ ...notification, readCount: '1' }] }, { ...notification, id: 'bad' }, { status: 'recalled' }
    )
    const invalid = '数据格式异常'
    await expect(client.getUpdatesStatus()).rejects.toThrow(invalid)
    await expect(client.syncUpdates()).rejects.toThrow(invalid)
    await expect(client.updateUpdatesPolicy({ paused: false })).rejects.toThrow(invalid)
    await expect(client.clearUpdatesCache()).rejects.toThrow(invalid)
    await expect(client.listFeedback()).rejects.toThrow(invalid)
    await expect(client.updateFeedback(ticket.id, { status: 'open' })).rejects.toThrow(invalid)
    await expect(client.listNotifications()).rejects.toThrow(invalid)
    await expect(client.createNotification({
      scope: 'broadcast', kind: 'announcement', title: '通知', body: '正文', actionType: 'none'
    })).rejects.toThrow(invalid)
    await expect(client.recallNotification(notification.id)).rejects.toThrow(invalid)
  })

  it('checks governance, feedback and notification inputs before making any request', async () => {
    const { client, calls } = await login()
    await expect(client.updateFeedback(ticket.id, {})).rejects.toThrow('至少修改状态')
    await expect(client.updateFeedback(ticket.id, { adminReply: '字'.repeat(5001) })).rejects.toThrow()
    await expect(client.updateUpdatesPolicy({ pinnedTag: '../1.0.0' })).rejects.toThrow('版本号')
    await expect(client.updateUpdatesPolicy({ minRequiredVersion: 'v2' })).rejects.toThrow('版本号')
    const input: AdminCreateNotificationInput = { scope: 'user', kind: 'announcement', title: '消息', body: '正文', actionType: 'none' }
    await expect(client.createNotification(input)).rejects.toThrow('目标用户')
    for (const link of ['javascript:alert(1)', 'https://', null]) {
      await expect(client.createNotification({
        ...input, scope: 'broadcast', actionType: 'open_url', actionPayload: link
      })).rejects.toThrow('HTTP(S)')
    }
    await expect(client.createNotification({ ...input, scope: 'broadcast', expiresInDays: 0 })).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  it('uses shared bearer renewal for a screenshot and never puts tokens in its URL', async () => {
    const renewed = { ...session, accessToken: 'rotated-access', refreshToken: 'rotated-refresh' }
    const { client, calls } = await login(denied(), renewed, png(), denied(403))
    const url = await client.fetchAttachmentBlobUrl(attachmentUrl)
    try {
      expect(url).toMatch(/^blob:/)
      const image = await fetch(url)
      expect(image.headers.get('Content-Type')).toBe('image/png')
      expect((await image.blob()).size).toBe(4)
    } finally {
      URL.revokeObjectURL(url)
    }
    await expect(client.listFeedback()).rejects.toMatchObject({ status: 403 })
    expect(calls).toMatchObject([
      { path: attachmentUrl, token: 'Bearer original-access', method: 'GET' },
      { path: '/api/v1/auth/refresh', token: null, body: { refreshToken: session.refreshToken } },
      { path: attachmentUrl, token: 'Bearer rotated-access', method: 'GET' },
      { path: '/api/v1/admin/feedback', token: 'Bearer rotated-access' }
    ])
  })

  it('blocks foreign or malformed paths, oversized images and content masquerading as a screenshot', async () => {
    const { client, calls } = await login(
      new Response('<html>'), new Response('', { headers: { 'Content-Type': 'image/png' } }),
      new Response(new Uint8Array(MAX_FEEDBACK_IMAGE_BYTES + 1), { headers: { 'Content-Type': 'image/webp' } }),
      new Response('x', { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(MAX_FEEDBACK_IMAGE_BYTES + 1) } })
    )
    for (const path of [`https://example.org${attachmentUrl}`, '//example.org/image', '/api/v1/admin/config',
      `${attachmentUrl}?token=secret`, `${attachmentUrl}#foo`, `${attachmentUrl}/../x`, `${attachmentUrl}%2f..`]) {
      await expect(client.fetchAttachmentBlobUrl(path)).rejects.toThrow('地址无效')
    }
    expect(calls).toHaveLength(0)
    for (let i = 0; i < 4; i++) await expect(client.fetchAttachmentBlobUrl(attachmentUrl)).rejects.toThrow('截图格式或大小')
  })

  it('invalidates failed refreshes and ignores images arriving after logout', async () => {
    const failed = await login(denied(), denied())
    await expect(failed.client.listNotifications()).rejects.toMatchObject({ status: 401 })
    await expect(failed.client.getUpdatesStatus()).rejects.toMatchObject({ status: 401 })
    await expect(failed.client.fetchAttachmentBlobUrl(attachmentUrl)).rejects.toMatchObject({ status: 401 })
    expect(failed.calls).toHaveLength(2)
    const delayed = Promise.withResolvers<Response>()
    const { client } = await login(delayed.promise, { ok: true })
    const pending = client.fetchAttachmentBlobUrl(attachmentUrl)
    await client.logout()
    delayed.resolve(png())
    await expect(pending).rejects.toThrow('登录状态已更改')
  })
})

// Render the real pages and draft logic without portalling into a browser document.
const resource = vi.hoisted(() => vi.fn())
vi.mock('../../server/admin-ui/src/components/useRequest', async importOriginal => ({
  ...await importOriginal<object>(), useResource: resource
}))
vi.mock('../../server/admin-ui/src/components/Overlay', () => ({
  Overlay: ({ title, description, children }: { title: string; description?: string; children: ReactNode }) =>
    createElement('section', null, title, description, children)
}))
afterEach(() => { resource.mockReset(); vi.unstubAllGlobals() })

type Page = ComponentType<{ client: Client }>
const { FeedbackPage, FeedbackDrawer } = await vi.importActual<{
  FeedbackPage: Page
  FeedbackDrawer: ComponentType<{ client: Client; ticket: FeedbackTicket; saved: () => void; close: () => void }>
}>('../../server/admin-ui/src/pages/FeedbackPage')
const { NotificationsPage } = await vi.importActual<{ NotificationsPage: Page }>('../../server/admin-ui/src/pages/NotificationsPage')
const { UpdatesPage, policyPatch } = await vi.importActual<{
  UpdatesPage: Page
  policyPatch(policy: UpdatePolicy, draft: {
    paused: boolean; pinnedTag: string; minRequiredVersion: string; customNotes: string
  }): AdminUpdateGovernancePatch
}>('../../server/admin-ui/src/pages/UpdatesPage')
const { UserActions } = await vi.importActual<{
  UserActions: ComponentType<{ action: 'message'; row: typeof target; client: Client; close: () => void }>
}>('../../server/admin-ui/src/components/UserActions')
const { OpsAuditPage } = await vi.importActual<{ OpsAuditPage: Page }>('../../server/admin-ui/src/pages/OpsAuditPage')
const { formatAuditAction, formatAuditDetail } = await vi.importActual<{
  formatAuditAction(action: string): string
  formatAuditDetail(detail: string): string
}>('../../server/admin-ui/src/utils/audit')

function render(Page: Page, data: unknown, expected: string[]) {
  resource.mockReturnValueOnce({ data, error: '', loading: false })
  const html = renderToStaticMarkup(createElement(Page, { client: new AdminClient() }))
  for (const value of expected) expect(html).toContain(value)
  expect(html).not.toMatch(/NaN|undefined|Infinity|<script\b|on(?:click|load|error)=/i)
  return html
}

describe('v1.5 运营管理台', () => {
  it('groups all eight pages in the order used by the command palette', async () => {
    const { AdminShell } = await vi.importActual<{
      AdminShell: ComponentType<{ client: Client; identity: AuthSessionResponse; logout: () => Promise<void>; dark: boolean; toggleTheme: () => void }>
    }>('../../server/admin-ui/src/components/AdminShell')
    vi.stubGlobal('location', { host: 'admin.example.org' })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    resource.mockReturnValue({ data: null, loading: true, error: '' })
    const html = renderToStaticMarkup(createElement(AdminShell, {
      client: new AdminClient(), identity: session, dark: false, logout: vi.fn(), toggleTheme: vi.fn()
    }))
    const labels = ['运营概览', '总览仪表盘', '用户与配额', '问题反馈', '消息通知', '系统配置', 'AI 与模型', '版本与更新', '注册与邀请', '运维与审计']
    const positions = labels.map(label => html.indexOf(`aria-label="${label}"`))
    expect(positions.every(position => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
  })

  it('renders triage controls, open count, all statuses, optional diagnostics and escaped content', () => {
    const html = render(FeedbackPage, feedback, [
      '问题反馈', '刷新', '未处理 8', '全部', '待处理', '处理中', '已解决', '已关闭', '全部类型', 'Bug', '建议', '体验', '其他',
      '搜索反馈', '同步时卡住 &lt;script&gt;', '小林', target.email, '1.4.2', '1 个附件', '提交时间', 'badge accent'
    ])
    expect(html).not.toContain(attachmentUrl)
    const details = renderToStaticMarkup(createElement(FeedbackDrawer, {
      client: new AdminClient(), ticket, saved: vi.fn(), close: vi.fn()
    }))
    for (const text of ['反馈详情', ticket.description, target.email, 'macOS 15 (arm64)', '反馈截图', '处理状态', '站长回复', '保存并通知用户']) {
      expect(details).toContain(text)
    }
    expect(details).not.toMatch(/<script|original-access|attachments\/|NaN|undefined/)
    render(FeedbackPage, { ...feedback, items: [{ ...ticket, status: 'resolved', userDisplayName: undefined, clientVersion: null }] },
      ['未设置昵称', '已解决', 'badge success'])
    render(FeedbackPage, { items: [], openCount: 0, total: 0 }, ['未处理 0', '暂无问题反馈'])
  })

  it('distinguishes broadcast, private, expired and recalled rows, showing recall only while active', () => {
    const html = render(NotificationsPage, notifications, [
      '消息通知', '发布全站公告', '标题', '通知类型', '公告', '版本更新', '维护提醒', '内容正文', '点击动作', '无动作',
      '打开更新检查', '打开 AI 设置', '打开外部链接', '有效期', '永久', '7 天', '30 天', '90 天',
      '历史通知与已读统计', '全站公告', '定向消息', notification.title, notification.body, target.email,
      '反馈回复', '已读人数', '42 人', '生效中', '已撤回', '发布时间', '撤回「新功能上线」'
    ])
    expect(html).not.toContain('撤回「回复工单」')
    const expired = render(NotificationsPage, { items: [{ ...notification, expiresAt: 1 }], total: 1 }, ['已过期'])
    expect(expired).not.toContain('撤回「')
    render(NotificationsPage, { items: [], total: 0 }, ['暂无通知记录'])
    const form = renderToStaticMarkup(createElement(UserActions, {
      action: 'message', row: target, client: new AdminClient(), close: vi.fn()
    }))
    expect(form).toContain('发送站内信')
    expect(form).toContain(target.email)
    expect(form).not.toMatch(/全站公告|undefined/)
  })

  it('shows release details, cache totals and labels for both device counts even with zero devices', () => {
    render(UpdatesPage, updates, [
      '版本与更新', '立即同步 GitHub', updates.feedUrl, '复制加速 Feed 地址', release.tag, '正常推送', '发布详情',
      release.name, release.notes, 'latest-mac.yml', '发布治理策略', '暂停对外推送更新', '版本选择', '自动跟随最新正式版',
      'v1.4.2', '最低强制/建议版本', '自定义中文更新公告', '保存发布策略', '客户端版本分布', '近 7 日活跃',
      '1.5.0：20 台设备，近 7 日活跃 12 台', 'width="60%"', '1.4.2：5 台设备，近 7 日活跃 0 台',
      '本地缓存', '1 MB', '3 个缓存文件', '清理更新缓存'
    ])
    render(UpdatesPage, { ...updates, policy: { ...updates.policy, pinnedTag: 'v1.3.0' }, activeRelease: null,
      clientVersions: [{ version: '未知版本', devices: 0, active7d: 0 }] },
    ['已锁定旧版', '锁定版本不可用', '不在当前发布列表中', '未知版本', 'width="0%"'])
    render(UpdatesPage, {
      ...updates, policy: { ...updates.policy, paused: true, latestVersion: null, syncedAt: null },
      activeRelease: null, availableReleases: [], cacheFilesCount: 0, cacheBytes: 0, clientVersions: []
    }, ['已暂停', '暂无发布版本', '尚未同步', '暂无客户端版本数据', '0 B'])
  })

  it('only changes edited governance fields and clears optional values with explicit nulls', () => {
    const draft = { paused: false, pinnedTag: 'v1.4.2', minRequiredVersion: '1.3.1', customNotes: '已有说明' }
    const policy = { ...updates.policy, ...draft }
    expect(policyPatch(policy, draft)).toEqual({})
    expect(policyPatch(policy, { ...draft, paused: true })).toEqual({ paused: true })
    expect(policyPatch(policy, { ...draft, pinnedTag: '', minRequiredVersion: ' ', customNotes: '' })).toEqual({
      pinnedTag: null, minRequiredVersion: null, customNotes: null
    })
  })

  it('localizes ambiguous audit values according to their field', () => {
    expect(formatAuditDetail('{"status":"open","registrationMode":"open"}')).toBe('状态 待处理 · 注册模式 公开开放注册')
    expect(formatAuditDetail('{"status":"closed","role":"user","scope":"user","kind":"feedback_reply"}'))
      .toBe('状态 已关闭 · 角色 用户 · 通知范围 定向消息 · 通知类型 反馈回复')
  })

  it('translates all five audit actions while preserving raw identifiers and credential redaction', async () => {
    const labels = {
      'updates.policy': '更新发布策略', 'updates.cache_clear': '清理更新缓存', 'feedback.update': '处理用户反馈',
      'notification.create': '发布站内通知', 'notification.recall': '撤回站内通知'
    }
    const entries = Object.entries(labels).map(([action, label], i) => {
      expect(formatAuditAction(action)).toBe(label)
      return { action, id: String(i), detail: JSON.stringify({ token: 'secret-token', adminReply: 'private-reply' }),
        actorEmail: session.user.email, targetType: 'feedback', targetId: ticket.id, createdAt: 1 }
    })
    expect(formatAuditAction('other.event')).toBe('other.event')
    const { client } = await login(entries)
    const data = await client.getAudit()
    expect(data.map(item => item.action)).toEqual(Object.keys(labels))
    expect(render(OpsAuditPage, data, Object.values(labels))).not.toMatch(/secret-token|private-reply/)
  })
})
