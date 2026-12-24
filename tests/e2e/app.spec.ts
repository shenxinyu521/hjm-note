import { _electron as electron, test as base, expect, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const executablePath: string = createRequire(import.meta.url)('electron')
const output = resolve('artifacts/m0')
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const welcome = '欢迎使用 HJM·NOTE'

async function launch(vault: string, entry = resolve('.')) {
  const env: Record<string, string> = { ...process.env, HJM_VAULT_DIR: vault }
  delete env.ELECTRON_RENDERER_URL
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({
    executablePath, args: ['--force-device-scale-factor=2', entry], env, timeout: 18_000
  })
  const errors: string[] = []
  app.on('console', event => {
    if (event.type() === 'error') errors.push(event.text())
  })
  const page = await app.firstWindow({ timeout: 12_000 })
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', event => { if (event.type() === 'error') errors.push(event.text()) })
  return { app, page, errors }
}

type Desktop = Awaited<ReturnType<typeof launch>>
const test = base.extend<{ root: string; desktop: Desktop }>({
  root: async ({}, use) => {
    const root = mkdtempSync(join(tmpdir(), 'hjm-m0-'))
    try { await use(root) }
    finally { rmSync(root, { recursive: true, force: true }) }
  },
  desktop: async ({ root }, use, info) => {
    const desktop = await launch(join(root, 'vault'))
    try {
      await use(desktop)
      expect(desktop.errors).toEqual([])
    } finally {
      if (info.status !== info.expectedStatus) {
        console.log('Electron/renderer errors', desktop.errors)
        await desktop.page.screenshot({ path: info.outputPath('failure.png') }).catch(() => undefined)
      }
      await desktop.app.close()
    }
  }
})

async function screenshot(page: Page, name: string) {
  mkdirSync(output, { recursive: true })
  await page.mouse.move(1, 80)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  // Allow native window resizing and motion springs to settle before sampling pixels.
  await page.waitForTimeout(450)
  const png = await page.screenshot({ path: join(output, name + '.png'), scale: 'device' })
  expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(2 * await page.evaluate(() => window.innerWidth))
  expect(png.readUInt32BE(20)).toBeGreaterThanOrEqual(2 * await page.evaluate(() => window.innerHeight))
  if (process.env.HJM_QA_PREVIEWS) {
    await page.screenshot({ path: join(output, 'previews', name + '.png'), scale: 'css' })
  }
}

test('desktop shell, command palette, FTS search, themes and editing', async ({ desktop: { app, page } }) => {
  const title = page.getByRole('textbox', { name: '文档标题' })
  await expect(title).toHaveValue(welcome)
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true)
  expect(await page.evaluate(() => 'require' in window || 'process' in window || 'ipcRenderer' in window)).toBe(false)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'warm-paper')
  await expect(page.getByRole('navigation', { name: '文档树' })).toContainText('知识库架构')
  await screenshot(page, '01-warm-paper')

  await page.keyboard.press(modifier + '+k')
  await expect(page.getByRole('dialog', { name: '命令面板' })).toBeVisible()
  await expect(page.getByRole('option', { name: /新建子页面/ })).toBeVisible()
  await screenshot(page, '02-command-palette')
  await page.keyboard.press('Escape')

  await page.keyboard.press(modifier + '+Shift+f')
  const query = page.getByRole('combobox')
  await query.fill('笔记')
  await expect(page.locator('.search-result mark').first()).toHaveText('笔记')
  await screenshot(page, '03-chinese-search')
  await query.fill('本地优先')
  await expect(page.locator('.search-result mark').first()).toHaveText('本地优先')
  await query.fill('architecture')
  await expect(page.locator('.search-result').first()).toContainText('知识库架构')
  await page.keyboard.press('Enter')
  await expect(title).toHaveValue('知识库架构')

  await page.keyboard.press(modifier + '+o')
  await expect(page.getByRole('dialog', { name: '快速切换' })).toBeVisible()
  await screenshot(page, '09-quick-switcher')
  await query.fill('欢迎使用')
  await expect(page.getByRole('option', { name: welcome })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(title).toHaveValue(welcome)

  const theme = page.getByRole('button', { name: /切换主题，当前/ })
  await theme.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'crisp-light')
  await screenshot(page, '04-crisp-light')
  await theme.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await screenshot(page, '05-deep-obsidian')
  await theme.click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'warm-paper')

  await page.keyboard.press(modifier + '+n')
  await expect(title).toHaveValue('')
  await title.fill('山间的笔记')
  await title.press('Enter')
  const body = page.getByRole('textbox', { name: '文档正文' })
  await body.fill('## 山径\n今天记下了一段关于松林的故事。\n\n## 观察\nA quiet morning among the pines.')
  await expect(page.getByRole('button', { name: '山径', exact: true })).toBeVisible()
  await expect(page.getByRole('status')).toHaveText('本地已保存')
  await screenshot(page, '10-editor')
  await page.keyboard.press(modifier + '+Shift+f')
  await query.fill('松林')
  await expect(page.locator('.search-result').first()).toContainText('山间的笔记')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('article')).toContainText('A quiet morning')
  await page.getByRole('tab', { name: '信息' }).click()
  await expect(page.getByRole('tabpanel')).toContainText('UUIDv7')
  await screenshot(page, '06-page-info')
})

