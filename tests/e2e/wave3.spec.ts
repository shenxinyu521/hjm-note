import { expect, type Page } from '@playwright/test'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { body, capture as screenshot, command, launch, modifier, saved, studio, test, title, welcome, writeSections, type Desktop } from './desktop'

const showcase = '知识架构空间板'
const lineStart = modifier === 'Meta' ? 'Meta+ArrowLeft' : 'Home'
const lineEnd = modifier === 'Meta' ? 'Meta+ArrowRight' : 'End'

function capture(page: Page, name: string) {
  return screenshot(page, name, 'w3')
}

async function closeDialog(page: Page, name: string) {
  const dialog = page.getByRole('dialog', { name, exact: true })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
}

test('showcase canvas, sticky and connector persist, live TipTap cards sync in both directions', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop, 1520, 960)
  const boards = page.getByRole('tree', { name: '知识目录' })
  const sidebar = page.getByRole('complementary', { name: '侧边栏' })
  const disclosure = sidebar.getByRole('button', { name: '知识目录', exact: true })
  await disclosure.click()
  await expect(boards).toHaveCount(0)
  await disclosure.click()
  await page.keyboard.press(modifier + '+i')
  await expect(page.locator('.inspector-frame')).toHaveCSS('width', '0px')
  await boards.getByRole('treeitem', { name: showcase }).click()
  const stage = page.getByRole('application', { name: '无限画布' })
  const card = stage.locator('.cv-live').filter({ has: page.getByRole('heading', { name: '知识库架构', exact: true }) })
  await expect(card).toContainText('Local-first')
  await expect(stage.locator('.cv-node[data-kind=sticky]')).toHaveCount(2)
  await expect(stage.locator('.cv-link')).toHaveCount(4)
  await expect(page.locator('.cv-map')).toBeVisible()
  await expect(page.locator('.cv-dock')).toBeVisible()
  await capture(page, '01-canvas-warm')

  await card.click()
  await card.getByRole('button', { name: '展开编辑' }).click()
  const expanded = page.locator('.cv-expanded')
  const editor = expanded.locator('.ProseMirror')
  await expect(editor).toHaveAttribute('contenteditable', 'true')
  await editor.locator('h2').first().click()
  await page.keyboard.press(lineEnd)
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('每一张卡片，都能回到它最初的语境。')
  await saved(page)
  await expect(editor).toContainText('最初的语境')
  await capture(page, '02-canvas-live-card-edit')
  await expanded.getByRole('button', { name: '收起编辑' }).click()
  await expect(expanded).toHaveCount(0)
  await expect(card).toContainText('最初的语境')
  await stage.focus()
  await page.keyboard.press('Escape')
  await command(page, '深邃暗黑')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await capture(page, '03-canvas-dark')

  await page.locator('.cv-dock').getByRole('button', { name: '便签' }).click()
  const bounds = (await stage.boundingBox())!
  await stage.click({ position: { x: bounds.width * .47, y: bounds.height * .75 } })
  const note = stage.getByRole('textbox', { name: '便签文字' })
  await note.fill('阅读线索\n让问题带着笔记继续生长。')
  await note.press(modifier + '+Enter')
  const sticky = stage.locator('.cv-node').filter({ hasText: '阅读线索' })
  await page.locator('.cv-dock').getByRole('button', { name: '连线', exact: true }).click()
  await sticky.click()
  await stage.locator('.cv-node[data-kind=shape]').click()
  await expect(stage.locator('.cv-link')).toHaveCount(5)
  await saved(page)
  await page.reload()
  await expect(sticky).toBeVisible()
  await expect(stage.locator('.cv-link')).toHaveCount(5)
  await card.click()
  await card.getByRole('button', { name: '打开页面' }).click()
  await expect(title(page)).toHaveValue('知识库架构')
  await expect(body(page)).toContainText('最初的语境')
  await page.keyboard.press(modifier + '+e')
  await body(page).locator('h2').first().click()
  await page.keyboard.press(lineEnd)
  await page.keyboard.insertText(' · 新线索')
  await saved(page)
  await page.getByRole('tab', { name: showcase }).click()
  await expect(card).toContainText('新线索')
  await expect(card).toContainText('最初的语境')
})

