import { chromium, expect } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { modifier, studio, test } from './desktop'

const qaDir = resolve('/Users/shenxinyu/.gemini/antigravity/brain/5c662ddb-630b-498c-9044-e94d44496f59/scratch/v15-qa')
const appVersion = (JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }).version

// Valid 4x4 coral-accent PNG (small, decodable, crisp visual thumbnail).
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGP8f/A/A2MSwygYGAAAR10EA6Y98sQAAAAASUVORK5CYII='

async function startMockGitHubUpstream(): Promise<{
  url: string
  zipPayload: Buffer
  close: () => Promise<void>
}> {
  const zipPayload = Buffer.alloc(65_536)
  for (let i = 0; i < zipPayload.length; i++) zipPayload[i] = (i * 31 + 7) & 0xff
  const zipSha512 = createHash('sha512').update(zipPayload).digest('base64')
  const blockmapPayload = Buffer.from('HJM-MOCK-BLOCKMAP-DATA-v1.5.0')
  const zipName15 = 'HJM.NOTE-1.5.0-universal-mac.zip'
  const blockmapName15 = `${zipName15}.blockmap`
  const manifest15 = [
    'version: 1.5.0',
    'files:',
    `  - url: ${zipName15}`,
    `    sha512: ${zipSha512}`,
    `    size: ${zipPayload.length}`,
    `path: ${zipName15}`,
    `sha512: ${zipSha512}`,
    "releaseDate: '2026-12-29T06:00:00.000Z'"
  ].join('\n') + '\n'

  const zipName14 = 'HJM.NOTE-1.4.0-universal-mac.zip'
  const manifest14 = [
    'version: 1.4.0',
    'files:',
    `  - url: ${zipName14}`,
    `    sha512: ${zipSha512}`,
    `    size: ${zipPayload.length}`,
    `path: ${zipName14}`,
    `sha512: ${zipSha512}`,
    "releaseDate: '2026-12-28T10:00:00.000Z'"
  ].join('\n') + '\n'

  let baseUrl = ''
  const server: Server = createServer((req, res) => {
    const reqUrl = req.url ?? '/'
    if (reqUrl.startsWith('/repos/shenxinyu521/hjm-note/releases')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify([
        {
          tag_name: 'v1.5.0',
          name: 'HJM·NOTE v1.5.0 — 云端加速与用户运营闭环',
          body: '新增自建国内加速更新网关、问题反馈工单与站内消息通知中心。',
          published_at: '2026-12-29T06:00:00.000Z',
          html_url: 'https://github.com/shenxinyu521/hjm-note/releases/tag/v1.5.0',
          assets: [
            {
              id: 1501, name: 'latest-mac.yml', size: Buffer.byteLength(manifest15),
              browser_download_url: `${baseUrl}/downloads/v1.5.0/latest-mac.yml`,
              updated_at: '2026-12-29T06:00:00.000Z'
            },
            {
              id: 1502, name: zipName15, size: zipPayload.length,
              browser_download_url: `${baseUrl}/downloads/v1.5.0/${zipName15}`,
              updated_at: '2026-12-29T06:00:00.000Z'
            },
            {
              id: 1503, name: blockmapName15, size: blockmapPayload.length,
              browser_download_url: `${baseUrl}/downloads/v1.5.0/${blockmapName15}`,
              updated_at: '2026-12-29T06:00:00.000Z'
            }
          ]
        },
        {
          tag_name: 'v1.4.0',
          name: 'HJM·NOTE v1.4.0 — LangGraph Agent',
          body: '新增 LangGraph 知识代理与多模型余额计费。',
          published_at: '2026-12-28T10:00:00.000Z',
          html_url: 'https://github.com/shenxinyu521/hjm-note/releases/tag/v1.4.0',
          assets: [
            {
              id: 1401, name: 'latest-mac.yml', size: Buffer.byteLength(manifest14),
              browser_download_url: `${baseUrl}/downloads/v1.4.0/latest-mac.yml`,
              updated_at: '2026-12-28T10:00:00.000Z'
            },
            {
              id: 1402, name: zipName14, size: zipPayload.length,
              browser_download_url: `${baseUrl}/downloads/v1.4.0/${zipName14}`,
              updated_at: '2026-12-28T10:00:00.000Z'
            }
          ]
        }
      ]))
      return
    }
    if (reqUrl === '/downloads/v1.5.0/latest-mac.yml') {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' })
      res.end(manifest15)
      return
    }
    if (reqUrl === `/downloads/v1.5.0/${zipName15}`) {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zipPayload.length) })
      res.end(zipPayload)
      return
    }
    if (reqUrl === `/downloads/v1.5.0/${blockmapName15}`) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(blockmapPayload.length) })
      res.end(blockmapPayload)
      return
    }
    if (reqUrl === '/downloads/v1.4.0/latest-mac.yml') {
      res.writeHead(200, { 'Content-Type': 'text/yaml; charset=utf-8' })
      res.end(manifest14)
      return
    }
    if (reqUrl === `/downloads/v1.4.0/${zipName14}`) {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zipPayload.length) })
      res.end(zipPayload)
      return
    }
    res.writeHead(404)
    res.end('not found')
  })

  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  baseUrl = `http://127.0.0.1:${port}`
  return {
    url: baseUrl,
    zipPayload,
    close: () => new Promise<void>(r => server.close(() => r()))
  }
}