test('native chrome clearance, pane toggles, focus and minimum size', async ({ desktop: { app, page } }) => {
  const titlebar = page.locator('.titlebar')
  const sidebar = page.locator('.side-frame')
  const inspector = page.locator('.inspector-frame')
  await expect(titlebar).toHaveCSS('height', '38px')
  await expect(sidebar).toHaveCSS('width', '256px')
  await expect(inspector).toHaveCSS('width', '280px')
  if (process.platform === 'darwin') {
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getWindowButtonPosition()))
      .toEqual({ x: 15, y: 12 })
    await expect(page.locator('.sidebar-chrome')).toHaveCSS('padding-left', '76px')
  }
  await page.keyboard.press(modifier + '+Backslash')
  await expect(sidebar).toHaveCSS('width', '0px')
  if (process.platform === 'darwin') await expect(titlebar).toHaveCSS('padding-left', '78px')
  await page.keyboard.press(modifier + '+Shift+Backslash')
  await expect(inspector).toHaveCSS('width', '0px')
  await expect(page.getByRole('button', { name: '退出专注模式' })).toBeVisible()
  await screenshot(page, '07-focus')
  await page.keyboard.press('Escape')
  await expect(sidebar).toHaveCSS('width', '0px')
  await expect(inspector).toHaveCSS('width', '280px')
  await page.getByRole('button', { name: '展开侧边栏' }).click()
  await expect(sidebar).toHaveCSS('width', '256px')
  await page.getByRole('separator', { name: '调整侧边栏宽度' }).press('ArrowRight')
  await expect(sidebar).toHaveCSS('width', '264px')
  await page.keyboard.press(modifier + '+i')
  await expect(inspector).toHaveCSS('width', '0px')
  await page.keyboard.press(modifier + '+i')
  await expect(inspector).toHaveCSS('width', '280px')
  expect(await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!
    win.setSize(960, 620)
    return win.getMinimumSize()
  })).toEqual([960, 620])
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(960)
  await expect(sidebar).toHaveCSS('width', '256px')
  await page.locator('.mountains').click()
  await expect(page.locator('.page-metadata')).toHaveCSS('height', '23px')
  await screenshot(page, '08-compact')
  expect(await page.locator('.stage-scroll').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.getByRole('button', { name: '本地优先', exact: true }).click()
  await expect(page.getByRole('heading', { name: '本地优先' })).toBeInViewport()
  await page.getByRole('tab', { name: '连接' }).click()
  await expect(page.getByRole('tabpanel')).toContainText('写作指南')
})