test('a new board renames, shares edits across split panes and embeds a real referenced block', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop, 1520, 960)
  await command(page, '新建白板')
  const board = page.locator('.wb-leaf[data-active=true] .cv-board')
  const name = board.getByRole('textbox', { name: '白板标题' })
  await name.fill('街角观察')
  await name.press('Enter')
  await expect(page.getByRole('tab', { name: '街角观察' })).toBeVisible()
  await saved(page)
  await page.keyboard.press(modifier + '+Shift+r')
  await expect(page.locator('.cv-board')).toHaveCount(2)
  await command(page, '便签')
  await expect(board.locator('.cv-stage')).toHaveAttribute('data-tool', 'sticky')
  await board.locator('.cv-stage').focus()
  await page.keyboard.press('Enter')
  await board.locator('.cv-inline').fill('共同的白板')
  await page.keyboard.press(modifier + '+Enter')
  await expect(page.locator('.cv-text').filter({ hasText: '共同的白板' })).toHaveCount(2)
  await saved(page)
  await page.locator('.cv-stage').last().click({ position: { x: 64, y: 160 } })
  await page.keyboard.press(modifier + '+w')
  await expect(page.locator('.cv-board')).toHaveCount(1)
  await board.getByRole('button', { name: '嵌入文档或块' }).click()
  const picker = board.getByRole('dialog', { name: '嵌入知识库内容' })
  await picker.getByRole('button', { name: '内容块', exact: true }).first().click()
  await picker.getByRole('combobox').fill('本地知识工作室')
  await picker.getByRole('option').filter({ hasText: welcome }).first().click()
  const block = board.locator('[data-kind=block_card] .cv-live')
  await expect(block).toContainText('本地知识工作室')
  await block.click()
  await block.getByRole('button', { name: '展开编辑' }).click()
  await expect(board.locator('.cv-body .ed-content')).toHaveAttribute('contenteditable', 'true')
  await expect(board.locator('.cv-body')).toHaveAttribute('style', /--cv-source-top/)
  await board.getByRole('button', { name: '收起编辑' }).click()
  await expect(board.locator('.cv-expanded')).toHaveCount(0)
  await command(page, '打开白板')
  await page.getByRole('option').filter({ hasText: showcase }).click()
  await expect(name).toHaveValue(showcase)
  await expect(page.locator('.inspector-body')).toContainText('引用文档')
  await page.reload()
  await expect(page.getByRole('tab', { name: '街角观察' })).toBeVisible()
  await page.getByRole('tab', { name: '街角观察' }).click()
  await expect(block).toContainText('本地知识工作室')
})


test('version checkpoints, split diff, restore and the safety copy preserve both versions', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop, 1440, 920)
  const name = '城市漫步 · 冬日声景'
  await page.keyboard.press(modifier + '+n')
  await title(page).fill(name)
  await title(page).press('Enter')
  await writeSections(page, [
    ['渡口清晨', '天刚亮，江面上的第一班渡轮离开码头。'],
    ['沿街的店铺', '铁门缓缓卷起，热气从窗口涌出来。'],
    ['桥下', '一辆电车在桥上经过。'],
    ['下一次散步', '带上录音机，重走这条路。']
  ])
  await saved(page)
  const docId = (await page.locator('.document-stage').getAttribute('data-doc'))!
  await page.getByRole('tab', { name: '历史', exact: true }).click()
  const panel = page.locator('.pt-history-panel')
  await expect(panel.locator('[data-reason=auto]').first()).toBeVisible()
  await panel.getByRole('button', { name: '创建快照' }).click()
  await panel.getByRole('textbox', { name: '快照名称' }).fill('晨间初稿')
  await panel.getByRole('button', { name: '保存快照' }).click()
  await expect(panel.locator('[data-reason=manual]')).toContainText('晨间初稿')
  await expect(panel.getByRole('status')).toContainText('已创建快照')
  for (const [from, to] of [
    ['天刚亮', '六点半，渡轮的汽笛声穿过薄雾。'],
    ['一辆电车', '电车驶过桥面，轮轨声落进河水。'],
    ['带上录音机', '傍晚原路返回，录下两岸的回声。']
  ] as const) {
    await body(page).locator('p').filter({ hasText: from }).click()
    await page.keyboard.press(lineStart)
    await page.keyboard.press('Shift+' + lineEnd)
    await page.keyboard.insertText(to)
  }
  await saved(page)
  await page.getByRole('button', { name: '更多页面操作' }).click()
  await page.getByRole('menuitem', { name: /查看版本历史/ }).click()
  const dialog = page.getByRole('dialog', { name: '版本历史', exact: true })
  await dialog.locator('.pt-entry').filter({ hasText: '晨间初稿' }).click()
  await dialog.getByRole('radio', { name: '并排' }).click()
  const diff = dialog.locator('.pt-code[data-split=true]')
  await expect(diff.locator('[data-kind=remove]')).toHaveCount(3)
  await expect(diff.locator('[data-kind=add]')).toHaveCount(3)
  await expect(diff).toContainText('汽笛声穿过薄雾')
  const header = (await dialog.locator('.pt-compare-labels span').last().boundingBox())!
  const column = (await diff.getByRole('row').first().getByRole('cell').last().boundingBox())!
  expect(Math.abs(header.x - column.x)).toBeLessThanOrEqual(1)
  await capture(page, '04-version-history-diff')
  await dialog.getByRole('button', { name: '下一处改动' }).click()
  await expect(dialog.locator('.pt-change')).toContainText('第 2 / 3')
  await dialog.getByRole('button', { name: '恢复到此版本' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '确认恢复' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(title(page)).toHaveValue(name)
  await expect(body(page)).toContainText('天刚亮')
  await expect(body(page)).not.toContainText('汽笛声穿过薄雾')
  await expect(panel.locator('[data-reason=pre_restore]')).toContainText('恢复前备份')
  const beforeRestore = await page.evaluate(async id => {
    const { history } = window.hjmnote
    const copy = (await history.list(id)).find(item => item.reason === 'pre_restore')
    return copy && history.get(copy.id)
  }, docId)
  expect(beforeRestore?.plainText).toContain('录下两岸的回声')
  await command(page, '创建版本快照')
  await dialog.getByRole('textbox', { name: '快照名称' }).fill('校对留存')
  await dialog.getByRole('button', { name: '保存快照' }).click()
  await expect(dialog.getByRole('status')).toContainText('已创建快照')
  await closeDialog(page, '版本历史')
  await expect(panel).toContainText('校对留存')
  await page.reload()
  await expect(body(page)).toContainText('带上录音机')
  await expect(body(page)).not.toContainText('录下两岸的回声')
})

