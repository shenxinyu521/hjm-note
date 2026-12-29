import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser, type Page } from '@playwright/test'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
import {
  MAX_FEEDBACK_IMAGE_BYTES, type CommunityApi, type FeedbackTicket, type NotificationInboxResponse,
  type NotificationItem, type PickedFeedbackImage
} from '../../src/shared/contracts/community'
import { uuidv7 } from '../../src/shared/ids'

// Same in-memory Vite + Chromium harness as v14AgentWorkbenchUi. The unit project
// has neither a DOM emulator nor JSX enabled, and the renderer runs in Chromium.
const entry = `
import { createElement as h, createRef, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Command } from 'cmdk'
import '/src/renderer/styles/globals.css'
import {
  CommunityCommands, FeedbackModal, NotificationBell, UpdatePolicyBanner, UpdateSourceSetting
} from '/src/renderer/features/community/index.ts'

const root = createRoot(document.getElementById('root'))
const api = new Proxy({}, { get: (_, method) => (...args) => communityRequest(method, args) })
const bellRef = createRef()
const state = { signedIn: true, open: false, value: 'cloud' }
function render(patch) {
  Object.assign(state, patch)
  const props = { ...state, api: state.noApi ? undefined : api }
  const open = tab => render({ open: true, initialTab: tab })
  const palette = state.palette && h(Command, null, h(Command.List, null, h(CommunityCommands, {
    signedIn: state.signedIn, bellRef, onDismiss: () => render({ palette: false }),
    onOpenFeedback: open, onOpenUpdates: () => report('updates')
  })))
  root.render(h(StrictMode, null,
    h('button', { onClick: () => open('submit') }, '打开反馈'),
    state.bell && h(NotificationBell, { ...props, ref: bellRef, onAction: action => report('action', action) }),
    h(FeedbackModal, { ...props, onOpenChange: open => render({ open }), onOpenCloudLogin: () => report('login') }),
    state.source && h(UpdateSourceSetting, { value: state.value, disabled: state.disabled,
      onChange: value => { report('change', value); render({ value }) } }),
    state.update && h(UpdatePolicyBanner, { update: state.update }),
    palette))
}
function files(kind, inputs) {
  const data = new DataTransfer()
  for (const { name, type, size, base64 } of inputs) {
    const bytes = base64 ? Uint8Array.from(atob(base64), c => c.charCodeAt(0)) : new Uint8Array(size)
    data.items.add(new File([bytes], name, { type }))
  }
  const init = { bubbles: true, cancelable: true }
  const event = kind === 'paste' ? new ClipboardEvent(kind, { ...init, clipboardData: data })
    : new DragEvent(kind, { ...init, dataTransfer: data })
  document.querySelector('[role="dialog"]').dispatchEvent(event)
  return event.defaultPrevented
}
globalThis.communityUI = {
  render, files, focus: () => window.dispatchEvent(new Event('focus')),
  submitTwice: () => { const form = document.querySelector('form'); form.requestSubmit(); form.requestSubmit() }
}
`

interface TestFile { name: string; type: string; size?: number; base64?: string }
declare global {
  var communityUI: {
    render(patch: object): void
    focus(): void
    files(kind: 'paste' | 'drop', files: TestFile[]): boolean
    submitTwice(): void
  }
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const picked: PickedFeedbackImage = { filename: '窗口.png', mimeType: 'image/png', sizeBytes: 68, dataBase64: png }
const diagnostics = { appVersion: '1.5.0', platform: 'darwin', arch: 'arm64', osRelease: '25.0' }
const now = Date.now()
function ticket(patch: Partial<FeedbackTicket> = {}): FeedbackTicket {
  return {
    id: uuidv7(), userId: uuidv7(), title: '导出笔记', description: '希望导出时保留目录结构。', status: 'open',
    category: 'feature', attachments: [], clientVersion: null, osInfo: null, adminReply: null, repliedAt: null,
    createdAt: now, updatedAt: now, ...patch
  }
}
function message(patch: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: uuidv7(), scope: 'broadcast', kind: 'announcement', title: '本周维护安排', body: '预计维护十分钟',
    actionType: 'none', actionPayload: null, read: false, readAt: null, createdAt: now, expiresAt: null, ...patch
  }
}

