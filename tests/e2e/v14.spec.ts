import { chromium, expect } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { body, modifier, studio, test } from './desktop'

const qaDir = resolve('/Users/shenxinyu/.gemini/antigravity/brain/5c662ddb-630b-498c-9044-e94d44496f59/scratch/v14-qa')

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function writeFrame(res: ServerResponse, payload: unknown) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

async function startSmartUpstream(): Promise<{ url: string; close: () => Promise<void> }> {
  let agentPhase = 0
  let discoveredDocId: string | null = null
  const server: Server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'deepseek-flash', object: 'model' },
          { id: 'deepseek-pro', object: 'model' }
        ]
      }))
      return
    }
    const raw = await readBody(req)
    const parsed = JSON.parse(raw || '{}') as {
      input?: Array<{ type?: string; output?: string }>
      messages?: Array<{ role: string; content?: unknown; name?: string }>
      tools?: Array<{ name?: string; function?: { name?: string } }>
    }
    const isResponses = Boolean(req.url?.endsWith('/responses'))
    const toolNames = new Set((parsed.tools ?? []).map(t => t.name ?? t.function?.name).filter(Boolean))
    const hasTools = toolNames.size > 0

    // Extract a real docId from earlier tool responses if present
    for (const item of parsed.input ?? []) {
      if (item.type === 'function_call_output' && typeof item.output === 'string') {
        const match = item.output.match(/"(?:docId|id)"\s*:\s*"([0-9a-f-]{36})"/)
        if (match) discoveredDocId = match[1]!
      }
    }
    for (const msg of parsed.messages ?? []) {
      if (msg.role === 'tool' && typeof msg.content === 'string') {
        const match = msg.content.match(/"(?:docId|id)"\s*:\s*"([0-9a-f-]{36})"/)
        if (match) discoveredDocId = match[1]!
      }
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })

    const emitTurn = (opts: {
      reasoning?: string
      text?: string
      calls?: Array<{ id: string; name: string; arguments: string }>
      usage: { input: number; cached?: number; output: number }
    }) => {
      const total = opts.usage.input + opts.usage.output
      if (isResponses) {
        if (opts.reasoning) writeFrame(res, { type: 'response.reasoning_text.delta', delta: opts.reasoning })
        if (opts.text) {
          writeFrame(res, { type: 'response.output_text.delta', delta: opts.text.slice(0, 22) })
          if (opts.text.length > 22) writeFrame(res, { type: 'response.output_text.delta', delta: opts.text.slice(22) })
        }
        for (const [idx, call] of (opts.calls ?? []).entries()) {
          writeFrame(res, {
            type: 'response.output_item.added', output_index: idx,
            item: { type: 'function_call', id: `fc_${call.id}`, call_id: call.id, name: call.name, arguments: '' }
          })
          writeFrame(res, {
            type: 'response.function_call_arguments.delta', item_id: `fc_${call.id}`, output_index: idx, delta: call.arguments
          })
        }
        writeFrame(res, {
          type: 'response.completed',
          response: {
            usage: {
              input_tokens: opts.usage.input,
              output_tokens: opts.usage.output,
              total_tokens: total,
              ...(opts.usage.cached ? { input_tokens_details: { cached_tokens: opts.usage.cached } } : {})
            }
          }
        })
      } else {
        if (opts.reasoning) writeFrame(res, { choices: [{ delta: { reasoning_content: opts.reasoning }, finish_reason: null }] })
        if (opts.text) {
          writeFrame(res, { choices: [{ delta: { content: opts.text.slice(0, 22) }, finish_reason: null }] })
          if (opts.text.length > 22) writeFrame(res, { choices: [{ delta: { content: opts.text.slice(22) }, finish_reason: null }] })
        }
        if (opts.calls?.length) {
          writeFrame(res, {
            choices: [{
              delta: {
                role: 'assistant',
                tool_calls: opts.calls.map((c, index) => ({ index, id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } }))
              },
              finish_reason: null
            }]
          })
        }
        writeFrame(res, { choices: [{ delta: {}, finish_reason: opts.calls?.length ? 'tool_calls' : 'stop' }] })
        writeFrame(res, {
          choices: [],
          usage: {
            prompt_tokens: opts.usage.input, completion_tokens: opts.usage.output, total_tokens: total,
            ...(opts.usage.cached ? { prompt_tokens_details: { cached_tokens: opts.usage.cached } } : {})
          }
        })
        res.write('data: [DONE]\n\n')
      }
      res.end()
    }

    if (!hasTools) {
      // Inline ⌘J rewrite
      emitTurn({
        text: 'HJM·NOTE 是一款面向深度创作者的本地优先知识工作室，融合 LangGraph 智能体与精准 Token 计量。',
        usage: { input: 340, output: 95 }
      })
      return
    }

    // Multi-step LangGraph Agent script:
    // 0 -> get_vault_overview
    // 1 -> submit_plan (if in plan mode)
    // 2 -> propose_edit_document + propose_create_document
    // 3+ -> final grounded response with [1] citation
    const step = agentPhase++
    if (step === 0) {
      emitTurn({
        reasoning: '先扫描知识库目录结构，确认现有主文档和标签分布。',
        calls: [{ id: 'call_e2e_overview', name: 'get_vault_overview', arguments: '{}' }],
        usage: { input: 950, cached: 550, output: 45 }
      })
    } else if (step === 1 && toolNames.has('submit_plan')) {
      const planArgs = JSON.stringify({
        summary: '补充知识库架构说明并生成一份 v1.4 演进备忘文档',
        steps: [
          { title: '在当前主文档末尾补充 Agent 能力摘要', detail: '使用块级编辑追加 LangGraph 与 Token 计量说明', toolHint: 'propose_edit_document' },
          { title: '新建《v1.4 Agent 实践指南》', detail: '整理工作流与快捷技能并打上 #Agent 标签', toolHint: 'propose_create_document' }
        ]
      })
      emitTurn({
        calls: [{ id: 'call_e2e_plan', name: 'submit_plan', arguments: planArgs }],
        usage: { input: 1450, cached: 950, output: 180 }
      })
    } else if (step <= 2 && toolNames.has('propose_create_document')) {
      const calls: Array<{ id: string; name: string; arguments: string }> = []
      if (discoveredDocId && toolNames.has('propose_edit_document')) {
        calls.push({
          id: 'call_e2e_edit',
          name: 'propose_edit_document',
          arguments: JSON.stringify({
            docId: discoveredDocId,
            editMode: 'append_section',
            sectionHeading: 'v1.4 Agent 能力升级',
            markdown: '现已全面接入 LangGraph v1 知识代理、Plan 规划审批、红绿 Diff 快照回滚与精准 Token 账本。',
            summary: '追加 v1.4 Agent 升级说明'
          })
        })
      }
      calls.push({
        id: 'call_e2e_create',
        name: 'propose_create_document',
        arguments: JSON.stringify({
          title: 'v1.4 Agent 实践指南',
          markdown: '# v1.4 Agent 实践指南\n\n- 支持 `@` 挂载任意文档、文件夹、多维表与标签\n- 支持 `/` 快捷技能与 Plan 模式先规划后执行',
          tags: ['Agent']
        })
      })
      emitTurn({ calls, usage: { input: 1820, cached: 1200, output: 240 } })
    } else {
      emitTurn({
        text: '已按你的批准完成全部更新，并新建了《v1.4 Agent 实践指南》。你可以直接点击下方链接跳转核对，或随时点击「一键撤回」恢复原状。',
        usage: { input: 1600, cached: 1100, output: 110 }
      })
    }
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>(r => server.close(() => r()))
  }
}