test('imports real Obsidian images and Notion rows, then exports MD, HTML, printed PDF and a vault backup', async ({ desktop, root }) => {
  const { app, page } = desktop
  const obsidian = join(root, '旅行手记')
  const notion = join(root, 'Notion')
  const target = join(root, '单篇')
  const vault = join(root, '备份')
  for (const folder of [obsidian, notion, target, vault]) mkdirSync(folder)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
  const original = '---\ntags: [海岛, 观察]\n---\n## 海岸线\n\n礁石旁，白鹭正在等潮。\n\n![潮间带](海滩.png)'
  writeFileSync(join(obsidian, '海滩.png'), png)
  writeFileSync(join(obsidian, '海边札记.md'), original)
  writeFileSync(join(notion, '阅读计划 70029cdbcc7d4485badd6041b1006a85.md'), '## 阅读小组\n\n每月共读一本书。')
  writeFileSync(join(notion, '一起读书.csv'), 'Name,作者,月份\r\n飞鸟集,泰戈尔,一月\r\n草叶集,惠特曼,二月')
  // Replace the native chooser only. Parsing, persistence, printToPDF and all filesystem I/O are real.
  await app.evaluate(({ dialog }, { folders, files }) => {
    dialog.showOpenDialog = async () => {
      const folder = folders.shift()
      return { canceled: !folder, filePaths: folder ? [folder] : [] }
    }
    dialog.showSaveDialog = async (...args: unknown[]) => {
      const options = args.at(-1)
      const filePath = files.shift()
      if (!options || typeof options !== 'object' || !('defaultPath' in options) || !filePath?.endsWith(String(options.defaultPath))) {
        throw new Error('保存对话框的默认文件名或扩展名不匹配')
      }
      return { canceled: false, filePath }
    }
  }, { folders: [obsidian, notion, vault], files: ['md', 'html', 'pdf'].map(ext => join(target, '海边札记.' + ext)) })

  await studio(desktop, 1440, 920)
  await command(page, '导入 Obsidian')
  const transfer = page.getByRole('dialog', { name: '导入与导出', exact: true })
  await transfer.getByRole('radio', { name: /Obsidian Vault/ }).click()
  await capture(page, '05-import-export-modal')
  const folder = transfer.getByRole('button', { name: '选择文件夹', exact: true })
  await folder.click()
  await expect(transfer.locator('.pt-folder')).toContainText(obsidian)
  await transfer.getByRole('button', { name: '开始导入' }).click()
  const result = transfer.getByRole('region', { name: '导入结果' })
  await expect(result.locator('dd')).toHaveText(['1', '0', '1', '0'])
  await transfer.getByRole('button', { name: '继续导入' }).click()
  await transfer.getByRole('radio', { name: /Notion 导出包/ }).click()
  await folder.click()
  await transfer.getByRole('button', { name: '开始导入' }).click()
  await expect(result.locator('dd')).toHaveText(['1', '1', '0', '0'])
  await closeDialog(page, '导入与导出')
  await expect(page.getByRole('treeitem', { name: '阅读计划', exact: true })).toBeVisible()
  await expect(page.getByRole('treeitem', { name: '一起读书' })).toHaveAttribute('data-entity', 'database')
  const rows = await page.evaluate(async () => {
    const api = window.hjmnote.databases
    const table = (await api.list()).find(item => item.title === '一起读书')
    return table && (await api.get(table.id))?.rows.map(row => row.title)
  })
  expect(rows).toEqual(['飞鸟集', '草叶集'])
  await page.getByRole('treeitem', { name: '海边札记', exact: true }).click()
  await expect(title(page)).toHaveValue('海边札记')
  await expect(body(page)).toContainText('白鹭正在等潮')
  await expect(page.locator('.page-metadata')).toContainText('海岛')
  await expect(body(page).locator('img')).toHaveJSProperty('naturalWidth', 1)
  await page.getByRole('button', { name: '更多页面操作' }).click()
  await page.getByRole('menuitem', { name: /导出文档/ }).click()
  await expect(transfer.getByRole('tab', { name: '导出当前文档' })).toHaveAttribute('aria-selected', 'true')
  await expect(transfer.getByRole('textbox', { name: '文件名' })).toHaveValue('海边札记')
  for (const [name, ext] of [[/Markdown/, 'md'], [/精美网页/, 'html'], [/印刷级/, 'pdf']] as const) {
    await transfer.getByRole('radio', { name }).click()
    await transfer.getByRole('button', { name: '选择保存位置并导出' }).click()
    await expect(transfer.locator('.pt-toast')).toContainText('海边札记.' + ext)
  }
  const md = readFileSync(join(target, '海边札记.md'), 'utf8')
  expect(md).toContain('![潮间带](assets/')
  expect(md).toContain('海岛')
  expect(readFileSync(join(target, 'assets', readdirSync(join(target, 'assets'))[0]!))).toEqual(png)
  const html = readFileSync(join(target, '海边札记.html'), 'utf8')
  expect(html).toContain('data:image/png;base64,' + png.toString('base64'))
  expect(html).toContain('白鹭正在等潮')
  const pdf = readFileSync(join(target, '海边札记.pdf'))
  expect(pdf.length).toBeGreaterThan(3000)
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
  expect(pdf.subarray(-16).toString()).toContain('%%EOF')
  await transfer.getByRole('tab', { name: '导出全库备份' }).click()
  await transfer.getByRole('button', { name: '选择文件夹并导出' }).click()
  await expect(transfer.locator('.pt-toast')).toContainText(/已导出 \d+ 篇文档和 1 个附件/)
  const files = readdirSync(vault, { recursive: true, encoding: 'utf8' })
  expect(files).toContain('海边札记.md')
  expect(files.some(file => file.endsWith('飞鸟集.md'))).toBe(true)
  expect(files.some(file => file.startsWith('assets/') && file.endsWith('.png'))).toBe(true)
  expect(readFileSync(join(obsidian, '海边札记.md'), 'utf8')).toBe(original)
  expect(readFileSync(join(obsidian, '海滩.png'))).toEqual(png)
  await closeDialog(page, '导入与导出')
})

