import { chromium, expect } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { body, modifier, studio, test, title } from './desktop'

const qaDir = resolve('/Users/shenxinyu/.gemini/antigravity/brain/5c662ddb-630b-498c-9044-e94d44496f59/scratch/v13-qa')

async function startMockUpstream(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      const parsed = JSON.parse(raw || '{}') as {
        instructions?: string
        input?: Array<{ content?: string | Array<{ text?: string }> }>
        messages?: Array<{ content?: string }>
      }
      const fromInput = (parsed.input ?? []).map(item =>
        typeof item.content === 'string' ? item.content : (item.content ?? []).map(p => p.text ?? '').join('')
      ).join('\n')
      const text = [parsed.instructions ?? '', fromInput, ...(parsed.messages?.map(m => m.content ?? '') ?? [])].join('\n')
      const reply = text.includes('润色') || text.includes('编辑')
        ? 'HJM·NOTE 是一款面向创作者的本地优先桌面知识工作室，兼顾离线极速响应与云端跨机协同。'
        : '根据你的知识库内容，HJM·NOTE 支持本地 SQLite 离线读写、双链图谱以及多维数据库视图 [1]。'
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      if (req.url?.endsWith('/responses')) {
        res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: reply.slice(0, 18) })}\n\n`)
        res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: reply.slice(18) })}\n\n`)
        res.write(`data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 120, output_tokens: 48, total_tokens: 168 } } })}\n\n`)
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(0, 18) } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(18) } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
      }
      res.end()
    })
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
  // Pick a free loopback port first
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
      JWT_SECRET: 'e2e-v13-cloud-server-jwt-secret-min-32-chars!!',
      ADMIN_EMAILS: 'admin@sunwell.best',
      ADMIN_DIST_DIR: resolve('server/dist/admin'),
      AI_PROXY_ENABLED: 'true',
      AI_UPSTREAM_BASE_URL: upstreamUrl,
      AI_UPSTREAM_MODEL: 'deepseek-chat',
      AI_UPSTREAM_API_KEY: 'sk-e2e-upstream-mock-key-1234',
      AI_DEFAULT_DAILY_QUOTA: '15'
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

