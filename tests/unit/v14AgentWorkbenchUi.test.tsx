import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser, type Page } from '@playwright/test'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
import type {
  AgentApi, AgentExecutionResult, AgentMessage, AgentPlanProposal, AgentSessionDetail, AgentSkill, AgentStreamEvent,
  AgentWriteProposal
} from '../../src/shared/contracts/agent'
import { uuidv7 } from '../../src/shared/ids'

const { validateImages, triggerAt } = await vi.importActual<{
  validateImages(files: { type: string; size: number }[], count: number): string | null
  triggerAt(text: string, end: number): { kind: string; start: number; end: number; query: string } | null
}>('../../src/renderer/features/ai/agent/composerModel')

describe('Agent composer input', () => {
  it('validates the four accepted MIME types and enforces the per-image and total limits', () => {
    const files = ['png', 'jpeg', 'gif', 'webp'].map(type => ({ type: 'image/' + type, size: 4 * 1024 * 1024 }))
    expect(validateImages(files, 0)).toBeNull()
    expect(validateImages(files, 1)).toContain('4 张')
    expect(validateImages([{ type: 'image/png', size: 4 * 1024 * 1024 + 1 }], 0)).toContain('4 MB')
    expect(validateImages([{ type: 'image/svg+xml', size: 1 }], 0)).toContain('PNG')
    expect(validateImages([{ type: 'image/gif', size: 0 }], 0)).toContain('为空')
  })

  it('matches Chinese triggers at the caret without hijacking URLs or email addresses', () => {
    expect(triggerAt('对比@文档和', 5)).toEqual({ kind: '@', start: 2, end: 5, query: '文档' })
    expect(triggerAt('/周报', 3)?.kind).toBe('/')
    expect(triggerAt('foo@hjm', 7)).toBeNull()
    expect(triggerAt('https://hjm', 11)).toBeNull()
  })
})

// The Node composite project has no JSX transform or DOM emulator. Bundle the
// public renderer in memory and exercise its actual React handlers in Chromium.
const entry = `
import { createElement, createRef, StrictMode } from 'react'
import { Command } from 'cmdk'
import { createRoot } from 'react-dom/client'
import { AgentWorkbenchDrawer, AgentWorkbenchCommands } from '/src/renderer/features/ai/agent/index.ts'
import '/src/renderer/styles/globals.css'

const root = createRoot(document.getElementById('root'))
const listeners = new Set()
const workbenchRef = createRef()
const render = patch => {
  Object.assign(props, patch)
  const palette = props.palette && createElement(Command, null, createElement(Command.List, null,
    createElement(AgentWorkbenchCommands, {
      workbenchRef, onOpen: () => render({ open: true }), onDismiss: () => render({ palette: false }),
      onOpenSettings: props.onOpenSettings
    })))
  root.render(createElement(StrictMode, null, createElement(AgentWorkbenchDrawer, { ...props, ref: workbenchRef }), palette))
}
const props = {
  api: new Proxy({}, { get: (_, method) => (...args) => agentRequest(method, args) }),
  onStreamEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  onOpenChange(open) { render({ open }) },
  onConsumeHandoff(id) { report('handoff', id) },
  onOpenCitation(value) { report('citation', value) },
  onVaultMutated(value) { report('mutation', value) },
  onOpenEntity(value) { report('entity', value) },
  onOpenSettings() { report('settings') },
  onSelectModel(modelId) { report('model', modelId); render({ selectedModel: modelId }) },
  onSelectReasoningEffort(effort) { report('effort', effort); render({ selectedReasoningEffort: effort }) },
  onSaveAsDocument(title, markdown) { return report('save', { title, markdown }) }
}
globalThis.fixture = {
  render, emit: events => { for (const event of events) listeners.forEach(listener => listener(event)) },
  count: () => listeners.size, unmount: () => root.unmount()
}
`
const docId = uuidv7()
const folderId = uuidv7()
const databaseId = uuidv7()
const tagId = uuidv7()
const candidates = {
  documents: [{ id: docId, title: '设计评审', kind: 'document' }],
  folders: [{ id: folderId, title: '产品' }],
  databases: [{ id: databaseId, title: '排期' }],
  tags: [{ id: tagId, name: '待办' }],
  todayDailyKey: '2026-12-28'
}
const quota = { enabled: true, dailyLimit: 8, usedToday: 1, model: 'model',
  dailyTokenLimit: 10_000, usedTokensToday: 8_000, bonusTokens: 1_000 }