async function visibleCapture({ app }: Desktop) {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(win =>
    win.webContents.getURL().endsWith('#quick-capture') && win.isVisible()))
}

async function menuEntries({ app }: Desktop) {
  return app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.flatMap(group =>
    group.submenu?.items.map(item => ({ label: item.label, key: item.accelerator })) ?? []) ?? [])
}

test('standalone quick capture syncs theme, tagged daily content and drafts without loading a second studio', async ({ desktop }) => {
  const { app, page, errors } = desktop
  await studio(desktop, 1440, 920)
  await page.getByRole('button', { name: '今日日记', exact: true }).click()
  await expect(title(page)).toHaveValue(/^\d{4}-\d{2}-\d{2}$/)
  const daily = (await page.locator('.document-stage').getAttribute('data-doc'))!
  const oldText = await body(page).innerText()
  const menu = await menuEntries(desktop)
  expect(menu.map(entry => entry.label)).toEqual(expect.arrayContaining([
    '闪念速记', '偏好设置…', '版本历史', '导入与导出…', '新建白板'
  ]))
  expect(menu.find(entry => entry.label === '闪念速记')?.key).toBe('CmdOrCtrl+Shift+N')
  // Daily notes open in edit mode. Switching to the panel must commit a live draft before appending.
  await expect(body(page)).toHaveAttribute('contenteditable', 'true')
  await body(page).press(modifier + (modifier === 'Meta' ? '+ArrowDown' : '+End'))
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('打开速记之前的日记草稿')
  await expect(page.locator('.sidebar-foot [role=status]')).toHaveText('保存中…')
  const nextWindow = app.waitForEvent('window', { timeout: 8000 })
  await page.keyboard.press(modifier + '+Shift+n')
  const panel = await nextWindow
  panel.on('pageerror', error => errors.push(error.message))
  panel.on('console', event => { if (event.type() === 'error') errors.push(event.text()) })
  const draft = panel.getByRole('textbox', { name: '速记内容' })
  await expect(panel).toHaveURL(/#quick-capture$/)
  await expect(draft).toBeFocused()
  await expect.poll(() => visibleCapture(desktop)).toBe(true)
  await expect(panel.locator('.workspace, .wb-leaf, .sidebar')).toHaveCount(0)
  expect(await panel.evaluate(() => performance.getEntriesByType('resource')
    .filter(item => /\/(workspace|editor|prosemirror)-[^/]*\.js$/.test(item.name)).length)).toBe(0)
  expect(await panel.evaluate(() => 'documents' in window.hjmnote)).toBe(false)
  expect(await panel.evaluate(() => Object.keys(window.hjmnote.tasks).sort())).toEqual(['list', 'toggle'])
  await expect(panel.getByRole('button', { name: '目标位置：今日日记' })).toBeVisible()
  await draft.fill('给下次散步留一个问题\n同一条街道，清晨和黄昏的声音有什么不同？')
  const tags = panel.getByRole('textbox', { name: '添加标签' })
  await tags.fill('灵感 城市观察')
  await tags.press('Enter')
  await expect(panel.locator('.ds-chip')).toHaveCount(2)
  await capture(panel, '06-quick-capture')
  await draft.press(modifier + '+Enter')
  await expect(body(page)).toContainText('清晨和黄昏的声音')
  await expect(page.locator('.page-metadata')).toContainText('城市观察')
  await expect.poll(() => visibleCapture(desktop)).toBe(false)
  const stored = await page.evaluate(id => window.hjmnote.documents.get(id), daily)
  expect(stored?.tags.map(tag => tag.name)).toEqual(expect.arrayContaining(['灵感', '城市观察']))
  expect(stored?.plainText.match(/给下次散步留一个问题/g)).toHaveLength(1)
  expect(stored?.plainText).toMatch(/今日记录[\s\S]+给下次散步留一个问题[\s\S]+想法与灵感[\s\S]+明日计划[\s\S]+打开速记之前的日记草稿/)
  const updatedText = await body(page).innerText()
  for (const line of oldText.split('\n').filter(Boolean)) expect(updatedText).toContain(line)
  expect(updatedText).toContain('打开速记之前的日记草稿')
  await command(page, '深邃暗黑')
  await expect(panel.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await page.evaluate(() => window.hjmnote.window.openQuickCapture())
  await expect.poll(() => visibleCapture(desktop)).toBe(true)
  await expect(draft).toHaveValue('')
  await draft.fill('保留一段还没写完的想法')
  await draft.press('Escape')
  await expect.poll(() => visibleCapture(desktop)).toBe(false)
  await page.evaluate(() => window.hjmnote.window.openQuickCapture())
  await expect.poll(() => visibleCapture(desktop)).toBe(true)
  await expect(draft).toHaveValue('保留一段还没写完的想法')
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const quick = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('#quick-capture'))
    const item = Menu.getApplicationMenu()?.items.flatMap(group => group.submenu?.items ?? [])
      .find(action => action.label === '关闭当前标签页')
    if (!quick || !item) throw new Error('缺少速记窗口或关闭菜单')
    item.click({}, quick, quick.webContents)
  })
  await expect.poll(() => visibleCapture(desktop)).toBe(false)
  await expect(page.locator('.document-stage')).toHaveAttribute('data-doc', daily)
  await page.evaluate(() => window.hjmnote.window.openQuickCapture())
  await expect.poll(() => visibleCapture(desktop)).toBe(true)
  await expect(draft).toHaveValue('保留一段还没写完的想法')
  await panel.getByRole('button', { name: '关闭速记' }).click()
  await expect.poll(() => visibleCapture(desktop)).toBe(false)

  await command(page, '闪念速记')
  const inline = page.getByRole('dialog', { name: '闪念速记' })
  await inline.getByRole('button', { name: /^目标位置：/ }).click()
  await page.getByRole('menuitemradio', { name: /新建文档/ }).click()
  await inline.getByRole('textbox', { name: '文档标题' }).fill('一份随身的声景地图')
  await inline.getByRole('textbox', { name: '速记内容' }).fill('从渡口走到桥下。 #街巷')
  await inline.getByRole('button', { name: /^保存/ }).click()
  await expect(inline).toHaveCount(0)
  await expect(page.locator('.document-stage')).toHaveAttribute('data-doc', daily)
  await page.getByRole('treeitem', { name: '一份随身的声景地图' }).click()
  await expect(body(page)).toContainText('从渡口走到桥下')
  await expect(page.locator('.page-metadata')).toContainText('街巷')
  await command(page, '闪念速记')
  await expect(inline.getByRole('textbox', { name: '速记内容' })).toHaveValue('')
  await closeDialog(page, '闪念速记')
})