test('v1.3 desktop cloud sync, AI settings master switch, ⌘J inline diff and ⌘⇧A Ask My Vault work end to end', async ({ desktop }) => {
  mkdirSync(qaDir, { recursive: true })
  const dataRoot = mkdtempSync(join(tmpdir(), 'hjm-e2e-cloud-'))
  const upstream = await startMockUpstream()
  const cloud = await startCloudProcess(join(dataRoot, 'data'), upstream.url)
  try {
    const { page } = desktop
    await studio(desktop, 1480, 960)

    // 1. Open HJM·Cloud Account Modal from Titlebar SyncStatusPill & register against live loopback server
    const syncPill = page.getByRole('button', { name: /HJM·Cloud/ })
    await expect(syncPill).toBeVisible()
    await syncPill.click()
    const syncDialog = page.getByRole('dialog')
    await expect(syncDialog).toBeVisible()
    await syncDialog.getByRole('button', { name: '注册', exact: true }).click()
    await syncDialog.getByRole('button', { name: /高级设置/ }).click()
    const serverInput = syncDialog.getByLabel('服务器地址')
    await serverInput.fill(cloud.url)
    await syncDialog.getByLabel('邮箱').fill('creator@sunwell.best')
    await syncDialog.locator('input[name="password"]').fill('Password123!')
    await syncDialog.getByRole('button', { name: '创建账号并同步' }).click()

    await expect(syncDialog).toContainText('creator@sunwell.best')
    await syncDialog.getByRole('button', { name: '立即同步' }).click()
    await expect(syncDialog).toContainText(/上次同步|已同步|刚刚/, { timeout: 10_000 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '01-sync-account-warm.png'), scale: 'device' })
    await page.keyboard.press('Escape')
    await expect(syncDialog).toHaveCount(0)
    await expect(syncPill).toContainText('已同步')

    // 2. Open Preferences -> AI 与 Agent, verify cloud token quota & capture Deep Obsidian Dark screenshot
    await page.getByRole('button', { name: '偏好设置', exact: true }).click()
    const prefs = page.getByRole('dialog', { name: '偏好设置', exact: true })
    await expect(prefs).toBeVisible()
    await prefs.getByRole('tab', { name: 'AI 与 Agent' }).click()
    await expect(prefs).toContainText('deepseek-chat')
    await expect(prefs).toContainText('当前余额 ¥5.00')

    // Test master switch OFF -> close Preferences and verify zero AI chrome in titlebar, then switch back ON
    const masterSwitch = prefs.getByRole('switch').first()
    await masterSwitch.click()
    await page.keyboard.press('Escape')
    await expect(prefs).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'HJM·Agent 知识代理' })).toHaveCount(0)

    await page.getByRole('button', { name: '偏好设置', exact: true }).click()
    await expect(prefs).toBeVisible()
    await prefs.getByRole('tab', { name: 'AI 与 Agent' }).click()
    await prefs.getByRole('switch').first().click()

    // Switch theme to Deep Obsidian Dark to inspect AI settings in dark mode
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
    await expect(page.getByRole('button', { name: 'HJM·Agent 知识代理' })).toBeVisible()

    // 3. Inline AI (⌘J) with streaming Diff Preview + Replace Selection
    await page.keyboard.press(modifier + '+e')
    const editor = body(page)
    await expect(editor).toHaveAttribute('contenteditable', 'true')
    const firstPara = editor.locator('p').first()
    await firstPara.click({ clickCount: 3 })
    await page.keyboard.press(modifier + '+j')
    const inlinePopover = page.locator('.ai-inline-layer')
    await expect(inlinePopover).toBeVisible()
    await inlinePopover.getByRole('button', { name: '润色' }).click()
    await expect(page.getByTestId('ai-inline-actions')).toBeVisible({ timeout: 10_000 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '03-inline-ai-diff.png'), scale: 'device' })
    await page.getByTestId('ai-inline-replace').click()
    await expect(inlinePopover).toHaveCount(0)
    await expect(editor).toContainText('本地优先桌面知识工作室')

    // 4. HJM·Agent Workbench Drawer (⌘⇧A)
    await page.keyboard.press(modifier + '+Shift+a')
    const drawer = page.getByTestId('agent-workbench-drawer')
    await expect(drawer).toBeVisible()
    const askBox = drawer.getByRole('textbox', { name: '给 Agent 的指令' })
    await askBox.fill('HJM·NOTE 有哪些核心功能？')
    await askBox.press('Enter')
    await expect(drawer).toContainText('本地 SQLite 离线读写', { timeout: 10_000 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '04-vault-assistant-drawer.png'), scale: 'device' })
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)
    await expect(title(page)).toBeVisible()
  } finally {
    await cloud.close()
    await upstream.close()
    rmSync(dataRoot, { recursive: true, force: true })
  }
})

test('v1.3 HJM·Cloud Admin Console renders Warm Paper and Dark views over live server', async () => {
  mkdirSync(qaDir, { recursive: true })
  const dataRoot = mkdtempSync(join(tmpdir(), 'hjm-e2e-admin-'))
  const upstream = await startMockUpstream()
  const cloud = await startCloudProcess(join(dataRoot, 'data'), upstream.url)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    // Register allowlisted admin + one ordinary user
    for (const [email, name] of [['admin@sunwell.best', '站长'], ['alice@sunwell.best', 'Alice']]) {
      const res = await fetch(`${cloud.url}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'Password123!', displayName: name, deviceName: 'Mac', platform: 'darwin' })
      })
      expect(res.status).toBe(200)
    }
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 2 })
    const page = await context.newPage()
    await page.goto(`${cloud.url}/admin`)
    await expect(page.getByText('HJM·Cloud')).toBeVisible()
    await page.getByLabel('管理员邮箱').fill('admin@sunwell.best')
    await page.locator('input[type="password"]').fill('Password123!')
    await page.getByRole('button', { name: '登录管理台' }).click()
    await expect(page.getByRole('button', { name: '总览仪表盘' })).toBeVisible({ timeout: 8000 })
    await expect(page.getByText('2', { exact: true }).first()).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '05-admin-overview-warm.png') })

    await page.getByRole('button', { name: '用户与配额' }).click()
    await expect(page.getByText('alice@sunwell.best')).toBeVisible()
    await page.getByRole('button', { name: /切换.*主题|深色|黑曜石|暖纸/ }).click()
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, '06-admin-users-dark.png') })
    await context.close()
  } finally {
    await browser.close()
    await cloud.close()
    await upstream.close()
    rmSync(dataRoot, { recursive: true, force: true })
  }
})