const initial = {
  open: true, vaultId: 'vault-A', aiEnabled: true, providerLabel: 'HJM·Cloud · deepseek-chat', quota, candidates,
  activeDoc: candidates.documents[0], activeFolder: candidates.folders[0]
}
const now = Date.now()
function assistant(patch: Partial<AgentMessage> = {}): AgentMessage {
  return { id: uuidv7(), sessionId: 'session-A', role: 'assistant', content: '', status: 'done',
    createdAt: now, updatedAt: now, ...patch }
}
function session(patch: Partial<AgentSessionDetail> = {}): AgentSessionDetail {
  return { id: 'session-A', title: '研究计划', mode: 'agent', status: 'idle',
    messageCount: 0, totalTokens: 0, hasPendingInterrupt: false, createdAt: now, updatedAt: now, messages: [], ...patch }
}
let browser: Browser
let page: Page
let script = ''
let styles = ''
const errors: string[] = []
const report = vi.fn()
beforeAll(async () => {
  const input = 'agent-test-entry'
  const result = await build({
    configFile: false, logLevel: 'error', root: fileURLToPath(new URL('../../', import.meta.url)),
    plugins: [react(), tailwindcss(), { name: input,
      resolveId: id => id.endsWith(input) ? id : null, load: id => id.endsWith(input) ? entry : null }],
    define: { 'process.env.NODE_ENV': '"development"' },
    build: { write: false, lib: { entry: input, formats: ['iife'], name: 'AgentFixture' } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(item => 'output' in item ? item.output : [])
  for (const item of outputs) {
    if (item.type === 'chunk' && item.isEntry) script = item.code
    if (item.type === 'asset' && item.fileName.endsWith('.css')) styles += item.source
  }
  expect(styles).toContain('.ag-drawer')
  expect(script).not.toBe('')
  browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
}, 30_000)
afterAll(async () => { await browser?.close() })
afterEach(async () => {
  await page?.close()
  report.mockClear()
  expect(errors.splice(0)).toEqual([])
})

interface Driver {
  render: (patch: object) => void
  emit: (events: AgentStreamEvent[]) => void
  unmount: () => void
  count: () => number
}
declare global { var fixture: Driver }

async function mount(sessions = [session()], overrides: Partial<AgentApi> = {}, patch: object = {}) {
  const api = {
    listSessions: vi.fn(async () => sessions),
    getSession: vi.fn(async (id: string) => sessions.find(item => item.id === id) ?? null),
    createSession: vi.fn<AgentApi['createSession']>(async data => session({ id: uuidv7(), title: '新会话', ...data })),
    renameSession: vi.fn(async (id: string, title: string) => session({ id, title })),
    deleteSession: vi.fn(async () => ({ ok: true as const })),
    listSkills: vi.fn(async () => []),
    saveSkill: vi.fn<AgentApi['saveSkill']>(async data => ({
      defaultMode: 'agent', description: '', ...data, builtin: false, id: data.id ?? uuidv7(),
      createdAt: now, updatedAt: now
    } satisfies AgentSkill)),
    deleteSkill: vi.fn(async () => ({ ok: true as const })),
    sendMessage: vi.fn<AgentApi['sendMessage']>(async ({ sessionId, runId }) =>
      ({ sessionId, runId, userMessageId: uuidv7(), assistantMessageId: uuidv7() })),
    abortRun: vi.fn(async () => ({ ok: true as const })),
    resumeInterrupt: vi.fn<AgentApi['resumeInterrupt']>(async ({ sessionId, runId }) => ({ sessionId, runId })),
    rollbackExecution: vi.fn(async () => ({ ok: true as const, restoredDocIds: [docId], removedIds: [] }))
  } satisfies Partial<AgentApi>
  page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1200, height: 900 } })
  page.setDefaultTimeout(6000)
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    // Motion deliberately announces the emulated OS preference once on startup.
    if (message.type() === 'warning' && message.text().startsWith('You have Reduced Motion enabled on your device.')) return
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text().slice(0, 250))
  })
  await page.exposeFunction('agentRequest', (method: keyof typeof api, args: unknown[]) =>
    Reflect.apply(overrides[method] ?? api[method], undefined, args))
  await page.exposeFunction('report', report)
  await page.setContent('<!doctype html><html lang="zh-CN"><body><div id="root"></div></body></html>')
  await page.addStyleTag({ content: styles })
  await page.addScriptTag({ content: script })
  await update({ ...initial, ...patch })
  if (!('open' in patch)) await page.locator('.ag-composer textarea:not([readonly])').waitFor()
  return api
}

const update = (patch: object) => page.evaluate(value => fixture.render(value), patch)
const emit = (...events: AgentStreamEvent[]) => page.evaluate(values => fixture.emit(values), events)
const button = (name: string) => page.getByRole('button', { name, exact: true })
const input = () => page.getByRole('textbox', { name: '给 Agent 的指令' })