test('preferences apply appearance, live CSS and plugin commands, and maintain the current vault', async ({ desktop, root }) => {
  const { page } = desktop
  await studio(desktop, 1440, 920)
  await page.keyboard.press(modifier + '+,')
  const prefs = page.getByRole('dialog', { name: '偏好设置', exact: true })
  await expect(prefs.locator('.ds-mini')).toHaveCount(3)
  await expect(prefs.locator('.ds-typesample')).toContainText('初冬的清晨')
  await capture(page, '07-settings-appearance')
  await prefs.getByRole('button', { name: '极简白' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'crisp-light')
  await prefs.getByRole('radio', { name: /书卷宋体/ }).click()
  await expect(page.locator('.page-canvas')).toHaveAttribute('data-font', 'serif')
  await prefs.getByRole('radio', { name: '舒展', exact: true }).click()
  await expect(page.locator('.page-canvas')).toHaveAttribute('data-font-size', 'lg')
  await prefs.getByRole('radio', { name: '疏朗', exact: true }).click()
  await expect(page.locator('.page-canvas')).toHaveAttribute('data-line-height', 'relaxed')
  await prefs.getByRole('switch', { name: '全宽阅读' }).click()
  await expect(page.locator('.page-canvas')).toHaveAttribute('data-full', 'true')
  await prefs.getByRole('button', { name: '深邃暗黑' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await prefs.getByRole('tab', { name: '自定义样式' }).click()
  await prefs.getByRole('button', { name: '新建片段' }).click()
  await prefs.getByRole('textbox', { name: '片段名称' }).fill('标题留白')
  const css = '.page-title { letter-spacing: 2.5px; }'
  await prefs.getByRole('textbox', { name: 'CSS 代码' }).fill(css)
  const styles = page.locator('#hjm-custom-styles')
  await expect(styles).toHaveJSProperty('textContent', css)
  await expect(title(page)).toHaveCSS('letter-spacing', '2.5px')
  await prefs.getByRole('button', { name: /保存片段/ }).click()
  const snippet = prefs.getByRole('switch', { name: '标题留白' })
  await expect(snippet).toHaveAttribute('aria-checked', 'true')
  await snippet.click()
  await expect(styles).toHaveCount(0)
  await expect(title(page)).not.toHaveCSS('letter-spacing', '2.5px')
  await snippet.click()
  await expect(title(page)).toHaveCSS('letter-spacing', '2.5px')

  const plugin = join(root, 'vault', '.hjmnote', 'plugins', 'reader')
  mkdirSync(plugin, { recursive: true })
  writeFileSync(join(plugin, 'reader.css'), ':root { --reader-inset: 24px; }')
  writeFileSync(join(plugin, 'manifest.json'), JSON.stringify({
    id: 'reader', name: '静读', version: '1.0.0', styles: 'reader.css',
    commands: [
      { id: 'create', label: '写一张阅读卡片', action: { type: 'create_note', payload: '读书札记' } },
      { id: 'excerpt', label: '添加摘录提示', action: { type: 'insert_text', payload: '这段话让我想起了' } },
      { id: 'light', label: '切换阅读纸张', action: { type: 'toggle_theme', payload: 'warm-paper' } },
      { id: 'today', label: '记录今天的阅读', action: { type: 'open_daily' } }
    ]
  }))
  await prefs.getByRole('tab', { name: '扩展插件' }).click()
  await prefs.getByRole('button', { name: '重新扫描', exact: true }).click()
  const enable = prefs.getByRole('switch', { name: '静读' })
  const inset = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--reader-inset').trim())
  await expect(enable).toHaveAttribute('aria-checked', 'false')
  await expect.poll(inset).toBe('')
  await enable.click()
  await expect(prefs.locator('.ds-plugin')).toContainText('已启用')
  await expect.poll(inset).toBe('24px')
  await prefs.getByRole('tab', { name: '知识库健康' }).click()
  await expect(prefs.locator('.ds-health')).toContainText('完整性正常')
  await prefs.getByRole('button', { name: '重建索引与压缩优化' }).click()
  await expect(prefs.locator('.ds-maintained')).toContainText(/已重建 [1-9]\d* 篇文档索引/)
  await capture(page, '08-settings-snippets-health')
  await closeDialog(page, '偏好设置')
  await command(page, '写一张阅读卡片')
  await expect(title(page)).toHaveValue('读书札记')
  await title(page).press('Enter')
  await expect(body(page)).toHaveAttribute('contenteditable', 'true')
  await command(page, '添加摘录提示')
  await expect(body(page)).toContainText('这段话让我想起了')
  await saved(page)
  await page.reload()
  await expect(body(page)).toContainText('这段话让我想起了')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await expect(styles).toHaveCount(1)
  await expect(title(page)).toHaveCSS('letter-spacing', '2.5px')
  await expect.poll(inset).toBe('24px')
  await command(page, '切换阅读纸张')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'warm-paper')
  await command(page, '记录今天的阅读')
  await expect(title(page)).toHaveValue(/^\d{4}-\d{2}-\d{2}$/)
  await command(page, '扩展插件')
  await enable.click()
  await expect.poll(inset).toBe('')
  await closeDialog(page, '偏好设置')
  await page.keyboard.press(modifier + '+k')
  await expect(page.getByRole('dialog', { name: '命令面板' })).not.toContainText('写一张阅读卡片')
  await closeDialog(page, '命令面板')
})

test('configured accelerators, draft ownership, and themes follow the active vault', async ({ desktop, root }) => {
  const { app, page } = desktop
  await studio(desktop)
  await page.getByRole('button', { name: '偏好设置', exact: true }).click()
  const prefs = page.getByRole('dialog', { name: '偏好设置', exact: true })
  await prefs.getByRole('tab', { name: '速记与快捷键' }).click()
  const recorder = prefs.getByRole('button', { name: '录制全局速记快捷键' })
  await recorder.click()
  await expect(recorder).toHaveAttribute('aria-pressed', 'true')
  await recorder.press(modifier + '+Alt+j')
  const readKey = async () => (await menuEntries(desktop)).find(item => item.label === '闪念速记')?.key
  await expect.poll(readKey).toBe('CmdOrCtrl+Alt+J')
  await prefs.getByRole('radio', { name: '灵感收集箱' }).click()
  await expect.poll(() => page.evaluate(() => window.hjmnote.desktop.getPreferences())).toMatchObject({
    defaultCaptureTarget: 'inbox', quickCaptureShortcut: 'CmdOrCtrl+Alt+J'
  })
  await closeDialog(page, '偏好设置')
  await command(page, '深邃暗黑')
  const opening = app.waitForEvent('window', { timeout: 8000 })
  await page.keyboard.press(modifier + '+Alt+j')
  const panel = await opening
  await expect(panel.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await expect(panel.getByRole('button', { name: '目标位置：灵感收集箱' })).toBeVisible()
  const draft = panel.getByRole('textbox', { name: '速记内容' })
  await draft.fill('原知识库的未提交草稿')
  await draft.press('Escape')
  await expect.poll(() => visibleCapture(desktop)).toBe(false)
  const other = join(root, '新空间')
  mkdirSync(other)
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, other)
  const chooser = page.getByRole('button', { name: '切换知识库', exact: true })
  await chooser.click()
  const switcher = page.getByRole('dialog')
  await switcher.getByRole('button', { name: '新建知识库' }).click()
  await switcher.getByRole('textbox', { name: '知识库名称' }).fill('新空间')
  await switcher.getByRole('button', { name: '创建并打开' }).click()
  await expect(chooser).toContainText('新空间')
  await expect.poll(() => panel.isClosed()).toBe(true)
  await expect.poll(readKey).toBe('CmdOrCtrl+Shift+N')
  await expect(page.locator('[role=tree] [role=treeitem][data-entity=canvas]')).toHaveCount(1)
  await expect(page.getByRole('treeitem', { name: showcase })).toHaveAttribute('data-entity', 'canvas')
  const second = app.waitForEvent('window', { timeout: 8000 })
  await page.evaluate(() => window.hjmnote.window.openQuickCapture())
  const fresh = await second
  await expect(fresh.getByRole('textbox', { name: '速记内容' })).toHaveValue('')
  await expect(fresh.getByRole('button', { name: '目标位置：今日日记' })).toBeVisible()
  await expect(fresh.locator('html')).toHaveAttribute('data-theme', 'warm-paper')
  await fresh.keyboard.press('Escape')
  await expect.poll(() => visibleCapture(desktop)).toBe(false)
  await chooser.click()
  await switcher.getByRole('button', { name: /我的知识库/ }).click()
  await expect(chooser).toContainText('我的知识库')
  await expect.poll(readKey).toBe('CmdOrCtrl+Alt+J')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await expect(page.locator('[role=tree] [role=treeitem][data-entity=canvas]')).toHaveCount(1)
})

test('compact studio and reduced motion keep the new tools within reach via the command palette', async ({ desktop }) => {
  const { page } = desktop
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await studio(desktop, 960, 620)
  async function fits(selector: string) {
    const element = page.locator(selector)
    await expect(element).toBeVisible()
    await expect.poll(() => element.evaluate(node => {
      const rect = node.getBoundingClientRect()
      return rect.left >= -1 && rect.top >= -1 && rect.right <= innerWidth + 1 &&
        rect.bottom <= innerHeight + 1 && node.scrollWidth <= node.clientWidth + 1
    }), { message: selector + ' stays inside the compact workbench' }).toBe(true)
  }
  await command(page, '极简白')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'crisp-light')
  await fits('.sidebar-foot')
  await fits('.inspector-tabs')
  await command(page, '偏好设置')
  await fits('.ds-settings')
  await closeDialog(page, '偏好设置')
  await command(page, '知识库健康检查')
  await expect(page.locator('.ds-health')).toContainText('完整性正常')
  await closeDialog(page, '偏好设置')
  await command(page, '查看版本历史')
  await fits('.pt-history')
  await closeDialog(page, '版本历史')
  for (const [label, tab] of [
    ['导入 Obsidian', '导入知识库'], ['导出当前文档', '导出当前文档'], ['导出全库 Markdown', '导出全库备份']
  ] as const) {
    await command(page, label)
    await fits('.pt-transfer')
    await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
    await closeDialog(page, '导入与导出')
  }
  await command(page, '闪念速记')
  await fits('.ds-capture')
  await closeDialog(page, '闪念速记')
  await command(page, showcase)
  await fits('.cv-dock')
  await fits('.cv-title')
  await fits('.inspector-body')
  await expect(page.locator('.cv-link')).toHaveCount(4)
  await page.getByRole('button', { name: '新建内容' }).click()
  await page.getByRole('menuitem', { name: '新建白板' }).click()
  await expect(page.getByRole('textbox', { name: '白板标题' })).toHaveValue('')
  await expect(page.locator('[role=tree] [role=treeitem][data-entity=canvas]')).toHaveCount(2)
})

test('native menu opens the board and an immediate application quit flushes an unfinished sticky draft', async ({ root }) => {
  const folder = join(root, 'board-restart')
  const first = await launch(folder)
  const text = '关窗前写下的最后一个想法'
  try {
    const { app, page } = first
    await expect(title(page)).toHaveValue(welcome)
    await app.evaluate(({ BrowserWindow, Menu }) => {
      const item = Menu.getApplicationMenu()?.items.flatMap(group => group.submenu?.items ?? [])
        .find(action => action.label === '新建白板')
      const window = BrowserWindow.getAllWindows()[0]!
      if (!item) throw new Error('缺少新建白板菜单')
      item.click({}, window, window.webContents)
    })
    const name = page.getByRole('textbox', { name: '白板标题' })
    await name.fill('窗口关闭测试')
    await name.press('Enter')
    const stage = page.getByRole('application', { name: '无限画布' })
    await stage.press('s')
    await stage.press('Enter')
    await stage.getByRole('textbox', { name: '便签文字' }).fill(text)
    await expect(page.locator('.sidebar-foot [role=status]')).toHaveText('保存中…')
    const closed = app.waitForEvent('close', { timeout: 8000 })
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()) })
    await closed
    expect(first.errors).toEqual([])
  } finally {
    if (!first.page.isClosed()) await first.app.close()
  }
  const { app, page, errors } = await launch(folder)
  try {
    await expect(page.getByRole('textbox', { name: '白板标题' })).toHaveValue('窗口关闭测试')
    await expect(page.locator('.cv-node[data-kind=sticky]')).toHaveText(text)
    await saved(page)
    expect(errors).toEqual([])
  } finally { await app.close() }
})