let browser: Browser
let page: Page
let script = ''
let css = ''
const errors: string[] = []
const report = vi.fn()
beforeAll(async () => {
  const input = 'community-ui-entry'
  const result = await build({
    configFile: false, logLevel: 'error', root: import.meta.dirname + '/../..',
    plugins: [react(), tailwindcss(), { name: input,
      resolveId: id => id.endsWith(input) ? id : null, load: id => id.endsWith(input) ? entry : null }],
    define: { 'process.env.NODE_ENV': '"development"' },
    build: { write: false, lib: { entry: input, formats: ['iife'], name: 'CommunityFixture' } }
  })
  for (const item of (Array.isArray(result) ? result : [result]).flatMap(r => 'output' in r ? r.output : [])) {
    if (item.type === 'chunk' && item.isEntry) script = item.code
    if (item.type === 'asset' && item.fileName.endsWith('.css')) css += item.source
  }
  expect(css).toContain('.cm-dialog')
  expect(script).not.toBe('')
  browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
}, 30_000)

afterAll(async () => { await browser?.close() }, 30_000)
afterEach(async () => {
  await page?.close()
  report.mockClear()
  expect(errors.splice(0)).toEqual([])
})

const render = (patch: object) => page.evaluate(value => communityUI.render(value), patch)
const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
const radio = (name: string) => page.getByRole('radio', { name })
const tab = (name: string) => page.getByRole('tab', { name })
const title = () => page.getByRole('textbox', { name: '标题' })
const description = () => page.getByRole('textbox', { name: '详细描述' })
const addFiles = (kind: 'paste' | 'drop', files: TestFile[]) =>
  page.evaluate(({ kind, files }) => communityUI.files(kind, files), { kind, files })

async function mount(patch: object, overrides: Partial<CommunityApi> = {}, reducedMotion: 'reduce' | 'no-preference' = 'reduce') {
  const api = {
    listNotifications: vi.fn<CommunityApi['listNotifications']>(async () => ({ items: [], unreadCount: 0 })),
    markNotificationRead: vi.fn<CommunityApi['markNotificationRead']>(async () => ({ ok: true })),
    markAllNotificationsRead: vi.fn<CommunityApi['markAllNotificationsRead']>(async () => ({ ok: true, markedCount: 1 })),
    listMyFeedback: vi.fn<CommunityApi['listMyFeedback']>(async () => ({ items: [] })),
    submitFeedback: vi.fn<CommunityApi['submitFeedback']>(async input => ticket({
      title: input.title, category: input.category, description: input.description
    })),
    pickFeedbackImages: vi.fn<CommunityApi['pickFeedbackImages']>(async () => [picked]),
    getFeedbackAttachmentDataUrl: vi.fn<CommunityApi['getFeedbackAttachmentDataUrl']>(async () => 'data:image/png;base64,' + png),
    getDiagnostics: vi.fn<CommunityApi['getDiagnostics']>(async () => diagnostics)
  } satisfies CommunityApi
  page = await browser.newPage({ reducedMotion, viewport: { width: 1000, height: 800 } })
  page.setDefaultTimeout(4000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.text().startsWith('You have Reduced Motion enabled on your device.')) return
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text().slice(0, 300))
  })
  await page.exposeFunction('communityRequest', (method: keyof CommunityApi, args: unknown[]) =>
    Reflect.apply(overrides[method] ?? api[method], undefined, args))
  await page.exposeFunction('report', report)
  await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>')
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: script })
  await render(patch)
  await page.getByText('打开反馈').waitFor({ state: 'attached' })
  return api
}