describe('Agent workbench', () => {
  it('exposes functional cmdk actions and toggles the drawer from the keyboard independently of focus', async () => {
    const api = await mount([], {}, { open: false, palette: true })
    await page.getByText('新建 Plan 规划会话', { exact: true }).click()
    await expect.poll(() => api.createSession.mock.calls).toEqual([[{ mode: 'plan' }]])
    await expect.poll(() => button('Plan').getAttribute('aria-pressed')).toBe('true')
    await input().press('Escape')
    await page.getByTestId('agent-workbench-drawer').waitFor({ state: 'detached' })
    await update({ palette: true })
    await page.getByText('管理 Agent 技能', { exact: true }).click()
    await button('关闭技能管理').click()
    await update({ palette: true })
    await page.getByText('切换 Agent 工作台宽度', { exact: true }).click()
    await button('切换为标准抽屉').waitFor()
    await page.keyboard.press('Meta+Shift+KeyA')
    await input().waitFor({ state: 'detached' })
    await page.keyboard.press('Meta+Shift+KeyA')
    await input().waitFor()
    await button('AI 设置 · HJM·Cloud · deepseek-chat').click()
    await expect.poll(() => report.mock.calls).toContainEqual(['settings'])
  }, 15_000)

  it('loads, searches and switches persisted sessions, renames, confirms deletion and creates a session', async () => {
    const api = await mount([session(), session({ id: 'session-B', title: '产品周报', messageCount: 4,
      totalTokens: 2_000, hasPendingInterrupt: true, updatedAt: now - 1 })])
    const drawer = page.getByTestId('agent-workbench-drawer')
    expect((await drawer.boundingBox())?.width).toBe(440)
    await button('切换为宽屏工作台').click()
    await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(680)
    await button('切换为标准抽屉').click()
    await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(440)
    expect(await drawer.textContent()).toContain('余 3K tokens')
    await button('切换会话').click()
    await page.getByLabel('搜索会话').fill('周报')
    expect(await page.locator('.ag-session').count()).toBe(1)
    expect(await page.locator('.ag-session').textContent()).toContain('4 条 · 2K tokens')
    await page.getByRole('img', { name: '待审批' }).click()
    await expect.poll(() => api.getSession.mock.calls.at(-1)?.[0]).toBe('session-B')
    await button('切换会话').click()
    await button('重命名 产品周报').click()
    await page.getByLabel('会话名称').fill('本周回顾')
    await page.getByLabel('会话名称').press('Enter')
    await button('删除 本周回顾').click()
    expect(api.deleteSession).not.toHaveBeenCalled()
    await button('确认删除').click()
    await expect.poll(() => api.deleteSession.mock.calls).toEqual([['session-B']])
    await button('新建会话').click()
    await expect.poll(() => api.createSession.mock.calls.length).toBe(1)
    expect(api.renameSession).toHaveBeenCalledWith('session-B', '本周回顾')
  }, 15_000)
})


