// The repository's default test glob only includes .test.ts. Use --root tests to include this TSX suite.
import { resolve } from 'node:path'
import { chromium, type Browser, type Page } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  aiInlineRequestSchema, defaultAiSettings, mcpServerConfigSchema, updateAiSettingsSchema,
  type AiCloudQuota, type AiInlinePreset, type AiInlineRequest, type AiLocalUsageStats, type AiSettings,
  type AiStreamEvent, type McpServerConfig, type McpServerStatus, type UpdateAiSettingsInput
} from '../../src/shared/contracts/ai'

const quota: AiCloudQuota = {
  enabled: true, model: 'writer', usedToday: 3, dailyLimit: 15, dailyTokenLimit: 100_000,
  usedTokensToday: 24_000, inputTokensToday: 16_000, outputTokensToday: 4_000, outputTokenWeight: 2, bonusTokens: 7_500
}
const stats: AiLocalUsageStats = {
  totalTokensToday: 12_300, totalTokensAllTime: 325_000, inputTokensToday: 10_000, outputTokensToday: 2_300, requestCountToday: 8
}
const preset: AiInlinePreset = { id: 'digest', label: '提炼要点', prompt: '按原文顺序列出三个要点' }

// Mount the two actual renderer entries in an isolated DOM. No live IPC, network, or vault.
const root = resolve(import.meta.dirname, '../..')
const entry = resolve(import.meta.dirname, 'ai-component-entry.js')
let script: string
let styles: string
let browser: Browser
let page: Page
let errors: string[]
beforeAll(async () => {
  const result = await build({
    root, configFile: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [react(), {
      name: 'ai-component-entry',
      resolveId(id) { if (id === entry) return id },
      load(id) {
        if (id === entry) return `
          import { createElement } from 'react'
          import { createRoot } from 'react-dom/client'
          import { flushSync } from 'react-dom'
          import { AiSettingsPanel } from '../../src/renderer/features/ai/settings'
          import { InlineAiEditor, InlineAiPopover } from '../../src/renderer/features/ai/inline'
          import { Editor } from '@tiptap/react'
          import StarterKit from '@tiptap/starter-kit'
          import '../../src/renderer/styles/tokens.css'
          const root = createRoot(document.getElementById('host'))
          export const mount = (inline, props) => root.render(createElement(inline ? InlineAiPopover : AiSettingsPanel, props))
          export function edit(props) {
            const element = document.body.appendChild(document.createElement('div'))
            const editor = new Editor({ element, extensions: [StarterKit], content: '<p>前文第二段后文</p>' })
            editor.commands.setTextSelection({ from: 3, to: 6 })
            editor.view.focus()
            flushSync(() => root.render(createElement(InlineAiEditor, { ...props, editor, enabled: true })))
          }
          export const close = () => root.unmount()
        `
      }
    }],
    build: { write: false, lib: { entry, formats: ['iife'], name: 'ui' } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  script = outputs.map(item => item.type === 'chunk' ? item.code : '').join('\n')
  styles = outputs.map(item => item.type === 'asset' && item.fileName.endsWith('.css') ? item.source : '').join('\n')
  browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }))
}, 20_000)

beforeEach(async () => {
  errors = []
  page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 620, height: 920 } })
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(2500)
  await page.setContent('<div id="host" style="max-width:596px"></div>')
  await page.addStyleTag({ content: '* { box-sizing: border-box } button { border: 0; background: none; padding: 0 }' + styles })
  await page.addScriptTag({ content: script })
})
afterEach(async () => {
  await page.close()
  expect(errors).toEqual([])
})
afterAll(async () => { await browser?.close() })

interface Options {
  settings?: Partial<AiSettings>
  cloud?: AiCloudQuota
  signedOut?: boolean
  usage?: AiLocalUsageStats
  noAgent?: boolean
  failSave?: boolean
  deferProbe?: boolean
  failProbe?: boolean
  inline?: boolean
  editor?: boolean
  useSettingsApi?: boolean
  presets?: AiInlinePreset[]
}
interface Calls {
  patches: UpdateAiSettingsInput[]
  tests: McpServerConfig[]
  requests: AiInlineRequest[]
  saved: AiInlinePreset[][]
  handoff?: { selectionText: string; prompt?: string }
  events: string[]
}

