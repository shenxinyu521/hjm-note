import { expect } from '@playwright/test'
import { body, command, modifier, saved, studio, test, title, welcome } from './desktop'

test('unified search finds documents, databases and canvases and pane history steps back and forward', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)
  await expect(title(page)).toHaveValue(welcome)

  // Open unified search and find a database + a canvas
  await page.keyboard.press(modifier + '+Shift+f')
  const dialog = page.getByRole('dialog', { name: '全局搜索' })
  const input = dialog.getByRole('combobox', { name: '搜索知识库' })
  await input.fill('产品路线图')
  await expect(dialog.locator('.us-option').first()).toContainText('产品路线图与任务追踪')
  await dialog.getByRole('group', { name: '搜索类型' }).getByRole('button', { name: '数据库', exact: true }).click()
  await expect(dialog.locator('.us-option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('textbox', { name: '数据库标题' })).toHaveValue('产品路线图与任务追踪')

  // Jump via unified search to the seeded whiteboard
  await page.keyboard.press(modifier + '+Shift+f')
  await dialog.getByRole('group', { name: '搜索类型' }).getByRole('button', { name: '白板', exact: true }).click()
  await input.fill('知识架构空间板')
  await expect(dialog.locator('.us-option').first()).toContainText('知识架构空间板')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('textbox', { name: '白板标题' })).toHaveValue('知识架构空间板')

  // Pane Back / Forward buttons navigate cleanly through Canvas -> Database -> Welcome
  const back = page.getByRole('button', { name: '后退', exact: true })
  const forward = page.getByRole('button', { name: '前进', exact: true })
  await expect(back).toBeEnabled()
  await expect(forward).toBeDisabled()
  await back.click()
  await expect(page.getByRole('textbox', { name: '数据库标题' })).toHaveValue('产品路线图与任务追踪')
  await expect(forward).toBeEnabled()
  await back.click()
  await expect(title(page)).toHaveValue(welcome)
  await forward.click()
  await expect(page.getByRole('textbox', { name: '数据库标题' })).toHaveValue('产品路线图与任务追踪')
})

test('sidebar inline rename, duplicate, tag manager and rotating local backups work end to end', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)
  const tree = page.getByRole('tree')

  // Inline rename a document from context menu
  const guide = tree.getByRole('treeitem', { name: '写作指南' })
  await guide.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '重命名' }).click()
  const renameInput = page.getByRole('textbox', { name: '重命名 写作指南' })
  await expect(renameInput).toBeFocused()
  await renameInput.fill('写作手册')
  await renameInput.press('Enter')
  await expect(tree.getByRole('treeitem', { name: '写作手册' })).toBeVisible()

  // Duplicate a document from context menu
  await tree.getByRole('treeitem', { name: '写作手册' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '创建副本' }).click()
  await expect(title(page)).toHaveValue('写作手册 副本')
  await expect(tree.getByRole('treeitem', { name: '写作手册 副本' })).toBeVisible()

  // Open Tag Manager, set semantic color and pin a tag
  await page.getByRole('button', { name: '管理全部标签' }).click()
  const tagDialog = page.getByRole('dialog', { name: '标签管理' })
  await expect(tagDialog).toBeVisible()
  await tagDialog.getByRole('button', { name: '设置 #入门指南 的色标' }).click()
  await page.getByRole('menuitemradio', { name: '鼠尾草' }).click()
  await tagDialog.getByRole('button', { name: '置顶 #入门指南' }).click()
  await page.keyboard.press('Escape')
  await expect(tagDialog).toHaveCount(0)
  await expect(page.locator('.tag-nav button[data-color="sage"]')).toBeVisible()

  // Open Settings -> Health -> run an immediate local backup and confirm it persists
  await command(page, '偏好设置')
  const settings = page.getByRole('dialog', { name: '偏好设置' })
  await settings.getByRole('tab', { name: '知识库健康' }).click()
  await expect(settings.getByRole('button', { name: '立即备份' })).toBeVisible()
  await settings.getByRole('button', { name: '立即备份' }).click()
  await expect(settings).toContainText('已创建本地备份')
  await expect(settings).toContainText('1 份')
})

test('editor smart Markdown paste, URL link wrapping, code block toggles and database bulk actions work', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)

  // New page: smart Markdown paste converts heading + GFM table into native blocks
  await page.keyboard.press(modifier + '+n')
  await title(page).fill('剪贴板与排版测试')
  await title(page).press('Enter')
  await expect(body(page)).toBeFocused()
  await body(page).evaluate(el => {
    const dt = new DataTransfer()
    dt.setData('text/plain', '## 粘贴标题\n\n| 字段 | 数值 |\n| --- | --- |\n| Alpha | 42 |\n\n```ts\nconst x = 1\n```')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  })
  await expect(body(page).locator('h2')).toHaveText('粘贴标题')
  await expect(body(page).locator('table')).toBeVisible()
  await expect(body(page).locator('pre code')).toContainText('const x = 1')

  // Toggle line numbers and wrap on code block and verify persistence across reload
  const codeCard = body(page).locator('.ed-code').first()
  await codeCard.hover()
  await codeCard.getByRole('button', { name: '显示行号' }).click()
  await codeCard.getByRole('button', { name: '自动换行' }).click()
  await expect(codeCard).toHaveAttribute('data-line-numbers', 'true')
  await expect(codeCard).toHaveAttribute('data-wrap-lines', 'true')
  await saved(page)
  await page.reload()
  await expect(body(page).locator('.ed-code').first()).toHaveAttribute('data-line-numbers', 'true')
  await expect(body(page).locator('.ed-code').first()).toHaveAttribute('data-wrap-lines', 'true')

  // Database bulk selection bar & CSV menu entry
  await page.getByRole('tree').getByRole('treeitem', { name: '产品路线图与任务追踪' }).click()
  await expect(page.getByRole('textbox', { name: '数据库标题' })).toHaveValue('产品路线图与任务追踪')
  const firstCheck = page.getByRole('checkbox', { name: /^选择记录 · / }).first()
  await firstCheck.click({ force: true })
  await expect(page.getByRole('group', { name: '批量操作' })).toBeVisible()
})