describe('Workbench input and stream', () => {
  it('keeps other context groups reachable even with thousands of documents', async () => {
    const documents = Array.from({ length: 3000 }, (_, i) => ({ id: uuidv7(), title: '项目资料 ' + i }))
    await mount([session()], {}, { candidates: { ...candidates, documents } })
    await input().fill('@')
    expect(await page.getByRole('option').count()).toBeLessThan(25)
    await page.getByRole('option', { name: '显示更多文档' }).click()
    await page.getByRole('option', { name: '项目资料 20', exact: true }).waitFor()
    await input().fill('@2999')
    await input().press('Enter')
    await button('移除 项目资料 2999').waitFor()
  }, 15_000)

  it('attaches grouped contexts at the caret, picks a built-in, and guards IME before send and stop', async () => {
    const api = await mount()
    await button('Plan').click()
    expect(await button('Plan').getAttribute('aria-pressed')).toBe('true')
    await button('Agent').click()
    await input().fill('参考@')
    for (const group of ['文档', '文件夹', '多维表', '标签', '今日日记']) {
      expect(await page.locator('.ag-group').allTextContents()).toContain(group)
    }
    await input().fill('参考@设评')
    await input().press('Enter')
    expect(await input().inputValue()).toBe('参考')
    await button('挂载上下文').click()
    await page.getByRole('option', { name: '产品' }).click()
    await button('移除 产品').click()
    await input().fill('/')
    expect(await page.getByRole('option').count()).toBe(7)
    await input().fill('/跨文')
    await input().press('Enter')
    expect(await input().inputValue()).toContain('对比分析表')
    expect(await button('Plan').getAttribute('aria-pressed')).toBe('true')
    await input().dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
    await input().dispatchEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })
    await input().press('Shift+Enter')
    expect(api.sendMessage).not.toHaveBeenCalled()
    await input().press('Enter')
    await button('停止').waitFor()
    expect(api.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'plan', skillId: 'builtin-cross-compare', activeDocId: docId, activeFolderId: folderId,
      contexts: [{ type: 'document', id: docId, title: '设计评审' }]
    }))
    await button('停止').click()
    await page.getByText('已停止生成').waitFor()
    expect(api.abortRun).toHaveBeenCalledWith('session-A')
  }, 15_000)

  it('copies a read-only skill, saves an editable skill and confirms removal inline', async () => {
    const api = await mount()
    await button('选择技能').click()
    await page.getByRole('option', { name: '管理技能' }).click()
    await button('新建技能').waitFor()
    await page.getByRole('button', { name: /近 7 天周报生成/ }).click()
    expect(await page.getByRole('textbox', { name: '指令模板' }).isEditable()).toBe(false)
    expect(await button('删除技能').count()).toBe(0)
    await button('复制为自定义技能').click()
    await page.getByLabel('技能名称').fill('客户访谈')
    await page.getByLabel('斜杠触发词').fill('/访谈')
    await page.getByRole('textbox', { name: '指令模板' }).fill('提炼三条访谈结论')
    await page.getByRole('group', { name: '默认模式' }).getByText('Plan').click()
    await button('保存技能').click()
    await page.getByRole('button', { name: /客户访谈/ }).click()
    expect(api.saveSkill).toHaveBeenCalledWith(expect.objectContaining({
      name: '客户访谈', slashCommand: '访谈', promptTemplate: '提炼三条访谈结论', defaultMode: 'plan'
    }))
    await page.getByLabel('技能名称').fill('访谈整理')
    await button('保存技能').click()
    await page.getByRole('button', { name: /访谈整理/ }).click()
    await button('删除技能').click()
    expect(api.deleteSkill).not.toHaveBeenCalled()
    await button('确认删除').click()
    await expect.poll(() => api.deleteSkill.mock.calls.length).toBe(1)
    await button('关闭技能管理').click()
    await input().fill('/访谈')
    expect(await page.getByRole('option').count()).toBe(1)
  }, 15_000)

  it('consumes a handoff once and streams only the active run, including steps, Markdown, quota and sources', async () => {
    const context = { type: 'selection' as const, docId, docTitle: '设计评审', text: '选中一段文字' }
    const pendingHandoff = { id: 'from-editor', prompt: '深挖此段', context }
    const api = await mount([session()], {}, { open: false, pendingHandoff })
    await expect.poll(() => input().inputValue()).toBe(pendingHandoff.prompt)
    await update({ pendingHandoff })
    expect(report.mock.calls.filter(([event]) => event === 'handoff')).toEqual([['handoff', 'from-editor']])
    expect(await page.evaluate(() => fixture.count())).toBe(1)
    await button('发送').click()
    await button('停止').waitFor()
    const { sessionId, runId, contexts } = api.sendMessage.mock.calls[0]![0]
    expect(contexts).toEqual([context])
    const run = { sessionId, runId }
    const step = { id: 'read', toolName: 'read_doc', label: '读取文档', category: 'read' as const,
      startedAt: now, argsPreview: '设计评审' }
    const usage = { inputTokens: 3000, outputTokens: 800, totalTokens: 3800, estimated: true }
    const citation = { index: 1, docId, title: '设计评审', icon: null, blockId: uuidv7(), snippet: '原文节选', score: .99 }
    await emit({ ...run, type: 'delta', runId: 'wrong', delta: '迟到的消息' },
      { ...run, type: 'delta', sessionId: 'other', delta: '其他会话' },
      { ...run, type: 'step', step: { ...step, status: 'running' } },
      { ...run, type: 'delta', delta: '开始检索' })
    await page.getByText('开始检索').waitFor()
    expect(await page.locator('.ag-steps button').getAttribute('aria-expanded')).toBe('true')
    expect(await page.locator('.ag-prose').textContent()).toBe('开始检索')
    const content = '## 结论\n**重点** [1] [[设计评审]] `[1]` [9] <img src=x>\n- 上线\n- 归档\n\n' +
      '| 阶段 | 结果 |\n| --- | --- |\n| 评审 | 通过 |\n\n```ts\nconst n = [1]\n```'
    await emit({ ...run, type: 'step', step: { ...step, status: 'done', summary: '已读取', finishedAt: now + 24 } },
      { ...run, type: 'citations', citations: [citation] },
      { ...run, type: 'usage', usage, quota: { ...quota, usedTokensToday: 11_000, bonusTokens: 350 } },
      { ...run, type: 'done', message: assistant({ content }) },
      { ...run, type: 'delta', delta: '已结束的运行' })
    await button('≈ 3.8K tokens').click()
    await page.getByText(/输入 3000 · 输出 800/).waitFor()
    await page.getByText('余 350 tokens').waitFor()
    await page.getByRole('button', { name: /已执行 1 步/ }).click()
    await page.getByText('24 ms').waitFor()
    expect(await page.locator('.ag-steps li').count()).toBe(1)
    expect(await page.locator('.ag-prose strong').textContent()).toBe('重点')
    expect(await page.locator('.ag-prose img').count()).toBe(0)
    expect(await page.locator('.ag-prose li').count()).toBe(2)
    expect(await page.locator('tbody td').last().textContent()).toBe('通过')
    expect(await page.locator('pre code').textContent()).toBe('const n = [1]')
    expect(await page.locator('.ag-prose .ag-source').count()).toBe(2)
    await page.locator('.ag-prose .ag-source').last().click()
    await expect.poll(() => report.mock.calls).toContainEqual(['citation', { docId, blockId: citation.blockId }])
    await button('存为新文档').click()
    await button('已保存').waitFor()
    expect(report).toHaveBeenCalledWith('save', { title: '深挖此段', markdown: content.replace('[1]', '[[设计评审]]') })
    // Verify money balance and KV cache-hit display on a second turn
    await input().fill('查看余额')
    await button('发送').click()
    await button('停止').waitFor()
    const second = api.sendMessage.mock.calls[1]![0]
    const cachedUsage = { inputTokens: 10_000, cachedInputTokens: 6_000, outputTokens: 2_000, totalTokens: 12_000, cost: 0.0252, currency: 'CNY' as const }
    await emit(
      { sessionId: second.sessionId, runId: second.runId, type: 'delta', delta: '余额正常' },
      {
        sessionId: second.sessionId, runId: second.runId, type: 'usage', usage: cachedUsage,
        quota: {
          ...quota, currency: 'CNY', creditBalance: 4.9748, creditSpentToday: 0.0252,
          creditSpentTotal: 0.0252, cachedInputTokensToday: 6_000
        }
      },
      { sessionId: second.sessionId, runId: second.runId, type: 'done', message: assistant({ content: '余额正常', usage: cachedUsage }) }
    )
    await page.getByText('余 ¥4.97').waitFor()
    await button('12K tokens · ¥0.03').click()
    await page.getByText(/输入 10000（缓存命中 6000） · 输出 2000 · ¥0\.03/).waitFor()
    await page.evaluate(() => fixture.unmount())
    expect(await page.evaluate(() => fixture.count())).toBe(0)
  }, 15_000)

  it('switches curated cloud models and reasoning effort levels and renders collapsible thinking traces', async () => {
    const models = [
      {
        id: 'deepseek-flash', label: 'DeepSeek Flash', description: '日常快答', provider: 'deepseek' as const,
        enabled: true, isDefault: true, inputPricePerMillion: 2, cacheHitPricePerMillion: 0.04, outputPricePerMillion: 8,
        offPeakDiscount: true, supportsReasoning: true, reasoningLevels: ['none', 'low', 'high', 'max'], defaultReasoningEffort: 'low' as const
      },
      {
        id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', description: '深度推理', provider: 'deepseek' as const,
        enabled: true, inputPricePerMillion: 9, cacheHitPricePerMillion: 0.3, outputPricePerMillion: 27,
        offPeakDiscount: true, supportsReasoning: true, reasoningLevels: ['none', 'low', 'high', 'max'], defaultReasoningEffort: 'high' as const
      }
    ]
    const api = await mount([session()], {}, {
      quota: { ...quota, currency: 'CNY', creditBalance: 5, models },
      selectedModel: 'deepseek-flash',
      selectedReasoningEffort: 'low'
    })
    await page.getByTestId('agent-model-trigger').click()
    await page.getByRole('option', { name: /DeepSeek V4 Pro/ }).click()
    await page.getByTestId('agent-effort-trigger').click()
    await page.getByRole('option', { name: /极致/ }).click()
    await input().fill('深度规划架构')
    await button('发送').click()
    await button('停止').waitFor()
    const sent = api.sendMessage.mock.calls[0]![0]
    expect(sent).toMatchObject({ model: 'deepseek-v4-pro', reasoningEffort: 'max' })
    await emit(
      { sessionId: sent.sessionId, runId: sent.runId, type: 'reasoning_delta', delta: '第一步：核对需求约束。' },
      { sessionId: sent.sessionId, runId: sent.runId, type: 'delta', delta: '已完成深度架构分析。' },
      { sessionId: sent.sessionId, runId: sent.runId, type: 'done', message: assistant({ content: '已完成深度架构分析。' }) }
    )
    await page.getByText('已完成深度架构分析。').waitFor()
    await page.getByRole('button', { name: /已思考/ }).click()
    await page.getByText('第一步：核对需求约束。').waitFor()
  }, 15_000)
})