describe('NotificationBell', () => {
  it('stays absent without a session or API, then reads and opens personal and broadcast messages', async () => {
    const reply = message({ scope: 'user', kind: 'feedback_reply', title: '站长已回复', body: '请在我的反馈中查看',
      actionType: 'open_feedback', actionPayload: uuidv7(), createdAt: Date.now() - 180_000 })
    const listNotifications = vi.fn(async () => ({ items: [reply, message()], unreadCount: 2 }))
    const api = await mount({ bell: true, signedIn: false }, { listNotifications })
    expect(await button(/消息通知/).count()).toBe(0)
    await render({ signedIn: true, noApi: true })
    expect(await button(/消息通知/).count()).toBe(0)
    expect(listNotifications).not.toHaveBeenCalled()
    await render({ noApi: false })
    const trigger = button('消息通知（2 条未读）')
    await trigger.waitFor()
    expect(await trigger.textContent()).toBe('2')
    await trigger.click()
    const inbox = page.getByRole('dialog', { name: '消息通知' })
    await inbox.getByText('反馈回复').waitFor()
    expect(await inbox.innerText()).toContain('3 分钟前')
    expect(await inbox.innerText()).toContain('公告')
    await button(/站长已回复/).click()
    await expect.poll(() => report.mock.calls).toContainEqual(['action', { type: 'open_feedback', payload: reply.actionPayload }])
    expect(api.markNotificationRead).toHaveBeenCalledWith(reply.id)
    await inbox.waitFor({ state: 'detached' })
    await button('消息通知（1 条未读）').click()
    await button('全部已读').click()
    await button('消息通知').waitFor()
    expect(api.markAllNotificationsRead).toHaveBeenCalledOnce()
    expect(await page.locator('.cm-badge').count()).toBe(0)
    expect(await page.locator('.cm-dot').count()).toBe(0)
    await button(/本周维护安排/).click()
    expect(api.markNotificationRead).toHaveBeenCalledOnce()
    expect(await inbox.isVisible()).toBe(true)
    await page.keyboard.press('Escape')
    await inbox.waitFor({ state: 'detached' })
    await button('消息通知').click()
    await inbox.waitFor()
    await page.mouse.click(900, 680)
    await inbox.waitFor({ state: 'detached' })
  })

  it('caps the badge, preserves the last good response offline and ignores an older refresh', async () => {
    const list = vi.fn<CommunityApi['listNotifications']>(async () => ({ items: [message()], unreadCount: 125 }))
    await mount({ bell: true }, { listNotifications: list })
    const trigger = button('消息通知（125 条未读）')
    expect(await trigger.textContent()).toBe('99+')
    await trigger.click()
    const refresh = button('刷新消息')
    await refresh.waitFor()
    list.mockClear().mockRejectedValueOnce(new Error('离线'))
    await page.evaluate(() => communityUI.focus())
    await expect.poll(() => list.mock.calls.length).toBe(1)
    await expect.poll(() => refresh.getAttribute('aria-busy')).toBe('false')
    expect(await trigger.isVisible()).toBe(true)
    expect(await page.getByRole('alert').count()).toBe(0)
    const slow = Promise.withResolvers<NotificationInboxResponse>()
    list.mockImplementationOnce(() => slow.promise).mockResolvedValueOnce({ items: [], unreadCount: 0 })
    await render({ refreshToken: 1 })
    await expect.poll(() => list.mock.calls.length).toBe(2)
    await refresh.click()
    await page.getByText('暂无新消息，全站公告与反馈回复会第一时间出现在这里').waitFor()
    slow.resolve({ items: [message()], unreadCount: 99 })
    await page.keyboard.press('Escape')
    await button('消息通知').click()
    await page.getByText(/暂无新消息/).waitFor()
  })

  it('restores the whole unread count when a bulk read fails and ignores a late pre-read snapshot', async () => {
    const item = message({ title: '额度已到账', kind: 'billing', scope: 'user' })
    const listNotifications = vi.fn<CommunityApi['listNotifications']>(async () => ({ items: [item], unreadCount: 4 }))
    const bulk = Promise.withResolvers<{ ok: true; markedCount: number }>()
    const api = await mount({ bell: true }, { listNotifications, markAllNotificationsRead: () => bulk.promise })
    await button('消息通知（4 条未读）').click()
    await button('全部已读').click()
    await button('消息通知').waitFor()
    bulk.reject(new Error('offline'))
    await button('消息通知（4 条未读）').waitFor()
    const pending = Promise.withResolvers<NotificationInboxResponse>()
    listNotifications.mockImplementationOnce(() => pending.promise)
    await button('刷新消息').click()
    await expect.poll(() => button('刷新消息').getAttribute('aria-busy')).toBe('true')
    await button(/额度已到账/).click()
    await expect.poll(() => button('刷新消息').getAttribute('aria-busy')).toBe('false')
    expect(api.markNotificationRead).toHaveBeenCalledWith(item.id)
    pending.resolve({ items: [item], unreadCount: 4 })
    await page.keyboard.press('Escape')
    await button('消息通知（3 条未读）').click()
    await button(/额度已到账/).click()
    expect(api.markNotificationRead).toHaveBeenCalledOnce()
  })

  it('reads optimistically and rolls back a rejected read without reporting a navigation', async () => {
    const pending = Promise.withResolvers<{ ok: true }>()
    await mount({ bell: true }, {
      listNotifications: async () => ({ items: [message()], unreadCount: 1 }),
      markNotificationRead: () => pending.promise
    })
    await button('消息通知（1 条未读）').click()
    await button(/本周维护安排/).click()
    await button('消息通知').waitFor()
    pending.reject(new Error('离线'))
    await button('消息通知（1 条未读）').waitFor()
    expect(report).not.toHaveBeenCalled()
    await render({ signedIn: false })
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    expect(await button(/消息通知/).count()).toBe(0)
  })
})