test('nested pages, favorite, tags, icon, style, recycle, restore and purge', async ({ desktop: { page } }) => {
  const title = page.getByRole('textbox', { name: '文档标题' })
  const tree = page.getByRole('navigation', { name: '文档树' })
  const tabs = page.getByRole('navigation', { name: '打开的标签页' })
  await expect(title).toHaveValue(welcome)
  await page.keyboard.press(modifier + '+Shift+n')
  await expect(title).toHaveValue('')
  await expect(title).toBeFocused()
  await title.fill('沿岸观察')
  await title.press('Enter')
  await page.getByRole('textbox', { name: '文档正文' }).fill('## 海潮\n每一次潮起都带来新的贝壳。')
  await page.keyboard.press(modifier + '+e')
  await expect(page.getByRole('article')).toContainText('新的贝壳')
  await expect(tree.getByRole('button', { name: '沿岸观察', exact: true })).toBeVisible()
  await expect(tabs.locator('.doc-tab')).toHaveCount(2)
  await page.getByRole('button', { name: '加入收藏', exact: true }).click()
  await page.getByRole('button', { name: '收藏夹', exact: true }).click()
  await expect(page.getByRole('option').filter({ hasText: '沿岸观察' })).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: '管理标签' }).click()
  await page.getByRole('textbox', { name: '新标签' }).fill('自然')
  await page.getByRole('textbox', { name: '新标签' }).press('Enter')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('status')).toHaveText('本地已保存')
  await page.getByRole('navigation', { name: '标签' }).getByRole('button', { name: /自然/ }).click()
  await expect(page.getByRole('option')).toHaveCount(1)
  await expect(page.getByRole('option')).toContainText('沿岸观察')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '更换页面图标' }).click()
  await page.getByRole('menuitem', { name: '图标 🌿' }).click()
  await expect(page.locator('.page-icon')).toHaveText('🌿')
  await page.getByRole('button', { name: '页面样式' }).click()
  await page.getByRole('menuitem', { name: '衬线', exact: true }).click()
  await expect(page.locator('.page-canvas')).toHaveAttribute('data-font', 'serif')
  await tabs.getByRole('button', { name: welcome, exact: true }).click()
  await expect(page.locator('.page-canvas')).toHaveAttribute('data-font', 'sans')
  await tree.getByRole('button', { name: '收起 ' + welcome }).click()
  await expect(tree.getByRole('button', { name: '沿岸观察', exact: true })).toHaveCount(0)
  await tabs.getByRole('button', { name: /沿岸观察/ }).first().click()
  await expect(tree.getByRole('button', { name: /沿岸观察/ }).first()).toBeVisible()
  await expect(page.locator('.page-canvas')).toHaveAttribute('data-font', 'serif')
  await page.getByRole('button', { name: '更多页面操作' }).click()
  await page.getByRole('menuitem', { name: '移入回收站' }).click()
  await expect(title).toHaveValue(welcome)
  await page.getByRole('button', { name: /回收站/ }).click()
  await page.getByRole('option').filter({ hasText: '沿岸观察' }).click()
  await expect(title).toHaveValue('沿岸观察')
  await expect(page.getByRole('article')).toContainText('新的贝壳')
  await tree.getByRole('button', { name: '沿岸观察', exact: true }).hover()
  await tree.getByRole('button', { name: '更多操作 沿岸观察' }).click()
  await page.getByRole('menuitem', { name: '移入回收站' }).click()
  await page.getByRole('button', { name: /回收站/ }).click()
  await page.getByRole('button', { name: '永久删除 沿岸观察' }).click()
  await page.getByRole('button', { name: '永久删除', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('回收站是空的')
  await page.keyboard.press('Escape')
  await expect(tree).not.toContainText('沿岸观察')
})