const plan: AgentPlanProposal = {
  interruptId: 'plan-1', summary: '先整理评审记录，再更新项目文档', createdAt: now,
  steps: [
    { id: 'step-1', title: '检索笔记', detail: '查找近期会议记录', toolHint: 'search_docs' },
    { id: 'step-2', title: '对齐设计决策', detail: '将待办写入项目文档', toolHint: 'edit_document' }
  ]
}
const canvasId = uuidv7()
const changes: AgentWriteProposal = {
  interruptId: 'write-1', summary: '更新评审结论，并将后续行动同步到项目空间', createdAt: now,
  actions: [
    { id: 'edit', kind: 'edit_document', docId, docTitle: '设计评审', editMode: 'replace_block', autoApplyEligible: false,
      beforeMarkdown: '范围\n下周启动\n负责人', afterMarkdown: '范围\n明天启动\n负责人', summary: '调整启动日期' },
    { id: 'create', kind: 'create_document', title: '季度回顾', markdown: '本季度完成两轮迭代', tags: ['复盘'],
      parentId: folderId, parentTitle: '产品', autoApplyEligible: true },
    { id: 'organize', kind: 'organize_doc', docId, docTitle: '产品日志', moveToParentId: null,
      addTags: ['决定'], removeTags: ['草稿'], addLinks: [{ targetDocId: uuidv7(), targetTitle: '上期评审' }], autoApplyEligible: true },
    { id: 'inbox', kind: 'cleanup_inbox', sourceDocId: uuidv7(), sourceDocTitle: '收集箱', autoApplyEligible: false,
      groups: [{ targetDocId: docId, targetTitle: '设计评审', items: ['核对主题', '完善图标'] }] },
    { id: 'tasks', kind: 'manage_tasks', operations: [
      { op: 'add', text: '准备会议' }, { op: 'toggle', text: '通知团队' }, { op: 'defer_to_today', text: '核对排期' }
    ], autoApplyEligible: false },
    { id: 'database', kind: 'database_action', operation: 'upsert_rows', databaseTitle: '排期', databaseId,
      properties: [{ name: '进度', type: 'number' }], rows: [{ title: '灰度发布', values: { '进度': 70 } }], autoApplyEligible: false },
    { id: 'canvas', kind: 'canvas_nodes', canvasId, canvasTitle: '设计流程', frames: [{ key: 'ideas', title: '想法' }],
      nodes: [{ key: 'a', type: 'note', text: '评审流程' }], autoApplyEligible: false },
    { id: 'mcp', kind: 'mcp_tool_call', serverId: 'tracker', serverName: '问题跟踪', toolName: 'create_issue',
      description: '创建一条跟进记录', args: { title: '核实数据' }, autoApplyEligible: false }
  ]
}
const result: AgentExecutionResult = {
  executionId: 'apply-1', appliedCount: 3, approvedActionIds: ['edit', 'database', 'canvas'],
  rejectedActionIds: ['create', 'organize', 'inbox', 'tasks', 'mcp'], failed: [],
  touchedDocIds: [docId], touchedDatabaseIds: [databaseId], touchedCanvasIds: [canvasId],
  rollback: { executionId: 'apply-1', executedAt: now, summary: '评审变更',
    snapshotIds: [{ docId, docTitle: '设计评审', snapshotId: uuidv7() }],
    createdDocIds: [], createdDatabaseIds: [], createdCanvasIds: [] }
}