// Globals exist only on the test page. Playwright serializes each callback into that page.
declare const ui: { mount: (inline: boolean, props: object) => void; edit: (props: object) => void; close: () => void }
declare const calls: Calls
declare const finishProbe: () => void
declare const emit: (event: AiStreamEvent) => void

async function mount(options: Options = {}) {
  await page.evaluate(({ settings, cloud, stats, opts }) => {
    const history: Calls = { patches: [], tests: [], requests: [], saved: [], events: [] }
    Object.assign(globalThis, { calls: history })
    const api = {
      getSettings: async () => settings,
      updateSettings: async (patch: UpdateAiSettingsInput) => {
        history.patches.push(patch)
        if (opts.failSave) throw new Error('save failed')
        settings = { ...settings, ...patch }
        return settings
      },
      getCloudQuota: async () => { history.events.push('quota'); return cloud },
      testConnection: async () => ({ ok: true, message: '连接成功', latencyMs: 20 }),
      startInlineStream: async (input: AiInlineRequest) => {
        history.requests.push(input)
        return { requestId: input.requestId }
      },
      abortStream: async () => ({ ok: true })
    }
    function onStreamEvent(listener: (event: AiStreamEvent) => void) {
      Object.assign(globalThis, { emit: listener })
      return () => { Reflect.deleteProperty(globalThis, 'emit') }
    }
    if (opts.inline) {
      const props = {
        api, onStreamEvent, selectionText: '待改写的原文', customPresets: opts.presets,
        onSavePresets: opts.useSettingsApi ? undefined : (items: AiInlinePreset[]) => {
          history.saved.push(items)
          if (opts.failSave) throw new Error('save failed')
        },
        onClose: () => { history.events.push('close'); ui.close() },
        onHandoffToAgent: (payload: Calls['handoff']) => { history.events.push('handoff'); history.handoff = payload }
      }
      if (opts.editor) ui.edit(props)
      else ui.mount(true, props)
      return
    }
    function status(config: McpServerConfig): McpServerStatus {
      const { id, name, transport, enabled, requireApproval } = config
      return {
        id, name, transport, enabled, connected: true, toolCount: 2, checkedAt: Date.now(), error: null,
        tools: ['find_notes', 'read_note'].map(tool => ({ name: tool, serverId: id, serverName: name, description: '', requireApproval }))
      }
    }
    ui.mount(false, {
      api, initialSettings: settings, localUsageStats: opts.usage, onStreamEvent,
      cloudLoggedIn: !opts.signedOut, onOpenCloudLogin: () => history.events.push('login'),
      agentApi: opts.noAgent ? undefined : {
        listMcpStatus: async () => (settings.mcpServers ?? []).map(status),
        testMcpServer: async (config: McpServerConfig) => {
          history.tests.push(config)
          if (opts.failProbe) throw new Error('sensitive transport detail')
          if (opts.deferProbe) await new Promise<void>(resolve => Object.assign(globalThis, { finishProbe: resolve }))
          return status(config)
        },
        getUsageStats: async () => { history.events.push('usage'); return stats }
      }
    })
  }, { settings: { ...defaultAiSettings, ...options.settings }, cloud: options.cloud ?? quota, stats, opts: options })
  if (options.editor) {
    await page.locator('.ProseMirror').waitFor()
    await page.keyboard.press('Meta+j')
  }
  await byId(options.inline ? 'ai-inline-popover' : 'ai-settings-panel').waitFor()
}
const byId = (id: string) => page.getByTestId(id)
const history = () => page.evaluate(() => calls)
const click = (id: string) => byId(id).click()
const button = (name: string) => page.getByRole('button', { name, exact: true })
const lastServer = async () => mcpServerConfigSchema.parse((await history()).patches.at(-1)?.mcpServers?.[0])