describe('FeedbackModal', () => {
  it('guides local users to sign in without making requests and restores focus on Escape', async () => {
    const api = await mount({ signedIn: false })
    await button('打开反馈').click()
    await button('登录 HJM·Cloud').click()
    await expect.poll(() => report.mock.calls).toEqual([['login']])
    expect(api.listMyFeedback).not.toHaveBeenCalled()
    expect(api.getDiagnostics).not.toHaveBeenCalled()
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    await page.locator('button:focus', { hasText: '打开反馈' }).waitFor()
  })

  it('validates trimmed input, submits the chosen category and image once, and shows the created ticket immediately', async () => {
    const sent = Promise.withResolvers<FeedbackTicket>()
    const submitFeedback = vi.fn<CommunityApi['submitFeedback']>(() => sent.promise)
    const api = await mount({ open: true }, { submitFeedback })
    await page.getByText(/将附带：HJM·NOTE v1.5.0 · darwin 25.0 arm64（不含任何笔记内容）/).waitFor()
    expect(await page.getByRole('checkbox').isChecked()).toBe(true)
    expect((await page.getByRole('dialog').boundingBox())?.width).toBe(600)
    await title().fill('  一  ')
    await button('提交反馈').click()
    await page.getByText(/请填写 2 至 120/).waitFor()
    await title().fill(' 导出笔记 ')
    await description().fill('太短')
    await button('提交反馈').click()
    await page.getByText(/至少 5 字/).waitFor()
    expect(submitFeedback).not.toHaveBeenCalled()
    await description().fill(' 希望导出时保留目录结构。 ')
    await page.getByText('功能建议', { exact: true }).click()
    expect(await radio('功能建议').isChecked()).toBe(true)
    await button('添加截图').click()
    await button('移除截图 窗口.png').waitFor()
    expect(api.pickFeedbackImages).toHaveBeenCalledOnce()
    await page.evaluate(() => communityUI.submitTwice())
    await button('正在提交…').waitFor()
    expect(submitFeedback).toHaveBeenCalledExactlyOnceWith({
      title: '导出笔记', description: '希望导出时保留目录结构。', category: 'feature',
      includeDiagnostics: true, diagnostics,
      attachments: [{ filename: picked.filename, mimeType: picked.mimeType, dataBase64: png }]
    })
    sent.resolve(ticket())
    await page.getByText(/反馈已提交/).waitFor()
    expect(await tab('我的反馈').getAttribute('aria-selected')).toBe('true')
    await page.getByText('希望导出时保留目录结构。').waitFor()
    await page.getByText('待处理').waitFor()
    expect(api.listMyFeedback).toHaveBeenCalled()
    await tab('提交反馈').click()
    expect(await title().inputValue()).toBe('')
    expect(await description().inputValue()).toBe('')
    expect(await radio('Bug 反馈').isChecked()).toBe(true)
    expect(await button(/移除截图/).count()).toBe(0)
  })

  it('accepts paste and drop, enforces MIME, size and aggregate limits, and preserves a failed draft without diagnostics', async () => {
    const submitFeedback = vi.fn<CommunityApi['submitFeedback']>().mockRejectedValueOnce(new Error('暂时离线'))
      .mockResolvedValueOnce(ticket())
    await mount({ open: true }, { submitFeedback })
    await title().fill('导出笔记')
    await description().fill('希望导出时保留目录结构。')
    await page.getByText('附带脱敏环境信息', { exact: true }).click()
    expect(await page.getByRole('checkbox').isChecked()).toBe(false)
    expect(await addFiles('paste', [{ name: 'a.gif', type: 'image/gif', size: 5 }])).toBe(true)
    await page.getByText(/仅支持 PNG/).waitFor()
    await addFiles('drop', [{ name: 'large.png', type: 'image/png', size: MAX_FEEDBACK_IMAGE_BYTES + 1 }])
    await page.getByText(/单张截图不能超过 5 MB/).waitFor()
    const file = (name: string) => ({ name, type: 'image/png', base64: png })
    await addFiles('paste', [file('粘贴.png')])
    await button('移除截图 粘贴.png').waitFor()
    expect(await addFiles('drop', [file('拖入.png'), file('其余.png')])).toBe(true)
    await button('移除截图 拖入.png').waitFor()
    await addFiles('paste', [file('多余.png')])
    await page.getByText(/最多添加 3 张/).waitFor()
    expect(await button(/移除截图/).count()).toBe(3)
    await button('移除截图 其余.png').click()
    await tab('我的反馈').click()
    await page.getByText(/还没有反馈记录/).waitFor()
    await tab('我的反馈').press('ArrowLeft')
    expect(await title().inputValue()).toBe('导出笔记')
    await description().press('Meta+Enter')
    await page.getByText('暂时离线').waitFor()
    expect(submitFeedback.mock.calls[0]?.[0]).toEqual({
      title: '导出笔记', description: '希望导出时保留目录结构。', category: 'bug', includeDiagnostics: false,
      attachments: ['粘贴.png', '拖入.png'].map(filename => ({ filename, mimeType: 'image/png', dataBase64: png }))
    })
    expect(await button(/移除截图/).count()).toBe(2)
    await button('提交反馈').click()
    await page.getByText(/反馈已提交/).waitFor()
    expect(submitFeedback).toHaveBeenCalledTimes(2)
  })

  it('excludes diagnostics on failure, rejects an oversized native selection and respects keyboard input', async () => {
    const api = await mount({ open: true }, {
      getDiagnostics: async () => { throw new Error('unavailable') },
      pickFeedbackImages: async () => [{ ...picked, sizeBytes: MAX_FEEDBACK_IMAGE_BYTES + 1 }]
    })
    await page.setViewportSize({ width: 420, height: 520 })
    await page.getByText(/本次不会附带/).waitFor()
    const check = page.getByRole('checkbox')
    expect(await check.isDisabled()).toBe(true)
    expect(await check.isChecked()).toBe(false)
    await button('添加截图').click()
    await page.getByText(/单张截图不能超过 5 MB/).waitFor()
    expect(await page.getByRole('img').count()).toBe(0)
    await tab('提交反馈').press('End')
    await page.getByText(/还没有反馈记录/).waitFor()
    await tab('我的反馈').press('Home')
    await radio('Bug 反馈').press('ArrowRight')
    await title().fill('扩展功能')
    await description().fill('请支持导出目录。')
    await description().dispatchEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true, bubbles: true })
    expect(api.submitFeedback).not.toHaveBeenCalled()
    await description().press('Control+Enter')
    await page.getByText(/反馈已提交/).waitFor()
    expect(api.submitFeedback).toHaveBeenCalledExactlyOnceWith({
      title: '扩展功能', category: 'feature', description: '请支持导出目录。', includeDiagnostics: false, attachments: []
    })
    expect(await page.getByRole('dialog').boundingBox()).toMatchObject({ width: 388 })
  })

  it('can retry the history and a missing preview, and scrolls a changed focus target into view', async () => {
    const attachment = { id: uuidv7(), filename: '问题.png', mimeType: 'image/png' as const,
      sizeBytes: 68, url: 'https://invalid.example/private-preview' }
    const target = ticket({ title: '较早的反馈', category: 'other', status: 'closed', attachments: [attachment],
      adminReply: '请再试一次。', repliedAt: now })
    const items = [...Array.from({ length: 10 }, (_, i) => ticket({ title: '反馈记录 ' + i })), target]
    let online = false
    let available = false
    const getFeedbackAttachmentDataUrl = vi.fn(async () => available ? 'data:image/png;base64,' + png : null)
    await mount({ open: true, initialTab: 'history' }, {
      listMyFeedback: async () => {
        if (!online) throw new Error('offline')
        return { items }
      },
      getFeedbackAttachmentDataUrl
    })
    await page.getByText(/暂时无法加载反馈记录/).waitFor()
    online = true
    await button('重试').click()
    await button(/较早的反馈/).waitFor()
    expect(getFeedbackAttachmentDataUrl).not.toHaveBeenCalled()
    await render({ focusTicketId: target.id })
    const retry = button('重新加载截图 问题.png')
    await retry.waitFor()
    expect(await page.getByRole('img').count()).toBe(0)
    const reply = await page.getByText('请再试一次。').boundingBox()
    const dialog = await page.getByRole('dialog').boundingBox()
    expect(reply!.y + reply!.height).toBeLessThanOrEqual(dialog!.y + dialog!.height)
    available = true
    await retry.click()
    await page.getByRole('img', { name: attachment.filename }).waitFor()
    await render({ focusTicketId: items[0]!.id })
    await expect.poll(() => button(/反馈记录 0/).getAttribute('aria-expanded')).toBe('true')
    await page.getByText('站长回复').waitFor({ state: 'detached' })
  })

  it('deep-links to a ticket and fetches previews only as their tickets are expanded', async () => {
    const attachment = { id: uuidv7(), filename: '现象.png', mimeType: 'image/png' as const,
      sizeBytes: 68, url: 'https://invalid.example/screenshot' }
    const other = ticket({ title: '格式改进', status: 'in_progress', attachments: [{ ...attachment, id: uuidv7() }] })
    const target = ticket({ title: '无法导出图片', category: 'bug', status: 'resolved', adminReply: '已修复，请更新后再试。',
      repliedAt: now, attachments: [attachment] })
    const api = await mount({ open: true, focusTicketId: target.id }, { listMyFeedback: async () => ({ items: [other, target] }) })
    await page.getByText('站长回复').waitFor()
    expect(await page.getByText('已修复，请更新后再试。').isVisible()).toBe(true)
    expect(await tab('我的反馈').getAttribute('aria-selected')).toBe('true')
    expect(await button(/无法导出图片/).getAttribute('aria-expanded')).toBe('true')
    expect(await button(/格式改进/).getAttribute('aria-expanded')).toBe('false')
    expect(await page.getByRole('img', { name: '现象.png' }).getAttribute('src')).toBe('data:image/png;base64,' + png)
    expect(api.getFeedbackAttachmentDataUrl).toHaveBeenCalledWith(attachment.id)
    expect(api.getFeedbackAttachmentDataUrl).not.toHaveBeenCalledWith(other.attachments[0]!.id)
    expect(api.getDiagnostics).not.toHaveBeenCalled()
    await button('放大截图 现象.png').click()
    await button('缩小截图 现象.png').waitFor()
    await button(/格式改进/).click()
    await expect.poll(() => api.getFeedbackAttachmentDataUrl.mock.calls).toContainEqual([other.attachments[0]!.id])
    await page.getByText('站长回复').waitFor({ state: 'detached' })
  })
})