test('isolated vault creation, recent switch, directory open and failed switch', async ({ desktop: { app, page }, root }) => {
  const other = join(root, 'other')
  mkdirSync(other)
  const title = page.getByRole('textbox', { name: '文档标题' })
  const dialog = page.getByRole('dialog')
  const selector = page.getByRole('button', { name: '切换知识库', exact: true })
  await expect(title).toHaveValue(welcome)
  expect(await app.evaluate(({ app }) => app.getPath('userData'))).toContain(join('vault', '.hjmnote', 'profile'))
  await page.keyboard.press(modifier + '+n')
  await title.fill('只在原知识库')
  await page.keyboard.press(modifier + '+Shift+o')
  await expect(dialog).toContainText('我的知识库')
  // Supply only the operating system's folder-picker responses. All vault operations are real.
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => {
      const path = paths.shift()
      return { canceled: !path, filePaths: path ? [path] : [] }
    }
  }, [other, join(root, 'missing'), other])
  await dialog.getByRole('button', { name: '新建知识库' }).click()
  await dialog.getByRole('textbox', { name: '知识库名称' }).fill('留白手记')
  await dialog.getByRole('button', { name: '创建并打开' }).click()
  await expect(selector).toContainText('留白手记')
  const tree = page.getByRole('navigation', { name: '文档树' })
  await expect(tree).not.toContainText('只在原知识库')
  await selector.click()
  await dialog.getByRole('button', { name: /我的知识库/ }).click()
  await expect(selector).toContainText('我的知识库')
  await expect(tree).toContainText('只在原知识库')
  await selector.click()
  await dialog.getByRole('button', { name: '打开已有知识库' }).click()
  await expect(dialog.getByRole('alert')).toContainText('没有找到知识库')
  await dialog.getByRole('button', { name: '打开已有知识库' }).click()
  await expect(selector).toContainText('留白手记')
  await expect(tree).not.toContainText('只在原知识库')
  await selector.click()
  await dialog.getByRole('button', { name: '打开已有知识库' }).click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
})