describe('AI settings', () => {
  it.each([false, true])('shows exactly two providers and maps a retired configuration (key configured: %s)', async configured => {
    await mount({ settings: { provider: 'ollama', byokApiKeyConfigured: configured } })
    const providers = page.getByRole('radiogroup', { name: '模型服务' })
    expect(await providers.getByRole('radio').count()).toBe(2)
    expect(await providers.innerText()).toMatch(/HJM·Cloud[\s\S]*BYOK/)
    expect(await byId(configured ? 'ai-provider-byok' : 'ai-provider-cloud').getAttribute('aria-checked')).toBe('true')
    expect(await byId('ai-settings-panel').innerHTML()).not.toMatch(/ollama/i)
    expect((await history()).patches).toEqual([])
  })

  it('meters billed tokens, keeps the bonus separate and updates from stream completions', async () => {
    await mount()
    const card = byId('ai-cloud-quota')
    expect(await card.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('24')
    expect(await card.textContent()).toContain('今日已用 24K / 每日额度 100K tokens')
    expect(await card.textContent()).toContain('输入 16K · 输出 4K')
    expect(await card.textContent()).toContain('输出按 2x 折算')
    expect(await card.textContent()).toContain('加油包余额 +7.5K tokens')
    expect(await card.textContent()).not.toContain('15 次')
    await page.evaluate(next => emit({ type: 'done', requestId: 'test', fullText: 'x', quota: next }),
      { ...quota, unlimited: true, bonusTokens: 0, usedTokensToday: 4321 })
    await byId('ai-quota-unlimited').waitFor()
    expect(await card.textContent()).toContain('无上限')
    expect(await card.textContent()).toContain('4.321K')
    expect(await card.getByRole('progressbar').count()).toBe(0)
    expect(await byId('ai-quota-bonus').count()).toBe(0)
    await click('ai-quota-refresh')
    await card.getByRole('progressbar').waitFor()
    await click('ai-test-connection')
    await page.getByText('连接成功', { exact: false }).waitFor()
    expect((await history()).events).toEqual(['quota', 'quota'])
  })

  it('avoids treating legacy request counts as tokens and clamps overflow without losing exact usage', async () => {
    await mount({ cloud: { enabled: true, model: 'writer', dailyLimit: 15, usedToday: 9 } })
    const card = byId('ai-cloud-quota')
    await page.getByText('暂未获取到 Token 用量', { exact: false }).waitFor()
    expect(await card.getByRole('progressbar').count()).toBe(0)
    await page.evaluate(next => emit({ type: 'done', requestId: 'test', fullText: 'x', quota: next }),
      { ...quota, usedTokensToday: 100_001 })
    expect(await card.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100')
    expect(await card.textContent()).toContain('100.001K')
    expect(await card.textContent()).toContain('从加油包扣除')
  })

  it('displays currency credit balances, KV cache-hit tokens and exhausted warnings cleanly', async () => {
    await mount({
      cloud: {
        enabled: true, model: 'deepseek-flash', dailyLimit: 15, usedToday: 2,
        currency: 'CNY', creditBalance: 4.86, creditSpentToday: 0.14, creditSpentTotal: 0.14,
        inputTokensToday: 10_000, cachedInputTokensToday: 6_000, outputTokensToday: 2_000, unlimited: false
      }
    })
    const card = byId('ai-cloud-quota')
    expect(await card.textContent()).toContain('云端 AI 余额')
    expect(await card.textContent()).toContain('当前余额 ¥4.86')
    expect(await card.textContent()).toContain('今日消费 ¥0.14')
    expect(await card.textContent()).toContain('输入 10K（缓存命中 6K） · 输出 2K')
    await page.evaluate(next => emit({ type: 'done', requestId: 'test', fullText: 'x', quota: next }), {
      enabled: true, model: 'gpt-5-mini', dailyLimit: 15, usedToday: 3,
      currency: 'USD' as const, creditBalance: 0, creditSpentToday: 5, creditSpentTotal: 5,
      inputTokensToday: 12_000, cachedInputTokensToday: 8_000, outputTokensToday: 3_000, unlimited: false
    })
    await page.getByText('云端 AI 余额已用完', { exact: false }).waitFor()
    expect(await card.textContent()).toContain('$0.00')
  })

  it('prompts signed-out users without requesting private quota data', async () => {
    await mount({ signedOut: true })
    await button('登录 HJM·Cloud').click()
    expect((await history()).events).toEqual(['login'])
  })

  it('displays BYOK local stats and preserves all six provider presets and the masked key field', async () => {
    await mount()
    await click('ai-provider-byok')
    await page.getByText('本机今日已用', { exact: false }).first().waitFor()
    expect(await byId('ai-local-usage').textContent()).toContain('本机今日已用 12.3K tokens · 累计 325K tokens')
    expect((await history()).events).toContain('usage')
    expect(await byId('ai-byok-key').getAttribute('type')).toBe('password')
    await click('ai-byok-preset')
    await byId('ai-byok-preset-deepseek').waitFor()
    expect(await page.getByRole('menuitem').count()).toBe(6)
    await click('ai-byok-preset-custom')
    expect((await history()).patches.at(-1)).toMatchObject({ byokPreset: 'custom', byokModel: '' })
  })

  it('prefers explicitly provided local usage and hides all preferences when disabled', async () => {
    await mount({ settings: { provider: 'byok' }, usage: { ...stats, totalTokensToday: 871 } })
    expect(await byId('ai-local-usage').textContent()).toContain('871 tokens')
    expect((await history()).events).not.toContain('usage')
    await click('ai-enabled')
    expect(await page.getByRole('radiogroup').count()).toBe(0)
    expect(await byId('ai-mcp-settings').count()).toBe(0)
  })

  it('previews dragged step values and persists a single patch on release', async () => {
    await mount()
    const slider = byId('ai-max-steps')
    const box = (await slider.boundingBox())!
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 2, y, { steps: 5 })
    expect(await slider.inputValue()).toBe('25')
    expect((await history()).patches).toEqual([])
    await page.mouse.up()
    expect((await history()).patches).toEqual([{ maxStepsPerRun: 25 }])
  })

  it('updates the approval strategy and step limits with keyboard navigation', async () => {
    await mount()
    expect(await byId('ai-trust-strict').getAttribute('aria-checked')).toBe('true')
    await byId('ai-trust-strict').press('ArrowRight')
    expect(await byId('ai-trust-light_trust').getAttribute('aria-checked')).toBe('true')
    const steps = byId('ai-max-steps')
    expect(await steps.inputValue()).toBe('12')
    await steps.press('End')
    await steps.press('Home')
    await click('ai-trust-strict')
    expect((await history()).patches.map(patch => updateAiSettingsSchema.parse(patch))).toEqual([
      { trustMode: 'light_trust' }, { maxStepsPerRun: 25 }, { maxStepsPerRun: 2 }, { trustMode: 'strict' }
    ])
  })
})

describe('MCP server management', () => {
  it('validates stdio, tests the draft and persists the exact command, arguments and environment', async () => {
    await mount()
    await click('ai-mcp-add')
    await byId('ai-mcp-name').fill('资料库')
    await click('ai-mcp-test')
    expect(await page.getByRole('alert').innerText()).toContain('启动命令')
    expect((await history()).tests).toEqual([])
    await byId('ai-mcp-command').fill('npx')
    await byId('ai-mcp-args').fill('-y\nexample-server\n/Users/me/My Notes')
    await button('添加环境变量').click()
    await page.getByLabel('环境变量名称 1').fill('not-a-key')
    await page.getByLabel('环境变量值 1').fill('example')
    await click('ai-mcp-save')
    expect(await page.getByRole('alert').innerText()).toContain('环境变量名')
    await page.getByLabel('环境变量名称 1').fill('LOCAL_KEY')
    expect(await byId('ai-mcp-approval').getAttribute('aria-checked')).toBe('true')
    await click('ai-mcp-test')
    await page.getByText('find_notes').waitFor()
    expect(await byId('ai-mcp-form').innerText()).toContain('read_note')
    expect((await history()).patches).toEqual([])
    await click('ai-mcp-save')
    const server = await lastServer()
    expect(server).toMatchObject({
      name: '资料库', transport: 'stdio', enabled: true, requireApproval: true,
      command: 'npx', args: ['-y', 'example-server', '/Users/me/My Notes'], env: { LOCAL_KEY: 'example' }
    })
    expect((await history()).tests).toEqual([server])
    await byId('ai-mcp-server-' + server.id).getByText('find_notes').waitFor()
    await click('ai-mcp-enabled-' + server.id)
    expect((await lastServer()).enabled).toBe(false)
    await click('ai-mcp-enabled-' + server.id)
    expect((await lastServer()).enabled).toBe(true)
    await button('删除 资料库').click()
    await button('取消').click()
    expect((await lastServer()).id).toBe(server.id)
    await button('删除 资料库').click()
    await button('确认删除').click()
    expect((await history()).patches.at(-1)).toEqual({ mcpServers: [] })
  })

  it('validates the HTTP endpoint and headers, clears inactive fields, edits and retests a saved service', async () => {
    const old: McpServerConfig = {
      id: 'old-service', name: '旧服务', enabled: true, transport: 'stdio', command: 'example',
      env: { OLD_KEY: 'old value' }, requireApproval: true
    }
    await mount({ settings: { mcpServers: [old] } })
    await page.getByText('find_notes').waitFor()
    await button('编辑 旧服务').click()
    await click('ai-mcp-transport-http')
    await byId('ai-mcp-name').fill('远程')
    await byId('ai-mcp-url').fill('file:///tmp/test')
    await click('ai-mcp-save')
    expect(await page.getByRole('alert').innerText()).toContain('服务地址')
    await byId('ai-mcp-url').fill('https://example.com/mcp')
    await button('添加请求头').click()
    await page.getByLabel('请求头名称 1').fill('Authorization')
    await page.getByLabel('请求头值 1').fill('Bearer example')
    await button('添加请求头').click()
    await page.getByLabel('请求头名称 2').fill('authorization')
    await click('ai-mcp-test')
    expect(await page.getByRole('alert').innerText()).toContain('重复')
    expect((await history()).tests).toEqual([])
    await button('移除请求头 2').click()
    await click('ai-mcp-approval')
    await click('ai-mcp-save')
    const server = await lastServer()
    expect(server).toEqual({
      id: old.id, name: '远程', enabled: true, transport: 'http', url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer example' }, requireApproval: false
    })
    const row = byId('ai-mcp-server-' + old.id)
    expect(await row.innerText()).not.toContain('find_notes')
    await row.getByRole('button', { name: '测试连接' }).click()
    await row.getByText('read_note').waitFor()
    expect((await history()).tests).toEqual([server])
    await click('ai-mcp-enabled-' + server.id)
    expect(await row.innerText()).toContain('已停用')
    expect(await row.innerText()).not.toContain('已连接')
    expect(await row.innerText()).not.toContain('read_note')
  })

  it('ignores a late discovery response after the draft is changed', async () => {
    await mount({ deferProbe: true })
    await click('ai-mcp-add')
    await byId('ai-mcp-name').fill('工具')
    await byId('ai-mcp-command').fill('example')
    await click('ai-mcp-test')
    await page.getByText('正在测试连接…').waitFor()
    await byId('ai-mcp-command').fill('changed')
    await page.evaluate(() => finishProbe())
    await click('ai-mcp-save')
    expect((await lastServer()).command).toBe('changed')
    expect(await byId('ai-mcp-settings').innerText()).not.toContain('find_notes')
  })

  it('does not reveal raw transport errors or persist a draft just by testing', async () => {
    await mount({ failProbe: true })
    await click('ai-mcp-add')
    await byId('ai-mcp-name').fill('工具')
    await byId('ai-mcp-command').fill('example')
    await click('ai-mcp-test')
    await page.getByText('连接失败，请检查配置后重试').waitFor()
    expect(await byId('ai-mcp-form').innerText()).not.toContain('sensitive transport detail')
    expect((await history()).patches).toEqual([])
  })

  it('saves new HTTP configurations without the optional Agent API', async () => {
    await mount({ noAgent: true })
    expect(await byId('ai-mcp-settings').innerText()).toContain('保存后')
    await click('ai-mcp-add')
    await click('ai-mcp-transport-http')
    expect(await byId('ai-mcp-test').isDisabled()).toBe(true)
    await byId('ai-mcp-name').fill('远程检索')
    await byId('ai-mcp-url').fill('http://localhost:9000/mcp')
    await click('ai-mcp-save')
    expect(await lastServer()).toMatchObject({ name: '远程检索', transport: 'http', requireApproval: true })
  })

  it('keeps the draft available after a rejected save without creating a phantom row', async () => {
    await mount({ failSave: true })
    await click('ai-mcp-add')
    await byId('ai-mcp-name').fill('待保存服务')
    await byId('ai-mcp-command').fill('notes')
    await click('ai-mcp-save')
    await page.getByText('服务配置未保存，请重试。').waitFor()
    expect(await byId('ai-mcp-name').inputValue()).toBe('待保存服务')
    expect(await page.locator('.ai-mcp-row').count()).toBe(0)
  })
})

describe('Inline writing assistant', () => {
  it('opens a real TipTap selection with ⌘J, forwards presets and hands off without editing the document', async () => {
    await mount({ inline: true, editor: true, presets: [preset] })
    await byId('ai-preset-custom-digest').waitFor()
    await byId('ai-inline-prompt').fill('与其他文档对比')
    await click('ai-inline-handoff')
    await byId('ai-inline-popover').waitFor({ state: 'detached' })
    expect((await history()).handoff).toEqual({ selectionText: '第二段', prompt: '与其他文档对比' })
    expect(await page.locator('.ProseMirror').innerText()).toBe('前文第二段后文')
  })

  it('reopens via /ai at the cursor and keeps preceding text out of the handoff', async () => {
    await mount({ inline: true, editor: true, presets: [preset] })
    await page.keyboard.press('Escape')
    await byId('ai-inline-popover').waitFor({ state: 'detached' })
    await page.keyboard.press('End')
    await page.keyboard.type(' /ai')
    await byId('ai-preset-custom-digest').waitFor()
    await byId('ai-inline-prompt').fill('准备框架')
    await click('ai-inline-handoff')
    expect((await history()).handoff).toEqual({ selectionText: '', prompt: '准备框架' })
    expect(await page.locator('.ProseMirror').innerText()).not.toContain('/ai')
  })

  it('runs a custom preset after the eight built-ins and hands the reviewed instruction to Agent', async () => {
    await mount({ inline: true, presets: [preset] })
    const buttons = page.locator('[data-ai-preset]')
    expect(await buttons.count()).toBe(9)
    expect(await buttons.last().textContent()).toBe('提炼要点')
    await byId('ai-inline-prompt').fill('未发送的旧指令')
    await click('ai-preset-custom-digest')
    const req = aiInlineRequestSchema.parse((await history()).requests[0])
    expect(req).toMatchObject({ action: 'custom', customPrompt: preset.prompt, selectionText: '待改写的原文' })
    await page.evaluate(() => emit({ requestId: 'unrelated', type: 'done', fullText: '另一个请求' }))
    expect(await byId('ai-inline-popover').getAttribute('data-phase')).toBe('stream')
    await page.evaluate(requestId => emit({
      requestId, type: 'done', fullText: '三个要点',
      usage: { inputTokens: 300, outputTokens: 120, totalTokens: 420, billedTokens: 540 }
    }), req.requestId)
    const badge = byId('ai-inline-actions').getByTestId('ai-inline-usage')
    expect(await badge.innerText()).toBe('420 tokens')
    expect(await badge.getAttribute('title')).toBe('输入 300 · 输出 120')
    await click('ai-inline-handoff')
    expect((await history()).events).toEqual(['close', 'handoff'])
    expect((await history()).handoff).toEqual({ selectionText: '待改写的原文', prompt: preset.prompt })
    expect(await byId('ai-inline-popover').count()).toBe(0)
  })

  it('saves trimmed instructions, avoids duplicates and supports keyboard selection and removal', async () => {
    await mount({ inline: true, presets: [preset] })
    const input = byId('ai-inline-prompt')
    expect(await byId('ai-inline-save-preset').isDisabled()).toBe(true)
    await input.fill('  提取人名  ')
    await click('ai-inline-save-preset')
    const saved = (await history()).saved[0]!
    expect(updateAiSettingsSchema.parse({ customInlinePresets: saved }).customInlinePresets).toEqual([
      preset, { id: expect.stringMatching(/^[a-f0-9-]{36}$/), label: '提取人名', prompt: '提取人名' }
    ])
    expect(await byId('ai-inline-save-preset').isDisabled()).toBe(true)
    await input.fill('')
    await input.press('ArrowDown')
    await page.keyboard.press('ArrowLeft')
    expect(await page.locator(':focus').textContent()).toBe('提取人名')
    await button('移除常用指令 提取人名').click()
    expect((await history()).saved.at(-1)).toEqual([preset])
    await input.fill('  比较不同文档的结论  ')
    await click('ai-inline-handoff')
    expect((await history()).handoff).toEqual({ selectionText: '待改写的原文', prompt: '比较不同文档的结论' })
    expect((await history()).requests).toEqual([])
  })

  it('uses stored customInlinePresets when the host supplies only the AI API', async () => {
    await mount({ inline: true, settings: { customInlinePresets: [preset] }, useSettingsApi: true })
    await byId('ai-preset-custom-digest').waitFor()
    await byId('ai-inline-prompt').fill('提取时间与地点')
    await click('ai-inline-save-preset')
    expect((await history()).patches).toEqual([{ customInlinePresets: [
      preset, { id: expect.stringMatching(/^[a-f0-9-]{36}$/), label: '提取时间与地点', prompt: '提取时间与地点' }
    ] }])
  })

  it('respects the twenty-preset limit without dropping earlier favorites', async () => {
    const presets = Array.from({ length: 20 }, (_, i) => ({ id: 'p' + i, label: '动作' + i, prompt: '改写' + i }))
    await mount({ inline: true, presets })
    await byId('ai-inline-prompt').fill('新指令')
    await click('ai-inline-save-preset')
    expect(await page.getByRole('alert').innerText()).toContain('20 条')
    expect((await history()).saved).toEqual([])
    expect(await page.locator('[data-ai-preset]').count()).toBe(28)
  })

  it('rolls back failed favorites and rejects overlong instructions without losing the prompt', async () => {
    await mount({ inline: true, presets: [], failSave: true })
    const input = byId('ai-inline-prompt')
    await input.fill('a'.repeat(1001))
    await click('ai-inline-save-preset')
    expect(await page.getByRole('alert').innerText()).toContain('1,000')
    expect((await history()).saved).toEqual([])
    await input.fill('重试指令')
    await click('ai-inline-save-preset')
    expect(await page.getByRole('alert').innerText()).toContain('未能保存')
    expect(await input.inputValue()).toBe('重试指令')
    expect(await page.locator('[data-ai-preset]').count()).toBe(8)
  })

  it('does not leak usage or prompts between stopped refinements and regenerated versions', async () => {
    await mount({ inline: true, presets: [] })
    await click('ai-preset-polish')
    await page.evaluate(() => emit({
      requestId: calls.requests[0]!.requestId, type: 'done', fullText: '润色稿',
      usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30, estimated: true }
    }))
    expect(await byId('ai-inline-usage').innerText()).toBe('约 30 tokens')
    await click('ai-inline-refine')
    await byId('ai-inline-prompt').fill('取消的微调')
    await click('ai-inline-send')
    await click('ai-inline-stop')
    await byId('ai-inline-close').click()
    await click('ai-inline-regenerate')
    expect((await history()).requests.at(-1)?.action).toBe('polish')
    await page.evaluate(() => emit({ requestId: calls.requests.at(-1)!.requestId, type: 'done', fullText: '第三稿' }))
    await byId('ai-inline-actions').waitFor()
    expect(await byId('ai-inline-usage').count()).toBe(0)
    await click('ai-inline-handoff')
    expect((await history()).handoff).toEqual({ selectionText: '待改写的原文' })
  })
})