async function startCloudProcess(dataDir: string, upstreamUrl: string): Promise<{
  url: string
  close: () => Promise<void>
}> {
  const probe = createServer()
  await new Promise<void>(r => probe.listen(0, '127.0.0.1', r))
  const port = (probe.address() as AddressInfo).port
  await new Promise<void>(r => probe.close(() => r()))

  const child: ChildProcess = spawn(process.execPath, [resolve('server/dist/server/src/index.js')], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      BIND_HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      JWT_SECRET: 'e2e-v14-cloud-server-jwt-secret-min-32-chars!!',
      ADMIN_EMAILS: 'admin@sunwell.best',
      ADMIN_DIST_DIR: resolve('server/dist/admin'),
      AI_PROXY_ENABLED: 'true',
      AI_UPSTREAM_BASE_URL: upstreamUrl,
      AI_UPSTREAM_MODEL: 'deepseek-flash',
      AI_UPSTREAM_API_KEY: 'sk-e2e-upstream-mock-key-1234',
      AI_BILLING_CURRENCY: 'CNY',
      AI_DEFAULT_CREDIT_BALANCE: '5',
      AI_INPUT_PRICE_PER_MILLION_CNY: '2',
      AI_CACHE_HIT_PRICE_PER_MILLION: '0.04',
      AI_OUTPUT_PRICE_PER_MILLION_CNY: '8',
      AI_MAX_STEPS_PER_RUN: '12'
    },
    stdio: 'pipe'
  })

  const url = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/v1/health`)
      if (res.ok) break
    } catch { /* wait */ }
    await new Promise(r => setTimeout(r, 120))
  }
  return {
    url,
    close: async () => {
      child.kill('SIGTERM')
      await new Promise<void>(r => child.once('exit', () => r()))
    }
  }
}

test('v1.4 LangGraph Agent workbench, Plan & Diff approval, rollback, Token settings (no Ollama), inline handoff, and Admin Token console', async ({ desktop }) => {
  mkdirSync(qaDir, { recursive: true })
  const dataRoot = mkdtempSync(join(tmpdir(), 'hjm-v14-e2e-cloud-'))
  const upstream = await startSmartUpstream()
  const cloud = await startCloudProcess(join(dataRoot, 'data'), upstream.url)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    // Seed admin account first
    const adminReg = await fetch(`${cloud.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@sunwell.best',
        password: 'AdminPassword123!',
        displayName: '站长',
        deviceName: 'Admin Chrome',
        platform: 'web'
      })
    })
    expect(adminReg.status).toBe(200)
    const adminSession = await adminReg.json() as { accessToken: string }
    // Publish two curated models under custom local upstream so desktop Agent exposes a real multi-model + reasoning picker
    const cfgRes = await fetch(`${cloud.url}/api/v1/admin/config`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminSession.accessToken}`
      },
      body: JSON.stringify({
        aiProviders: [
          { id: 'deepseek', enabled: false, baseUrl: 'https://api.deepseek.com/v1' },
          { id: 'openai', enabled: false, baseUrl: 'https://api.openai.com/v1' },
          { id: 'custom', enabled: true, baseUrl: upstream.url, apiKey: 'sk-e2e-upstream-mock-key-1234' }
        ],
        aiModels: [
          {
            id: 'deepseek-flash', label: 'DeepSeek Flash', description: '极速轻量，日常写作与检索主力',
            provider: 'custom', enabled: true, isDefault: true,
            inputPricePerMillion: 2, cacheHitPricePerMillion: 0.04, outputPricePerMillion: 8,
            offPeakDiscount: false, supportsReasoning: true,
            reasoningLevels: ['none', 'low', 'high', 'max'], defaultReasoningEffort: 'low'
          },
          {
            id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', description: '旗舰深度推理与复杂知识库规划',
            provider: 'custom', enabled: true,
            inputPricePerMillion: 9, cacheHitPricePerMillion: 0.3, outputPricePerMillion: 27,
            offPeakDiscount: false, supportsReasoning: true,
            reasoningLevels: ['none', 'low', 'high', 'max'], defaultReasoningEffort: 'high'
          }
        ]
      })
    })
    expect(cfgRes.status).toBe(200)

    const { page } = desktop
    await studio(desktop, 1480, 960)

    // 1. Sign up desktop client against live HJM·Cloud
    const syncPill = page.getByRole('button', { name: /HJM·Cloud/ })
    await syncPill.click()
    const syncDialog = page.getByRole('dialog')
    await syncDialog.getByRole('button', { name: '注册', exact: true }).click()
    await syncDialog.getByRole('button', { name: /高级设置/ }).click()
    await syncDialog.getByLabel('服务器地址').fill(cloud.url)
    await syncDialog.getByLabel('邮箱').fill('creator@sunwell.best')
    await syncDialog.locator('input[name="password"]').fill('Password123!')
    await syncDialog.getByRole('button', { name: '创建账号并同步' }).click()
    await expect(syncDialog).toContainText('creator@sunwell.best', { timeout: 10_000 })
    await expect(syncDialog).toContainText('云端 AI 余额')
    await expect(syncDialog).toContainText('余 ¥5.00')
    await page.keyboard.press('Escape')
    await expect(syncDialog).toHaveCount(0)

    // 2. Open Preferences -> AI 与 Agent: verify NO Ollama, currency balance bar, Trust Mode & MCP section
    await page.getByRole('button', { name: '偏好设置', exact: true }).click()
    const prefs = page.getByRole('dialog', { name: '偏好设置', exact: true })
    await prefs.getByRole('tab', { name: 'AI 与 Agent' }).click()
    await expect(prefs).toContainText('deepseek-flash')
    await expect(prefs).toContainText('云端 AI 余额')
    await expect(prefs).toContainText('当前余额 ¥5.00')
    await expect(prefs).toContainText('严格审批')
    await expect(prefs).toContainText('MCP')
    await expect(prefs).not.toContainText(/ollama/i)
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '01-ai-settings-warm.png'), scale: 'device' })

    // Inspect Deep Obsidian Dark theme of AI 与 Agent settings
    await prefs.getByRole('tab', { name: '外观与排版' }).click()
    await prefs.getByRole('button', { name: /深邃暗黑/ }).click()
    await prefs.getByRole('tab', { name: 'AI 与 Agent' }).click()
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '02-ai-settings-dark.png'), scale: 'device' })

    // Switch back to Warm Paper Light and close Preferences
    await prefs.getByRole('tab', { name: '外观与排版' }).click()
    await prefs.getByRole('button', { name: /纸感浅色/ }).click()
    await page.keyboard.press('Escape')
    await expect(prefs).toHaveCount(0)

    // 3. Test ⌘J Inline AI Diff with Token usage badge & handoff button
    await page.keyboard.press(modifier + '+e')
    const editor = body(page)
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    await editor.locator('p').first().click({ clickCount: 3 })
    await page.keyboard.press(modifier + '+j')
    const inlinePopover = page.locator('.ai-inline-layer')
    await expect(inlinePopover).toBeVisible()
    await inlinePopover.getByRole('button', { name: '润色' }).click()
    await expect(page.getByTestId('ai-inline-actions')).toBeVisible({ timeout: 10_000 })
    await expect(inlinePopover).toContainText(/tokens/i)
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(qaDir, '03-inline-ai-diff-handoff.png'), scale: 'device' })
    await page.keyboard.press('Escape')
    await expect(inlinePopover).toHaveCount(0)

    // 4. Open HJM·Agent Workbench (⌘⇧A), switch model + reasoning level, switch to Plan mode, send prompt -> Plan Approval -> Write Diff Approval -> Execute -> Rollback
    await page.getByRole('button', { name: 'HJM·Agent 知识代理' }).click()
    const drawer = page.getByTestId('agent-workbench-drawer')
    await expect(drawer).toBeVisible()
    // Test live model dropdown & reasoning effort picker
    await drawer.getByTestId('agent-model-trigger').click()
    await expect(drawer.getByRole('option', { name: /DeepSeek V4 Pro/ })).toBeVisible()
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(qaDir, '04a-agent-model-picker-warm.png'), scale: 'device' })
    await drawer.getByRole('option', { name: /DeepSeek V4 Pro/ }).click()
    await drawer.getByTestId('agent-effort-trigger').click()
    await drawer.getByRole('option', { name: /高/ }).click()
    await drawer.getByRole('group', { name: '执行模式' }).getByRole('button', { name: 'Plan' }).click()
    const composer = drawer.getByRole('textbox', { name: '给 Agent 的指令' })
    await composer.fill('先帮我查看知识库概览，制定 v1.4 演进文档更新计划。')
    await composer.press('Enter')

    // Wait for Plan Approval Card
    await expect(drawer.getByRole('button', { name: '按计划执行' })).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '04-agent-plan-interrupt-warm.png'), scale: 'device' })

    // Approve Plan -> triggers Write Diff Approval Card
    await drawer.getByRole('button', { name: '按计划执行' }).click()
    await expect(drawer.getByRole('button', { name: /批准已选/ })).toBeVisible({ timeout: 15_000 })
    await expect(drawer).toContainText('v1.4 Agent 实践指南')
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '05-agent-write-diff-approval-warm.png'), scale: 'device' })

    // Approve Writes -> executes & shows thinking trace, rollback bar + money balance + token footer
    await drawer.getByRole('button', { name: /批准已选/ }).click()
    await expect(drawer.getByRole('button', { name: '一键撤回' })).toBeVisible({ timeout: 15_000 })
    await expect(drawer).toContainText('已按你的批准完成全部更新', { timeout: 15_000 })
    await expect(drawer.getByRole('button', { name: /已思考/ })).toBeVisible()
    await expect(drawer).toContainText(/余 ¥4\.9\d/)

    // Expand workbench wide + toggle dark theme via ⌘⇧L for visual check of wide dark Agent Workbench
    await drawer.getByRole('button', { name: /宽屏|切换宽度|展开宽屏/ }).click()
    await page.keyboard.press(modifier + '+Shift+l')
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '06-agent-done-rollback-dark.png'), scale: 'device' })

    // Verify one-click rollback works live in desktop app
    await drawer.getByRole('button', { name: '一键撤回' }).click()
    await expect(drawer).toContainText('已撤回', { timeout: 10_000 })

    // 5. Inspect live HJM·Cloud Admin Console Token Cost Dashboard & Users Table in Chrome
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 })
    const adminPage = await ctx.newPage()
    await adminPage.goto(`${cloud.url}/admin`)
    await adminPage.getByLabel('管理员邮箱').fill('admin@sunwell.best')
    await adminPage.locator('input[type="password"]').fill('AdminPassword123!')
    await adminPage.getByRole('button', { name: '登录管理台' }).click()
    await expect(adminPage.getByRole('button', { name: '总览仪表盘' })).toBeVisible({ timeout: 8_000 })
    await expect(adminPage.getByText('creator@sunwell.best')).toBeVisible({ timeout: 8_000 })
    await adminPage.waitForTimeout(350)
    await adminPage.screenshot({ path: join(qaDir, '07-admin-token-overview-warm.png') })

    await adminPage.getByRole('button', { name: '用户与配额' }).click()
    await expect(adminPage.getByText('creator@sunwell.best')).toBeVisible()
    await expect(adminPage.getByText(/余 ¥4\.9\d/)).toBeVisible()
    await adminPage.getByRole('button', { name: /切换.*主题|深色|黑曜石|暖纸/ }).click()
    await adminPage.waitForTimeout(350)
    await adminPage.screenshot({ path: join(qaDir, '08-admin-token-users-dark.png') })

    // Switch back to Warm Paper light and inspect AiSettingsPage (multi-provider tabs, curated catalog, probe models)
    await adminPage.getByRole('button', { name: /切换.*主题|深色|黑曜石|暖纸/ }).click()
    await adminPage.getByRole('button', { name: 'AI 与模型' }).click()
    await expect(adminPage.getByText('上架模型与独立计价')).toBeVisible()
    await adminPage.getByRole('button', { name: '探测上游模型 ID' }).click()
    await expect(adminPage.getByRole('button', { name: 'deepseek-pro' })).toBeVisible({ timeout: 8_000 })
    await adminPage.locator('#ai-proxy').scrollIntoViewIfNeeded()
    await adminPage.waitForTimeout(350)
    await adminPage.screenshot({ path: join(qaDir, '09-admin-controls-models-pricing.png') })
    await ctx.close()
  } finally {
    await browser.close()
    await cloud.close()
    await upstream.close()
    rmSync(dataRoot, { recursive: true, force: true })
  }
})