describe('Plan and write interrupts', () => {
  it('loads a paused plan, submits feedback, approves a revision, then rejects the write proposal', async () => {
    const api = await mount([session({ status: 'awaiting_plan', hasPendingInterrupt: true,
      messages: [assistant({ status: 'done', planProposal: plan })] })])
    expect(await page.locator('.ag-plan li').count()).toBe(2)
    await button('提出修改意见').click()
    await page.getByRole('textbox', { name: '提出修改意见' }).fill('保留原始记录')
    await button('提交修改意见').click()
    await button('停止').waitFor()
    const rejection = api.resumeInterrupt.mock.calls[0]![0]
    expect(rejection).toMatchObject({ interruptId: 'plan-1', decision: 'reject', feedback: '保留原始记录' })
    await emit({ type: 'plan_interrupt', sessionId: rejection.sessionId, runId: rejection.runId,
      proposal: { ...plan, interruptId: 'plan-2' } })
    await button('按计划执行').click()
    await button('停止').waitFor()
    const approval = api.resumeInterrupt.mock.calls[1]![0]
    expect(approval).toMatchObject({ interruptId: 'plan-2', decision: 'approve' })
    expect(approval.runId).not.toBe(rejection.runId)
    await emit({ type: 'approval_interrupt', sessionId: approval.sessionId, runId: approval.runId, proposal: changes })
    await button('拒绝并补充意见').click()
    await page.getByRole('textbox', { name: '拒绝并补充意见' }).fill('不要调用外部服务')
    await button('确认拒绝').click()
    await expect.poll(() => api.resumeInterrupt.mock.calls.length).toBe(3)
    expect(api.resumeInterrupt.mock.calls[2]![0]).toMatchObject({
      decision: 'reject', feedback: '不要调用外部服务', interruptId: 'write-1'
    })
  }, 15_000)

  it('renders all action previews and line numbers, approves only checked IDs and rolls back exactly once', async () => {
    const api = await mount([session({ status: 'awaiting_approval', hasPendingInterrupt: true,
      messages: [assistant({ status: 'awaiting_approval', writeProposal: changes })] })])
    expect(await page.getByRole('checkbox').count()).toBe(8)
    await page.getByRole('button', { name: /查看行级差异/ }).click()
    expect(await page.locator('[data-kind=remove] code').textContent()).toBe('下周启动')
    expect(await page.locator('[data-kind=add] code').textContent()).toBe('明天启动')
    expect(await page.locator('[data-kind=add] span').nth(1).textContent()).toBe('2')
    await button('预览正文').click()
    const card = await page.locator('.ag-card').textContent()
    for (const value of ['本季度完成两轮迭代', '复盘', '上期评审', '2 条', '准备会议', '通知团队', '核对排期',
      '灰度发布', '进度', '1 个分组', '问题跟踪', 'create_issue', '"title": "核实数据"']) expect(card).toContain(value)
    await button('反选').click()
    expect(await button('批准已选（0 项）').isDisabled()).toBe(true)
    await button('全选').click()
    await button('反选').click()
    for (const name of [/编辑文档/, /更新记录/, /更新白板/]) await page.getByRole('checkbox', { name }).click()
    await button('批准已选（3 项）').click()
    await button('停止').waitFor()
    const { sessionId, runId, decision, approvedActionIds } = api.resumeInterrupt.mock.calls[0]![0]
    expect(decision).toBe('approve')
    expect(approvedActionIds).toEqual(result.approvedActionIds)
    await emit({ sessionId, runId, type: 'execution_result', result },
      { sessionId, runId, type: 'done', message: assistant({ executionResult: result, content: '已完成整理。' }) })
    await page.getByText('执行前已自动保存版本快照').waitFor()
    for (const name of ['设计评审', '排期', '设计流程']) await button(name).click()
    await expect.poll(() => report.mock.calls.filter(([event]) => event === 'entity')).toEqual([
      ['entity', { kind: 'document', id: docId }], ['entity', { kind: 'database', id: databaseId }],
      ['entity', { kind: 'canvas', id: canvasId }]
    ])
    expect(report.mock.calls.filter(([event]) => event === 'mutation')).toEqual([
      ['mutation', { docIds: [docId], databaseIds: [databaseId], canvasIds: [canvasId] }]
    ])
    await button('一键撤回').click()
    await page.getByText('已撤回', { exact: true }).waitFor()
    expect(await button('一键撤回').count()).toBe(0)
    expect(api.rollbackExecution).toHaveBeenCalledExactlyOnceWith(result.executionId)
    await expect.poll(() => report.mock.calls.filter(([event]) => event === 'mutation').length).toBe(2)
  }, 15_000)
})


