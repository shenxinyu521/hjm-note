import { _electron as electron, test as base, expect, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const executablePath: string = createRequire(import.meta.url)('electron')
export const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
export const welcome = '欢迎使用 HJM·NOTE'

export async function launch(vault: string, entry = resolve('.')) {
  const env: Record<string, string> = { ...process.env, HJM_VAULT_DIR: vault, HJM_DISABLE_GLOBAL_SHORTCUTS: '1' }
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

export type Desktop = Awaited<ReturnType<typeof launch>>
export const test = base.extend<{ root: string; desktop: Desktop }>({
  root: async ({}, use) => {
    const root = mkdtempSync(join(tmpdir(), 'hjm-e2e-'))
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
        await desktop.page.screenshot({ path: info.outputPath('failure.png'), scale: 'css' }).catch(() => undefined)
      }
      await desktop.app.close()
    }
  }
})

export function body(page: Page) {
  return page.locator('.wb-leaf[data-active=true] .document-stage .ed-content')
}

export async function writeSections(page: Page, sections: [string, string][]) {
  const content = body(page)
  await expect(content).toHaveAttribute('contenteditable', 'true')
  await expect(content).toBeFocused()
  for (const [index, [title, text]] of sections.entries()) {
    if (index) {
      await page.keyboard.press(modifier + (modifier === 'Meta' ? '+ArrowDown' : '+End'))
      await page.keyboard.press('Enter')
    }
    await page.keyboard.type('## ')
    await page.keyboard.insertText(title)
    await page.keyboard.press('Enter')
    await page.keyboard.insertText(text)
  }
  await expect(content.locator('h2')).toHaveCount(sections.length)
}

export async function command(page: Page, label: string) {
  await page.keyboard.press(modifier + '+k')
  const palette = page.getByRole('dialog', { name: '命令面板' })
  const field = palette.getByRole('combobox')
  await field.fill(label)
  await expect(palette.locator('[cmdk-item][data-selected="true"]')).toContainText(label)
  await field.press('Enter')
  await expect(palette).toHaveCount(0)
}

export const title = (page: Page) => page.locator('.wb-leaf[data-active=true] .page-title')
export const saved = (page: Page) => expect(page.locator('.sidebar-foot [role=status]')).toHaveText('本地已保存')

export async function studio({ app, page }: Desktop, width = 1520, height = 1060) {
  await expect(title(page)).toHaveValue(welcome)
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows()[0]!
    win.setSize(size.width, size.height)
    win.center()
  }, { width, height })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'warm-paper')
}

export async function capture(page: Page, name: string, wave: 'w2' | 'w3' = 'w2') {
  await page.mouse.move(4, 70)
  await page.evaluate(() => document.fonts.ready.then(() => true))
  // Capture the settled spring state and a real device-scale raster, without resizing it.
  await page.waitForTimeout(550)
  const png = await page.screenshot({ path: resolve('artifacts', wave, name + '.png'), scale: 'device' })
  const bounds = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }))
  expect(bounds.dpr).toBeGreaterThanOrEqual(2)
  expect(png.readUInt32BE(16)).toBe(Math.round(bounds.width * bounds.dpr))
  expect(png.readUInt32BE(20)).toBe(Math.round(bounds.height * bounds.dpr))
  if (process.env.HJM_QA_PREVIEWS) {
    await page.screenshot({ path: resolve('artifacts/previews', wave === 'w3' ? wave : '', name + '.png'), scale: 'css' })
  }
}