describe('UpdateSourceSetting and integration exports', () => {
  it('selects either source by mouse or keyboard, honours disabled and presents the supplied update policy', async () => {
    await mount({ source: true, update: { status: 'up_to_date' } }, {}, 'no-preference')
    const cloud = '官方加速通道（推荐）'
    const github = 'GitHub Releases（备用）'
    expect(await radio(cloud).isChecked()).toBe(true)
    await button('打开反馈').focus()
    await page.keyboard.press('Tab')
    expect(await page.locator('input:focus').getAttribute('aria-label')).toBe(cloud)
    await page.keyboard.press('Tab')
    expect(await page.locator('.cm-choice:focus').count()).toBe(0)
    expect(await page.locator('.cm-policy').count()).toBe(0)
    await page.getByText(github, { exact: true }).click()
    await expect.poll(() => radio(github).isChecked()).toBe(true)
    await radio(github).press('ArrowLeft')
    await expect.poll(() => report.mock.calls).toEqual([['change', 'github'], ['change', 'cloud']])
    await render({ disabled: true, update: { status: 'available', availableVersion: '1.5.2' } })
    await page.getByText('建议更新').waitFor()
    expect(await radio(cloud).isDisabled()).toBe(true)
    expect(await radio(github).isDisabled()).toBe(true)
    // A pointer can still land on the label surrounding a disabled radio.
    await page.getByText(github, { exact: true }).click({ force: true })
    expect(await radio(cloud).isChecked()).toBe(true)
    expect(report).toHaveBeenCalledTimes(2)
    await render({ update: { status: 'available', mandatory: true, minRequiredVersion: 'v1.5.1', customNotes: '请及时升级' } })
    const banner = page.getByRole('alert')
    await banner.waitFor()
    expect(await banner.innerText()).toContain('必须更新')
    expect(await banner.innerText()).toContain('请升级到 v1.5.1 或更高版本')
    expect(await banner.innerText()).toContain('请及时升级')
  })

  it('opens the inbox and feedback history from the embeddable command group', async () => {
    await mount({ palette: true, bell: true })
    await page.getByText('消息通知', { exact: true }).click()
    await page.getByRole('dialog', { name: '消息通知' }).waitFor()
    await page.keyboard.press('Escape')
    await render({ palette: true })
    await page.getByText('我的反馈', { exact: true }).click()
    await page.getByText(/还没有反馈记录/).waitFor()
    expect(await tab('我的反馈').getAttribute('aria-selected')).toBe('true')
  })
})