describe('Image attachments', () => {
  it('previews real picker, paste and drop images, rejects excess files and sends only retained thumbnails', async () => {
    const api = await mount()
    const file = page.locator('input[type=file]')
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const image = { name: '笔记.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }
    await file.setInputFiles({ ...image, mimeType: 'image/svg+xml', name: 'vector.svg' })
    await page.getByText(/仅支持 PNG/).waitFor()
    await file.setInputFiles({ ...image, buffer: Buffer.from('corrupt') })
    await page.getByText(/图片读取失败/).waitFor()
    await file.setInputFiles({ ...image, buffer: Buffer.alloc(4 * 1024 * 1024 + 1) })
    await page.getByText(/不能超过 4 MB/).waitFor()
    await file.setInputFiles(image)
    await page.getByRole('img', { name: '笔记.png' }).waitFor()
    // Construct browser-owned FileLists, dispatching both events before either
    // FileReader can resolve, to cover the reservation and removal paths.
    await page.evaluate(`(() => {
      const transfer = name => {
        const data = new DataTransfer()
        const bytes = Uint8Array.from(atob('` + png + `'), c => c.charCodeAt(0))
        data.items.add(new File([bytes], name, {type: 'image/png'}))
        return data
      }
      const area = document.querySelector('.ag-composer textarea')
      area.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, clipboardData:transfer('截图.png')}))
      area.dispatchEvent(new DragEvent('drop', {bubbles:true, dataTransfer:transfer('拖放.png')}))
    })()`)
    await expect.poll(() => page.locator('.ag-thumb').count()).toBe(3)
    await file.setInputFiles([image, image])
    await page.getByText(/最多添加 4 张/).waitFor()
    expect(await page.locator('.ag-thumb').count()).toBe(3)
    await button('移除图片 笔记.png').click()
    await input().fill('比较两张图')
    await button('发送').click()
    await button('停止').waitFor()
    const attachments = api.sendMessage.mock.calls[0]![0].images!
    expect(attachments.map(item => item.name).sort()).toEqual(['截图.png', '拖放.png'])
    expect(attachments.every(item => item.dataUrl === 'data:image/png;base64,' + png)).toBe(true)
    expect(await page.locator('.ag-thumb').count()).toBe(0)
    expect(await page.locator('.ag-user img').count()).toBe(2)
  }, 15_000)
})


describe('Failure recovery and isolation', () => {
  it('never sends a stale first prompt into a new vault while session creation is pending', async () => {
    const creating = Promise.withResolvers<AgentSessionDetail>()
    const createSession = vi.fn<AgentApi['createSession']>(() => creating.promise)
    const api = await mount([], { createSession })
    await input().fill('仅属于旧库的草稿')
    await input().press('Enter')
    await expect.poll(() => createSession.mock.calls.length).toBe(1)
    await update({ vaultId: 'vault-B', providerLabel: 'BYOK · 新库' })
    await page.getByText('BYOK · 新库').waitFor()
    creating.resolve(session())
    await expect.poll(() => input().inputValue()).toBe('')
    await input().fill('新库的草稿')
    expect(api.sendMessage).not.toHaveBeenCalled()
  }, 15_000)

  it('does not claim a save or run a model when no direct document callback is supplied', async () => {
    const api = await mount([session({ messages: [assistant({ content: '一段值得保存的内容' })] })],
      {}, { onSaveAsDocument: null })
    await button('存为新文档').click()
    await page.getByText('已填入保存指令，发送后由 Agent 创建文档。').waitFor()
    expect(await input().inputValue()).toContain('一段值得保存的内容')
    expect(await button('已保存').count()).toBe(0)
    expect(api.sendMessage).not.toHaveBeenCalled()
    await button('存为新文档').click()
    await page.getByText(/请先处理输入框中的草稿/).waitFor()
  }, 15_000)

  it('rehydrates an in-flight user turn and exposes AI-disabled settings without accepting sends', async () => {
    await mount([session({ status: 'running', messages: [assistant({ role: 'user', content: '恢复会话' })] })])
    await emit({ type: 'delta', sessionId: 'session-A', runId: 'rehydrated', delta: '恢复流式内容' })
    await page.getByText('恢复流式内容').waitFor()
    await button('停止').click()
    await page.getByText('已停止生成').waitFor()
    await update({ aiEnabled: false })
    await button('前往设置').click()
    expect(await button('发送').isDisabled()).toBe(true)
    expect(await input().isEditable()).toBe(false)
    expect(report).toHaveBeenCalledWith('settings')
  }, 15_000)

  it('handles a completion before IPC acknowledgement and keeps the next run independent', async () => {
    const reply = Promise.withResolvers<Awaited<ReturnType<AgentApi['sendMessage']>>>()
    const sendMessage = vi.fn<AgentApi['sendMessage']>().mockReturnValueOnce(reply.promise)
      .mockImplementationOnce(async ({ sessionId, runId }) => ({
        sessionId, runId, userMessageId: uuidv7(), assistantMessageId: uuidv7()
      }))
    await mount([session()], { sendMessage })
    await input().fill('第一轮')
    await input().press('Enter')
    await expect.poll(() => sendMessage.mock.calls.length).toBe(1)
    const { sessionId, runId } = sendMessage.mock.calls[0]![0]
    const message = assistant({ content: '首轮已完成' })
    await emit({ type: 'status', sessionId, runId, status: 'running' },
      { type: 'done', sessionId, runId, message })
    reply.resolve({ sessionId, runId, userMessageId: uuidv7(), assistantMessageId: message.id })
    await page.getByText('首轮已完成').waitFor()
    await input().fill('下一轮')
    await input().press('Enter')
    await expect.poll(() => sendMessage.mock.calls.length).toBe(2)
    await emit({ type: 'error', sessionId, runId, message: '上一轮的错误' },
      { type: 'delta', sessionId, runId: sendMessage.mock.calls[1]![0].runId, delta: '第二轮进行中' })
    await page.getByText('第二轮进行中').waitFor()
    expect(await page.getByText('上一轮的错误').count()).toBe(0)
  }, 15_000)

  it('retains a partial selection after a rejected resume and prevents duplicate application', async () => {
    const resumeInterrupt = vi.fn<AgentApi['resumeInterrupt']>()
      .mockRejectedValueOnce(new Error('审批暂未送达'))
      .mockImplementationOnce(async ({ sessionId, runId }) => ({ sessionId, runId }))
    await mount([session({ status: 'awaiting_approval', hasPendingInterrupt: true,
      messages: [assistant({ status: 'awaiting_approval', writeProposal: changes })] })], { resumeInterrupt })
    await page.getByRole('checkbox', { name: /外部 MCP/ }).click()
    await button('批准已选（7 项）').click()
    await page.getByText(/审批暂未送达/).waitFor()
    expect(await page.getByRole('checkbox', { name: /外部 MCP/ }).isChecked()).toBe(false)
    await button('批准已选（7 项）').click()
    await button('停止').waitFor()
    expect(resumeInterrupt).toHaveBeenCalledTimes(2)
    expect(resumeInterrupt.mock.calls[1]![0].approvedActionIds).not.toContain('mcp')
  }, 15_000)

  it('keeps a first draft if creating a session succeeded but sending failed', async () => {
    const sendMessage = vi.fn<AgentApi['sendMessage']>().mockRejectedValueOnce(new Error('模型尚未就绪'))
    const api = await mount([], { sendMessage })
    await input().fill('读取我的日记')
    await input().press('Enter')
    await page.getByText(/模型尚未就绪/).waitFor()
    expect(api.createSession).toHaveBeenCalledOnce()
    expect(await input().inputValue()).toBe('读取我的日记')
    expect(await page.locator('.ag-user').count()).toBe(0)
  }, 15_000)

  it('keeps a background stream separate from another session and ignores stale events after switching vaults', async () => {
    const api = await mount([session(), session({ id: 'session-B', title: '另一会话', updatedAt: now - 100 })])
    await input().fill('检索资料')
    await button('发送').click()
    await button('停止').waitFor()
    const { sessionId, runId } = api.sendMessage.mock.calls[0]![0]
    await button('切换会话').click()
    await page.getByRole('button', { name: /^另一会话/ }).click()
    await button('发送').waitFor()
    await input().fill('本地草稿')
    await emit({ type: 'delta', sessionId, runId, delta: '原会话的回答' })
    expect(await page.locator('.ag-prose').count()).toBe(0)
    await button('切换会话').click()
    await page.getByRole('button', { name: /^研究计划/ }).click()
    await page.getByText('原会话的回答').waitFor()
    expect(await input().inputValue()).toBe('')
    await button('切换会话').click()
    await page.getByRole('button', { name: /^另一会话/ }).click()
    await expect.poll(() => input().inputValue()).toBe('本地草稿')
    await update({ vaultId: 'vault-B' })
    await expect.poll(() => input().inputValue()).toBe('')
    await emit({ type: 'execution_result', sessionId, runId, result })
    expect(report).not.toHaveBeenCalledWith('mutation', expect.objectContaining({ docIds: [docId] }))
    expect(await page.evaluate(() => fixture.count())).toBe(1)
  }, 15_000)
})