test('quit with a pending draft immediately, then restore the saved note and preferences', async ({ root }) => {
  const vault = join(root, 'restart')
  const first = await launch(vault)
  const title = first.page.getByRole('textbox', { name: '文档标题' })
  const content = '## 输入测试\n退出前的最后一行，不能丢失。'
  try {
    await expect(title).toHaveValue(welcome)
    await first.page.keyboard.press(modifier + '+k')
    await first.page.getByRole('combobox').fill('深邃暗黑')
    await first.page.keyboard.press('Enter')
    await expect(first.page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
    await first.page.keyboard.press(modifier + '+i')
    await first.page.keyboard.press(modifier + '+n')
    await title.fill('重启验证')
    await title.press('Enter')
    await first.page.getByRole('textbox', { name: '文档正文' }).fill(content)
    await expect(first.page.getByRole('status')).toHaveText('保存中…')
    const closed = first.app.waitForEvent('close', { timeout: 8_000 })
    await first.app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    await closed
    expect(first.errors).toEqual([])
  } finally {
    if (!first.page.isClosed()) await first.app.close()
  }

  const { app, page, errors } = await launch(vault)
  try {
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
    await expect(page.locator('.inspector-frame')).toHaveCSS('width', '0px')
    await page.keyboard.press(modifier + '+Shift+f')
    await page.getByRole('combobox').fill('最后一行')
    await expect(page.getByRole('option')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('textbox', { name: '文档标题' })).toHaveValue('重启验证')
    await page.keyboard.press(modifier + '+e')
    await expect(page.getByRole('textbox', { name: '文档正文' })).toHaveValue(content)
    expect(errors).toEqual([])
  } finally { await app.close() }
})

test('the fallback driver writes a portable vault that reopens with built-in SQLite', async ({ root }) => {
  const vault = join(root, 'portable')
  const entry = join(root, 'without-builtin.mjs')
  // Electron's GUI process ignores --no-experimental-sqlite. Only hide the built-in lookup
  // in this temporary process. The exact production entry and both drivers run unmodified.
  writeFileSync(entry, [
    'const builtin = process.getBuiltinModule.bind(process)',
    "process.getBuiltinModule = name => name === 'node:sqlite' ? undefined : builtin(name)",
    'await import(' + JSON.stringify(pathToFileURL(resolve('out/main/index.js')).href) + ')'
  ].join('\n'))
  const driver = ({ app }: Desktop) => app.evaluate(() => {
    const { createRequire } = process.getBuiltinModule('node:module')
    const cache = createRequire(process.cwd() + '/package.json').cache
    return {
      builtinAvailable: !!process.getBuiltinModule('node:sqlite')?.DatabaseSync,
      fallbackLoaded: Object.keys(cache).some(path => path.includes('better-sqlite3'))
    }
  })
  const compat = await launch(vault, entry)
  let id: string
  try {
    await expect(compat.page.getByRole('textbox', { name: '文档标题' })).toHaveValue(welcome)
    expect(await driver(compat)).toEqual({ builtinAvailable: false, fallbackLoaded: true })
    id = await compat.page.evaluate(async () => {
      const page = await window.hjmnote.documents.create({ title: '林间小径', plainText: '松涛掠过山脊。 Woodlands' })
      return page.id
    })
    for (const term of ['涛', '山脊', '松涛掠过', 'woodlands']) {
      const results = await compat.page.evaluate(q => window.hjmnote.search.query(q), term)
      expect(results.map(item => item.id)).toEqual([id])
    }
    expect(compat.errors).toEqual([])
  } finally { await compat.app.close() }

  const native = await launch(vault)
  try {
    await expect(native.page.getByRole('textbox', { name: '文档标题' })).toHaveValue(welcome)
    expect(await driver(native)).toEqual({ builtinAvailable: true, fallbackLoaded: false })
    await native.page.keyboard.press(modifier + '+Shift+f')
    await native.page.getByRole('combobox').fill('山脊')
    await expect(native.page.getByRole('option')).toContainText('林间小径')
    await native.page.keyboard.press('Enter')
    await expect(native.page.getByRole('article')).toContainText('Woodlands')
    expect(await native.page.evaluate(async key => (await window.hjmnote.documents.get(key))?.revision, id)).toBe(1)
    expect(native.errors).toEqual([])
  } finally { await native.app.close() }
})

test('keyboard navigation, quick actions, daily reuse and reduced motion', async ({ desktop: { page } }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  const title = page.getByRole('textbox', { name: '文档标题' })
  const tabs = page.getByRole('navigation', { name: '打开的标签页' })
  await expect(title).toHaveValue(welcome)
  await page.getByRole('button', { name: /全局搜索.*查找标题/ }).click()
  await page.getByRole('combobox').fill('笔记')
  await expect(page.locator('.search-result').nth(1)).toBeVisible()
  const hit = page.locator('.search-result[data-selected="true"] h3')
  const initial = await hit.innerText()
  await page.keyboard.press('ArrowDown')
  await expect(hit).not.toHaveText(initial)
  const selected = await hit.innerText()
  await page.keyboard.press('ArrowUp')
  await expect(hit).toHaveText(initial)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(title).toHaveValue(selected)
  await expect(tabs.locator('.doc-tab')).toHaveCount(1)

  await page.getByRole('button', { name: '今日日记', exact: true }).click()
  await expect(title).toHaveValue(/^\d{4}-\d{2}-\d{2}$/)
  await page.keyboard.press(modifier + '+Shift+d')
  await expect(tabs.locator('.doc-tab')).toHaveCount(2)
  await page.getByRole('button', { name: '更多页面操作' }).click()
  await page.getByRole('menuitem', { name: '移入回收站' }).click()
  await expect(title).toHaveValue(selected)
  await page.keyboard.press(modifier + '+Shift+d')
  await expect(page.getByRole('textbox', { name: '文档正文' })).toHaveValue('## 今日记录\n\n\n## 想法与灵感\n')
  await expect(tabs.locator('.doc-tab')).toHaveCount(2)
  await page.keyboard.press(modifier + '+w')
  await expect(title).toHaveValue(selected)
  await page.keyboard.press(modifier + '+w')
  await expect(page.getByRole('heading', { name: '从一篇笔记开始' })).toBeVisible()
  await page.keyboard.press(modifier + '+k')
  await page.getByRole('combobox').fill('欢迎使用')
  await page.keyboard.press('Enter')
  await expect(title).toHaveValue(welcome)
  await page.keyboard.press(modifier + '+Shift+Backslash')
  await expect(page.locator('.inspector-frame')).toHaveCSS('width', '0px')
  await expect(page.locator('.side-frame')).toHaveCSS('width', '0px')
})

test('palette controls page appearance, inspector panels and tag navigation by keyboard', async ({ desktop: { page } }) => {
  const canvas = page.locator('.page-canvas')
  await expect(page.getByRole('textbox', { name: '文档标题' })).toHaveValue(welcome)
  const execute = async (keyword: string) => {
    await page.keyboard.press(modifier + '+k')
    await page.getByRole('combobox').fill(keyword)
    const selected = page.locator('[cmdk-item][data-selected="true"]')
    await expect(selected).toContainText(keyword)
    await page.keyboard.press('Enter')
  }
  await execute('等宽')
  await expect(canvas).toHaveAttribute('data-font', 'mono')
  await execute('全宽显示')
  await expect(canvas).toHaveAttribute('data-full', 'true')
  await execute('移除封面')
  await expect(page.locator('.mountains')).toHaveCount(0)
  await execute('添加封面')
  await expect(page.locator('.mountains')).toBeVisible()
  await page.keyboard.press(modifier + '+i')
  await page.keyboard.press(modifier + '+Shift+Backslash')
  await execute('查看页面信息')
  await expect(page.getByRole('tabpanel')).toContainText('UUIDv7')
  await expect(page.locator('.inspector-frame')).toHaveCSS('width', '280px')
  await execute('查看页面连接')
  await expect(page.getByRole('tabpanel')).toContainText('反向链接')
  await execute('入门指南')
  await expect(page.getByRole('dialog', { name: '# 入门指南' })).toBeVisible()
  await expect(page.getByRole('option')).toHaveCount(3)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('long draft, heading navigation, rapid tab switches and latest-query wins', async ({ desktop: { page } }) => {
  const title = page.getByRole('textbox', { name: '文档标题' })
  const body = page.getByRole('textbox', { name: '文档正文' })
  const tabs = page.getByRole('navigation', { name: '打开的标签页' })
  const query = page.getByRole('combobox')
  const paragraph = '长文档布局与即时保存。A paragraph with mixed punctuation. '.repeat(4)
  const longText = ['## 第一节', ...Array<string>(140).fill(paragraph),
    '## 第二节', ...Array<string>(140).fill(paragraph), '## 结尾', '星河倒影'].join('\n')
  await expect(title).toHaveValue(welcome)
  await page.keyboard.press(modifier + '+n')
  await title.fill('第一篇手稿')
  await title.press('Enter')
  await body.fill(longText)
  await page.keyboard.press(modifier + '+n')
  await title.fill('第二篇手稿')
  await title.press('Enter')
  await body.fill('这里不能出现第一篇的正文。')
  await tabs.getByRole('button', { name: '第一篇手稿', exact: true }).click()
  await expect(title).toHaveValue('第一篇手稿')
  await page.getByRole('button', { name: '第二节', exact: true }).click()
  await expect(page.getByRole('heading', { name: '第二节' })).toBeInViewport()

  await page.keyboard.press(modifier + '+e')
  await expect(body).toHaveValue(longText)
  await page.getByRole('button', { name: '结尾', exact: true }).click()
  await expect.poll(() => body.evaluate(el => (el as HTMLTextAreaElement).selectionStart))
    .toBe(longText.indexOf('## 结尾'))
  await page.keyboard.press(modifier + '+Shift+f')
  await query.fill('手稿')
  await query.fill('星河倒影')
  await expect(page.locator('.search-result')).toHaveCount(1)
  await expect(page.locator('.search-result h3')).toHaveText('第一篇手稿')
  await expect(page.locator('.search-result mark')).toHaveText('星河倒影')
  await page.keyboard.press('Escape')
  await tabs.getByRole('button', { name: '第二篇手稿', exact: true }).click()
  await expect(page.getByRole('article')).toHaveText('这里不能出现第一篇的正文。')
  await page.keyboard.press(modifier + '+Shift+f')
  await query.fill('本地优先')
  await expect(page.locator('.search-result').first()).toBeVisible()
  await query.fill('不存在的文本 ' + Date.now())
  await expect(page.getByRole('dialog')).toContainText('没有匹配的文档')
})