async function startCloudProcess(dataDir: string, githubApiBase: string): Promise<{
  url: string
  close: () => Promise<void>
}> {
  const probe = createServer()
  await new Promise<void>(r => probe.listen(0, '127.0.0.1', r))
  const port = (probe.address() as AddressInfo).port
  await new Promise<void>(r => probe.close(() => r()))
  const url = `http://127.0.0.1:${port}`

  const child: ChildProcess = spawn(process.execPath, [resolve('server/dist/server/src/index.js')], {
    env: {
      ...process.env,
      NODE_ENV: 'test',
      BIND_HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      JWT_SECRET: 'e2e-v15-cloud-server-jwt-secret-min-32-chars!!',
      ADMIN_EMAILS: 'admin@sunwell.best',
      ADMIN_DIST_DIR: resolve('server/dist/admin'),
      UPDATE_GITHUB_REPO: 'shenxinyu521/hjm-note',
      UPDATE_GITHUB_API_BASE: githubApiBase,
      UPDATE_PUBLIC_FEED_URL: `${url}/api/v1/updates`
    },
    stdio: 'pipe'
  })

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

test('v1.5 self-hosted update gateway, feedback tickets with screenshots, notifications center, and Admin Ops console', async ({ desktop }) => {
  mkdirSync(qaDir, { recursive: true })
  const dataRoot = mkdtempSync(join(tmpdir(), 'hjm-v15-e2e-cloud-'))
  const upstream = await startMockGitHubUpstream()
  const cloud = await startCloudProcess(join(dataRoot, 'data'), upstream.url)
  const browser = await chromium.launch({ channel: 'chrome', headless: true })

  try {
    // 1. Seed admin account via API
    const adminRegRes = await fetch(`${cloud.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@sunwell.best',
        password: 'AdminPassword123!',
        displayName: '站长',
        deviceName: 'Admin Console',
        platform: 'web'
      })
    })
    expect(adminRegRes.status).toBe(200)
    const adminAuth = await adminRegRes.json() as { accessToken: string; user: { id: string } }

    // 2. Open Admin Console in Chromium (2x Retina)
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 2 })
    const adminPage = await adminCtx.newPage()
    const adminErrors: string[] = []
    adminPage.on('pageerror', e => adminErrors.push(e.message))
    await adminPage.goto(`${cloud.url}/admin`)
    await adminPage.getByLabel('管理员邮箱').fill('admin@sunwell.best')
    await adminPage.locator('input[type="password"]').fill('AdminPassword123!')
    await adminPage.getByRole('button', { name: '登录管理台' }).click()
    await expect(adminPage.getByRole('button', { name: '总览仪表盘' })).toBeVisible({ timeout: 10_000 })

    // 3. Test Admin Updates Governance + Gateway Manifest Rewrite + Range 206 Cache
    await adminPage.getByRole('button', { name: '版本与更新' }).click()
    await expect(adminPage.getByRole('heading', { name: '版本与更新' })).toBeVisible()
    await adminPage.getByRole('button', { name: '立即同步 GitHub' }).click()
    await expect(adminPage.getByText('已同步 GitHub 正式版')).toBeVisible({ timeout: 10_000 })
    await expect(adminPage.getByText('v1.5.0').first()).toBeVisible()

    // Public manifest rewrite check (unauthenticated!)
    const manifestRes = await fetch(`${cloud.url}/api/v1/updates/latest-mac.yml`)
    expect(manifestRes.status).toBe(200)
    const manifestYaml = await manifestRes.text()
    expect(manifestYaml).toContain('url: files/v1.5.0/HJM.NOTE-1.5.0-universal-mac.zip')
    expect(manifestYaml).toContain('path: files/v1.5.0/HJM.NOTE-1.5.0-universal-mac.zip')

    // HTTP Range 206 partial content check + disk cache population
    const rangeRes = await fetch(`${cloud.url}/api/v1/updates/files/v1.5.0/HJM.NOTE-1.5.0-universal-mac.zip`, {
      headers: { Range: 'bytes=0-1023' }
    })
    expect(rangeRes.status).toBe(206)
    expect(rangeRes.headers.get('content-range')).toBe(`bytes 0-1023/${upstream.zipPayload.length}`)
    const rangeBytes = Buffer.from(await rangeRes.arrayBuffer())
    expect(rangeBytes.equals(upstream.zipPayload.subarray(0, 1024))).toBe(true)

    // Policy governance edit in Admin UI
    await adminPage.getByLabel('最低强制/建议版本').fill('1.4.5')
    await adminPage.getByLabel('自定义中文更新公告').fill('v1.5.0 正式上线国内加速通道与站内消息中心，推荐立即升级。')
    await adminPage.getByRole('button', { name: '保存发布策略' }).click()
    await expect(adminPage.getByText('发布策略已生效')).toBeVisible({ timeout: 8_000 })

    // Verify public /policy endpoint reflects saved governance
    const policyRes = await fetch(`${cloud.url}/api/v1/updates/policy`)
    expect(policyRes.status).toBe(200)
    const policyJson = await policyRes.json() as { minRequiredVersion: string; customNotes: string }
    expect(policyJson.minRequiredVersion).toBe('1.4.5')
    expect(policyJson.customNotes).toContain('国内加速通道')

    // 4. Desktop Electron checks: unauthenticated boundary + UpdateSourceSetting
    const { page } = desktop
    await studio(desktop, 1440, 920)

    // Local-only unauthenticated user must NOT see NotificationBell!
    await expect(page.locator('.cm-bell-trigger')).toHaveCount(0)

    // Clicking sidebar feedback button while signed out prompts login cleanly
    await page.getByRole('button', { name: '问题反馈' }).click()
    await expect(page.getByText('登录后即可提交反馈')).toBeVisible()
    await expect(page.getByRole('button', { name: '登录 HJM·Cloud' })).toBeVisible()
    await page.getByRole('button', { name: '关闭反馈' }).click()
    await expect(page.getByText('登录后即可提交反馈')).toHaveCount(0)

    // Check UpdateSourceSetting in Preferences -> 软件更新
    await page.getByRole('button', { name: '偏好设置' }).click()
    await page.getByRole('tab', { name: '软件更新' }).click()
    const sourceGroup = page.getByRole('radiogroup', { name: '更新源' })
    await expect(sourceGroup).toBeVisible()
    await expect(sourceGroup.getByRole('radio', { name: /官方加速通道/ })).toBeChecked()
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, 'desktop-updates-source-light.png'), scale: 'device' })
    // Switch to GitHub fallback and back to Cloud to verify persistence
    await sourceGroup.getByText('GitHub Releases（备用）').click()
    await expect(sourceGroup.getByRole('radio', { name: /GitHub Releases/ })).toBeChecked()
    await sourceGroup.getByText('官方加速通道（推荐）').click()
    await expect(sourceGroup.getByRole('radio', { name: /官方加速通道/ })).toBeChecked()
    await page.getByRole('button', { name: '关闭偏好设置' }).click()

    // 5. Sign in desktop user via SyncAccountModal against live HJM·Cloud
    await page.getByRole('button', { name: /HJM·Cloud/ }).click()
    const syncDialog = page.getByRole('dialog')
    await expect(syncDialog).toBeVisible()
    await syncDialog.getByRole('button', { name: '注册', exact: true }).click()
    await syncDialog.getByRole('button', { name: /高级设置/ }).click()
    await syncDialog.getByLabel('服务器地址').fill(cloud.url)
    await syncDialog.getByLabel('邮箱').fill('user@sunwell.best')
    await syncDialog.getByLabel('昵称').fill('测试创作者')
    await syncDialog.locator('input[name="password"]').fill('UserPassword123!')
    await syncDialog.getByRole('button', { name: '创建账号并同步' }).click()
    await expect(syncDialog).toContainText('user@sunwell.best', { timeout: 10_000 })
    await syncDialog.getByRole('button', { name: '关闭弹窗' }).click()

    // NotificationBell MUST now be visible in Titlebar
    const bell = page.locator('.cm-bell-trigger')
    await expect(bell).toBeVisible({ timeout: 8_000 })

    // Verify Admin Updates page now sees real client version telemetry + cached file count!
    await adminPage.getByRole('button', { name: '总览仪表盘' }).click()
    await adminPage.getByRole('button', { name: '版本与更新' }).click()
    await expect(adminPage.getByRole('heading', { name: '版本与更新' })).toBeVisible({ timeout: 10_000 })
    await expect(adminPage.getByText(/共 2 个缓存文件/)).toBeVisible({ timeout: 8_000 })
    await expect(adminPage.locator('.version-chart')).toContainText(appVersion, { timeout: 8_000 })
    await adminPage.waitForTimeout(350)
    await adminPage.screenshot({ path: join(qaDir, 'admin-updates-light.png'), scale: 'device' })

    // 6. Desktop user submits feedback with real PNG screenshot dropped onto dropzone
    await page.getByRole('button', { name: '问题反馈' }).click()
    const fbDialog = page.getByRole('dialog')
    await expect(fbDialog).toBeVisible()
    await expect(fbDialog.getByText(/将附带：HJM·NOTE v/)).toBeVisible()
    await fbDialog.getByRole('radiogroup', { name: '反馈分类' }).getByText('功能建议').click()
    await fbDialog.getByLabel('标题').fill('希望支持更新源自动测速')
    await fbDialog.getByLabel('详细描述').fill('在弱网环境下希望能看到官方加速通道与 GitHub 备用源的延迟状态，附上截图供参考。')

    // Drop a genuine PNG file onto the feedback image dropzone
    await fbDialog.evaluate((el, b64) => {
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const file = new File([bytes], 'network-speed.png', { type: 'image/png' })
      const dt = new DataTransfer()
      dt.items.add(file)
      const zone = el.querySelector('.cm-dropzone') ?? el
      zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }))
    }, SAMPLE_PNG_BASE64)
    await expect(fbDialog.locator('.cm-thumb img')).toHaveCount(1, { timeout: 6_000 })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(qaDir, 'desktop-feedback-form-light.png'), scale: 'device' })

    await fbDialog.getByRole('button', { name: '提交反馈' }).click()
    await expect(fbDialog.getByText('反馈已提交，收到回复后会在消息中心通知你。')).toBeVisible({ timeout: 8_000 })
    await expect(fbDialog.getByText('希望支持更新源自动测速')).toBeVisible()
    await fbDialog.getByRole('button', { name: '关闭反馈' }).click()

    // 7. Admin Console triages feedback, inspects authenticated PNG screenshot, replies & resolves
    await adminPage.getByRole('button', { name: '问题反馈' }).click()
    await expect(adminPage.getByRole('heading', { name: '问题反馈' })).toBeVisible()
    await expect(adminPage.getByText('未处理 1')).toBeVisible({ timeout: 8_000 })
    await expect(adminPage.getByText('希望支持更新源自动测速')).toBeVisible()
    await adminPage.waitForTimeout(300)
    await adminPage.screenshot({ path: join(qaDir, 'admin-feedback-list-light.png'), scale: 'device' })

    await adminPage.getByRole('button', { name: '希望支持更新源自动测速' }).click()
    const drawer = adminPage.getByRole('dialog', { name: '反馈详情' })
    await expect(drawer).toBeVisible()
    const adminShot = drawer.locator('.screenshots img').first()
    await expect(adminShot).toBeVisible({ timeout: 8_000 })
    expect(await adminShot.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    await drawer.getByLabel('处理状态').selectOption('resolved')
    await drawer.getByLabel('站长回复').fill('感谢建议！v1.5.0 已内置官方加速通道与 GitHub 备用源一键切换，后续会补充连通状态提示。')
    await adminPage.waitForTimeout(250)
    await adminPage.screenshot({ path: join(qaDir, 'admin-feedback-drawer-light.png'), scale: 'device' })
    await drawer.getByRole('button', { name: '保存并通知用户' }).click()
    await expect(adminPage.getByText('反馈已保存，已通知用户')).toBeVisible({ timeout: 8_000 })

    // 8. Admin Console publishes broadcast announcement
    await adminPage.getByRole('button', { name: '消息通知' }).click()
    await expect(adminPage.getByRole('heading', { name: '消息通知' })).toBeVisible()
    await adminPage.locator('#announcement-title').fill('HJM·NOTE v1.5.0 云端加速与反馈中心上线')
    await adminPage.getByLabel('内容正文').fill('现已支持官方加速通道增量更新、应用内反馈带图提报与站内消息通知中心。')
    await adminPage.getByLabel('点击动作').selectOption('open_update')
    await adminPage.getByRole('button', { name: '发布全站公告' }).click()
    await expect(adminPage.getByText('全站公告已发布')).toBeVisible({ timeout: 8_000 })
    await expect(adminPage.getByText('HJM·NOTE v1.5.0 云端加速与反馈中心上线')).toBeVisible()
    await adminPage.waitForTimeout(300)
    await adminPage.screenshot({ path: join(qaDir, 'admin-notifications-light.png'), scale: 'device' })

    // 9. Admin recharges user credit balance -> triggers automatic billing notification!
    const usersRes = await fetch(`${cloud.url}/api/v1/admin/users?q=user@sunwell.best`, {
      headers: { Authorization: `Bearer ${adminAuth.accessToken}` }
    })
    const usersData = await usersRes.json() as { items: Array<{ id: string }> }
    const targetUserId = usersData.items[0]!.id
    const rechargeRes = await fetch(`${cloud.url}/api/v1/admin/users/${targetUserId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminAuth.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ aiCreditBalanceDelta: 5 })
    })
    expect(rechargeRes.status).toBe(200)

    // 10. Desktop NotificationBell receives all 3 notifications, navigates to reply, marks all read
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(bell.locator('.cm-badge')).toHaveText('3', { timeout: 8_000 })
    await bell.click()
    const inbox = page.getByRole('dialog', { name: '消息通知' })
    await expect(inbox).toBeVisible()
    await expect(inbox.getByText('AI 账户余额已充值')).toBeVisible()
    await expect(inbox.getByText('HJM·NOTE v1.5.0 云端加速与反馈中心上线')).toBeVisible()
    await expect(inbox.getByText('你的反馈已解决')).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, 'desktop-notifications-light.png'), scale: 'device' })

    // Clicking feedback reply notification opens FeedbackModal directly to expanded ticket with station-master reply & screenshot
    await inbox.getByText('你的反馈已解决').click()
    const replyDialog = page.getByRole('dialog')
    await expect(replyDialog).toBeVisible({ timeout: 6_000 })
    await expect(replyDialog.getByText('站长回复')).toBeVisible({ timeout: 8_000 })
    await expect(replyDialog.getByText(/已内置官方加速通道/)).toBeVisible()
    const replyShot = replyDialog.locator('.cm-shot img').first()
    await expect(replyShot).toBeVisible({ timeout: 8_000 })
    expect(await replyShot.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, 'desktop-feedback-reply-light.png'), scale: 'device' })

    // Switch to Deep Obsidian dark theme and capture dark-mode visual QA
    await replyDialog.getByRole('button', { name: '关闭反馈' }).click()
    await page.keyboard.press(`${modifier}+k`)
    const palette = page.getByRole('dialog', { name: '命令面板' })
    await palette.getByRole('combobox').fill('deep obsidian')
    await expect(palette.locator('[cmdk-item][data-selected="true"]')).toContainText('切换主题')
    await palette.getByRole('combobox').press('Enter')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')

    // Dark mode NotificationBell screenshot (2 unread remaining)
    await bell.click()
    const darkInbox = page.getByRole('dialog', { name: '消息通知' })
    await expect(darkInbox).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, 'desktop-notifications-dark.png'), scale: 'device' })
    await darkInbox.getByRole('button', { name: '全部已读' }).click()
    await expect(bell.locator('.cm-badge')).toHaveCount(0, { timeout: 6_000 })

    // Click feedback reply again in dark mode for dark FeedbackModal screenshot
    await darkInbox.getByText('你的反馈已解决').click()
    await expect(page.getByText('站长回复')).toBeVisible({ timeout: 8_000 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, 'desktop-feedback-reply-dark.png'), scale: 'device' })
    await page.getByRole('button', { name: '关闭反馈' }).click()

    // Dark mode Preferences -> 软件更新 screenshot
    await page.getByRole('button', { name: '偏好设置' }).click()
    await page.getByRole('tab', { name: '软件更新' }).click()
    await expect(page.getByRole('radiogroup', { name: '更新源' })).toBeVisible()
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(qaDir, 'desktop-updates-source-dark.png'), scale: 'device' })
    await page.getByRole('button', { name: '关闭偏好设置' }).click()

    // 11. Verify Admin Console readCount === 1 and Recall removes broadcast from Desktop inbox
    await adminPage.getByRole('button', { name: '刷新' }).click()
    const broadcastRow = adminPage.locator('tbody tr', { hasText: 'HJM·NOTE v1.5.0 云端加速与反馈中心上线' })
    await expect(broadcastRow).toContainText('1 人', { timeout: 8_000 })
    await broadcastRow.hover()
    await broadcastRow.getByRole('button', { name: /撤回/ }).click()
    await adminPage.getByRole('button', { name: '确认撤回' }).click()
    await expect(adminPage.getByText('通知已撤回')).toBeVisible({ timeout: 8_000 })
    await expect(broadcastRow).toContainText('已撤回')

    // Desktop bell refresh no longer shows recalled announcement
    await bell.click()
    const inboxAfterRecall = page.getByRole('dialog', { name: '消息通知' })
    await inboxAfterRecall.getByRole('button', { name: '刷新消息' }).click()
    await expect(inboxAfterRecall.getByText('HJM·NOTE v1.5.0 云端加速与反馈中心上线')).toHaveCount(0, { timeout: 8_000 })
    await expect(inboxAfterRecall.getByText('AI 账户余额已充值')).toBeVisible()

    expect(adminErrors).toEqual([])
    await adminCtx.close()
  } finally {
    await browser.close()
    await cloud.close()
    await upstream.close()
    rmSync(dataRoot, { recursive: true, force: true })
  }
})
