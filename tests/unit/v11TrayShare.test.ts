import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MenuItemConstructorOptions, Rectangle } from 'electron'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computePopoverBounds, createDesktopHandlers, ExtensionsService, installDesktopRuntime, submitQuickCapture, TrayService
} from '../../src/main/features/desktop'
import { AssetService, saveRichContent } from '../../src/main/features/editor'
import { VaultManager } from '../../src/main/vault/vaultManager'
import {
  defaultDesktopPreferences, desktopPreferencesPatchSchema, quickCaptureInputSchema
} from '../../src/shared/contracts/desktop'
import { extractPlainTextFromDoc, markdownToRichDoc, richBlockDocSchema } from '../../src/shared/contracts/editor'
import { richDocToMarkdown } from '../../src/shared/contracts/portability'
import { appEvents } from '../../src/shared/ipc'

const panel = { width: 580, height: 260 }
const display = { x: 0, y: 24, width: 1440, height: 800 }
const icon = { x: 820, y: 0, width: 21, height: 24 }
const screenshot = { filename: '截图.png', mimeType: 'image/png', base64Data: readFileSync('build/trayTemplate.png', 'base64') }
const retina = { ...screenshot, filename: '高清.png', base64Data: readFileSync('build/trayTemplate@2x.png', 'base64') }

describe('menu bar positioning', () => {
  it('centres in display coordinates and clamps both edges with 12 DIP margins', () => {
    expect(computePopoverBounds(icon, display, panel)).toEqual({ x: 541, y: 30, ...panel })
    expect(computePopoverBounds({ ...icon, x: 2 }, display, panel).x).toBe(12)
    expect(computePopoverBounds({ ...icon, x: 1432 }, display, panel).x).toBe(848)
    const left = { ...display, x: -1440, y: -776 }
    expect(computePopoverBounds({ ...icon, x: -825, y: -800 }, left, panel))
      .toEqual({ x: -1104, y: -770, ...panel })
    expect(computePopoverBounds({ ...icon, x: -20, y: -800 }, left, panel).x).toBe(-592)
  })

  it('respects reserved screen space and fits even a narrow working area', () => {
    expect(computePopoverBounds(icon, { ...display, y: 49 }, panel).y).toBe(49)
    expect(computePopoverBounds({ ...icon, y: 800 }, display, panel).y).toBe(564)
    expect(computePopoverBounds(icon, { x: 1440, y: 32, width: 540, height: 230 }, panel))
      .toEqual({ x: 1452, y: 32, width: 516, height: 230 })
  })
})

describe('capture input', () => {
  it('accepts one to four images with or without text and validates the full asset contract', () => {
    const input = { target: 'inbox', content: '   ' }
    expect(quickCaptureInputSchema.parse({ ...input, attachments: [screenshot] }).content).toBe('')
    expect(quickCaptureInputSchema.parse({ ...input, content: '  片刻 ', attachments: Array(4).fill(screenshot) }))
      .toMatchObject({ content: '片刻', attachments: Array(4).fill(screenshot) })
    for (const attachments of [undefined, [], Array(5).fill(screenshot), [{ ...screenshot, filename: '../图.png' }],
      [{ ...screenshot, base64Data: '**!!' }], [{ ...screenshot, mimeType: 'image/jpeg' }],
      [{ ...screenshot, filename: '文件.pdf', mimeType: 'application/pdf' }]]) {
      expect(quickCaptureInputSchema.safeParse({ ...input, attachments }).success).toBe(false)
    }
    expect(desktopPreferencesPatchSchema.safeParse({ showTrayIcon: 1 }).success).toBe(false)
  })
})

let manager: VaultManager
let root: string
function openVault() {
  root = mkdtempSync(join(tmpdir(), 'hjm-tray-share-'))
  manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
  manager.initialize()
}

function closeVault() {
  manager.close()
  rmSync(root, { recursive: true, force: true })
}

describe('quick captures in a local vault', () => {
  beforeEach(openVault)
  afterEach(closeVault)

  it('reads legacy preferences without rewriting or losing the existing configuration', () => {
    const path = join(manager.vaultRoot, '.hjmnote', 'desktop-prefs.json')
    const old = { quickCaptureShortcut: 'Ctrl+Alt+K', defaultCaptureTarget: 'inbox',
      enabledPlugins: [], enabledSnippets: [], autoCheckUpdates: false }
    writeFileSync(path, JSON.stringify(old))
    const extensions = new ExtensionsService(manager)
    expect(extensions.getPreferences()).toEqual({ ...old, showTrayIcon: true })
    expect(readFileSync(path, 'utf8')).toBe(JSON.stringify(old))
    extensions.updatePreferences({ showTrayIcon: false })
    expect(new ExtensionsService(manager).getPreferences()).toEqual({ ...old, showTrayIcon: false })
    manager.createVault(join(root, 'fresh'))
    expect(extensions.getPreferences().showTrayIcon).toBe(true)
  })

  it('stores an image-only page and deduplicates bytes without dropping repeated image blocks', () => {
    const capture = createDesktopHandlers(manager)['desktop:quickCapture']
    const first = capture({ target: 'new_page', content: '', attachments: [screenshot] })
    const assets = new AssetService(manager)
    const [asset] = assets.list()
    expect(first.title).toBe(screenshot.filename)
    const page = manager.documents.get(first.docId)!
    expect(page.plainText).toBe('![截图.png](' + asset!.url + ')')
    expect(page.content.content).toMatchObject([{ type: 'imageBlock', attrs: { src: asset!.url, alt: screenshot.filename } }])
    expect(readFileSync(join(manager.vaultRoot, asset!.relPath), 'base64')).toBe(screenshot.base64Data)
    const next = capture({ target: 'new_page', title: '留白', content: '## 测试',
      attachments: [retina, { ...screenshot, filename: '图[1].png' }, screenshot] })
    const doc = manager.documents.get(next.docId)!
    expect(assets.list()).toHaveLength(2)
    expect(doc.title).toBe('留白')
    expect(doc.content.content.map(node => node.type)).toEqual(['heading', 'imageBlock', 'imageBlock', 'imageBlock'])
    expect(doc.content.content.slice(-2).map(node => node.attrs?.src)).toEqual([asset!.url, asset!.url])
    expect(doc.plainText).toContain('![图\\[1\\].png](' + asset!.url + ')')
    expect(richBlockDocSchema.safeParse(doc.content).success).toBe(true)
    expect(richDocToMarkdown(doc.content, doc.plainText)).toBe(doc.plainText)
  })

  it.each(['inbox', 'daily'] as const)('retains links, IDs, both indexes and subsequent text in the %s', target => {
    const dest = manager.documents.create({ title: '本地图册' })
    const initial = submitQuickCapture(manager, { target, content: '原有记录' })
    const page = manager.documents.get(initial.docId)!
    const firstBlock = page.blocks[0]!.id
    const photo = submitQuickCapture(manager, { target, content: 'PhotoCapture [[本地图册]]',
      attachments: [screenshot, retina], tagNames: ['纪实'] })
    expect(photo.docId).toBe(initial.docId)
    const updated = manager.documents.get(photo.docId)!
    expect(updated.blocks[0]!.id).toBe(firstBlock)
    expect(updated.tags.map(tag => tag.name)).toContain('纪实')
    const end = target === 'daily' ? updated.content.content.findIndex(node =>
      node.type === 'heading' && node.content?.[0]?.text === '想法与灵感') : updated.content.content.length
    expect(end).toBeGreaterThan(1)
    expect(updated.content.content.slice(end - 2, end).map(node => node.attrs?.alt)).toEqual(['截图.png', '高清.png'])
    expect(updated.plainText).toContain('PhotoCapture [[本地图册]] #纪实\n![截图.png](hjm-asset://')
    expect(manager.documents.get(dest.id)!.backlinks.map(doc => doc.id)).toContain(photo.docId)
    for (const table of ['documents_fts_unicode', 'documents_fts_trigram']) {
      expect(manager.db.all('SELECT doc_id FROM ' + table + ' WHERE ' + table + ' MATCH ?', 'PhotoCapture'))
        .toEqual([{ doc_id: photo.docId }])
    }
    submitQuickCapture(manager, { target, content: '下一条' })
    const later = manager.documents.get(initial.docId)!
    expect(later.content.content[end]!.type).toBe('bulletList')
    expect(later.content.content.filter((_, index) => index !== end)).toEqual(updated.content.content)
    if (target === 'daily') {
      expect(later.plainText).toMatch(/!\[高清.png\].*\n- .*下一条\n## 想法与灵感/)
      expect(later.plainText.split('## 明日计划')[1]!.trim()).toBe('')
    } else expect(later.plainText.startsWith(updated.plainText + '\n')).toBe(true)
  })

  it('preserves a rich inbox and its formatted blocks in the Markdown mirror', () => {
    const id = manager.documents.listTree().find(doc => doc.title === '灵感收集箱')!.id
    const content = markdownToRichDoc('> **原文**\n- [x] 已完成')
    const before = saveRichContent(manager, { docId: id, content, plainText: extractPlainTextFromDoc(content) })
    submitQuickCapture(manager, { target: 'inbox', content: '', attachments: [screenshot] })
    const doc = manager.documents.get(id)!
    expect(doc.blocks.slice(0, 2)).toEqual(before.blocks)
    expect(doc.plainText).toContain('> **原文**')
    expect(doc.plainText).toContain('- [x] 已完成')
    expect(doc.content.content.at(-1)?.type).toBe('imageBlock')
  })

  it('compensates only newly published files on a late link failure and rolls back the whole capture', () => {
    const assets = new AssetService(manager)
    const original = assets.save(screenshot)
    const list = () => readdirSync(join(manager.vaultRoot, 'assets'), { recursive: true, encoding: 'utf8' })
      .filter(name => name.endsWith('.png'))
    const before = list()
    manager.documents.create({ title: '回滚目标' })
    manager.db.exec("CREATE TRIGGER stop_links BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'link failed'); END")
    expect(() => submitQuickCapture(manager, {
      target: 'new_page', content: 'RollbackPic [[回滚目标]]', attachments: [screenshot, retina, retina]
    })).toThrow('link failed')
    expect(assets.list()).toEqual([original])
    expect(existsSync(join(manager.vaultRoot, original.relPath))).toBe(true)
    expect(list()).toEqual(before)
    expect(manager.search.query('RollbackPic')).toEqual([])
    expect(manager.documents.listTree().some(doc => doc.title.includes('RollbackPic'))).toBe(false)
  })
})

vi.mock('../../src/main/features/desktop/electron', () => ({ electron: () => native }))

class StatusItem extends EventEmitter {
  static last: StatusItem
  setToolTip = vi.fn()
  setIgnoreDoubleClickEvents = vi.fn()
  popUpContextMenu = vi.fn()
  destroy = vi.fn()
  getBounds = vi.fn(() => icon)
  constructor() { super(); StatusItem.last = this }
}

const floating = { x: 300, y: 240, ...panel }
class CapturePanel extends EventEmitter {
  static last: CapturePanel
  static getAllWindows = vi.fn((): CapturePanel[] => [])
  visible = false
  destroyed = false
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn(), send: vi.fn(), isOffscreen: vi.fn(() => false), isLoadingMainFrame: vi.fn(() => false)
  })
  setVisibleOnAllWorkspaces = vi.fn()
  setHiddenInMissionControl = vi.fn()
  getBounds = vi.fn(() => floating)
  setBounds = vi.fn()
  loadFile = vi.fn()
  constructor() { super(); CapturePanel.last = this }
  isDestroyed() { return this.destroyed }
  isVisible() { return this.visible }
  show() { this.visible = true }
  focus() { this.emit('focus') }
  hide() { this.visible = false }
  destroy() { this.destroyed = true; this.emit('closed') }
}

const image = { isEmpty: () => false, setTemplateImage: vi.fn() }
const native = {
  app: Object.assign(new EventEmitter(), { isPackaged: false, getAppPath: () => '/dev-app' }),
  nativeImage: { createFromPath: vi.fn(() => image) },
  Tray: StatusItem,
  Menu: { buildFromTemplate: vi.fn((items: MenuItemConstructorOptions[]) => items) },
  screen: { getDisplayMatching: vi.fn((_bounds: Rectangle) => ({ workArea: display })) },
  systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: true }) },
  BrowserWindow: CapturePanel
}
const actions = () => ({ onOpenMainWindow: vi.fn(), onOpenDaily: vi.fn(), onOpenUpdates: vi.fn(), onQuit: vi.fn() })

describe('macOS tray lifecycle', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const resources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  beforeEach(() => {
    openVault()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    Object.defineProperty(process, 'resourcesPath', { configurable: true, value: '/app/Resources' })
    vi.stubEnv('HJM_DISABLE_TRAY', undefined)
  })
  afterEach(() => {
    native.app.emit('will-quit')
    native.app.removeAllListeners()
    native.app.isPackaged = false
    CapturePanel.getAllWindows.mockReset()
    Object.defineProperty(process, 'platform', platform)
    if (resources) Object.defineProperty(process, 'resourcesPath', resources)
    else Reflect.deleteProperty(process, 'resourcesPath')
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    closeVault()
  })

  it('skips non-macOS, disabled and opted-out sessions, then loads the packaged template once', () => {
    const tray = new TrayService({ ...actions(), toggleFromTray: vi.fn() })
    Object.defineProperty(process, 'platform', { value: 'linux' })
    tray.sync(defaultDesktopPreferences)
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    vi.stubEnv('HJM_DISABLE_TRAY', '1')
    tray.sync(defaultDesktopPreferences)
    vi.stubEnv('HJM_DISABLE_TRAY', '0')
    tray.sync({ ...defaultDesktopPreferences, showTrayIcon: false })
    expect(native.nativeImage.createFromPath).not.toHaveBeenCalled()
    native.app.isPackaged = true
    tray.sync(defaultDesktopPreferences)
    tray.sync(defaultDesktopPreferences)
    expect(native.nativeImage.createFromPath).toHaveBeenCalledExactlyOnceWith(join('/app/Resources', 'tray', 'trayTemplate.png'))
    expect(image.setTemplateImage).toHaveBeenCalledWith(true)
    expect(StatusItem.last.setToolTip).toHaveBeenCalledWith('HJM·NOTE · 闪念速记')
    tray.destroy()
    tray.destroy()
    expect(StatusItem.last.destroy).toHaveBeenCalledOnce()
  })

  it('dispatches the current accelerator and every menu action, with instant opt-out and vault switch', () => {
    const events = actions()
    const runtime = installDesktopRuntime(manager, { ...events, disableGlobalShortcuts: true, disableAutoUpdateCheck: true })
    expect(native.nativeImage.createFromPath).toHaveBeenCalledWith(join('/dev-app', 'build', 'trayTemplate.png'))
    const original = StatusItem.last
    const update = runtime.handlers['desktop:updatePreferences']
    update({ quickCaptureShortcut: 'CmdOrCtrl+Alt+K' })
    original.emit('right-click')
    const menu = native.Menu.buildFromTemplate.mock.calls[0]![0]
    expect(original.popUpContextMenu).toHaveBeenCalledWith(menu)
    expect(menu.map(item => item.label ?? item.type)).toEqual([
      '闪念速记', '打开今日日记', '打开 HJM·NOTE 主窗口', 'separator', '检查更新…', 'separator', '退出 HJM·NOTE'
    ])
    expect(menu[0]!.accelerator).toBe('CmdOrCtrl+Alt+K')
    for (const item of menu) if (item.click) Reflect.apply(item.click, undefined, [])
    for (const event of Object.values(events)) expect(event).toHaveBeenCalledOnce()
    expect(original.getBounds).toHaveBeenCalledOnce()
    update({ showTrayIcon: false })
    expect(original.destroy).toHaveBeenCalledOnce()
    original.emit('click')
    expect(original.getBounds).toHaveBeenCalledOnce()
    const vault = manager.vaultRoot
    manager.createVault(join(root, 'other'))
    runtime.syncVault()
    const second = StatusItem.last
    expect(second).not.toBe(original)
    manager.switchVault(vault)
    runtime.syncVault()
    expect(second.destroy).toHaveBeenCalledOnce()
    update({ showTrayIcon: true })
    expect(StatusItem.last).not.toBe(second)
    native.app.emit('will-quit')
    runtime.dispose()
    expect(StatusItem.last.destroy).toHaveBeenCalledOnce()
  })

  it('waits for a reopened workspace to subscribe to updates, skipping the panel and offscreen windows', () => {
    const runtime = installDesktopRuntime(manager, { disableGlobalShortcuts: true, disableAutoUpdateCheck: true })
    const activate = vi.fn()
    native.app.on('activate', activate)
    runtime.open()
    const capture = CapturePanel.last
    const print = new CapturePanel()
    print.webContents.isOffscreen.mockReturnValue(true)
    const workspace = new CapturePanel()
    const contents = workspace.webContents
    contents.isLoadingMainFrame.mockReturnValue(true)
    CapturePanel.getAllWindows.mockReturnValue([capture, print, workspace])
    StatusItem.last.emit('right-click')
    const menu = native.Menu.buildFromTemplate.mock.calls[0]![0]
    const daily = () => Reflect.apply(menu[1]!.click!, undefined, [])
    const updates = () => Reflect.apply(menu[4]!.click!, undefined, [])
    daily()
    expect(contents.send).not.toHaveBeenCalled()
    contents.isLoadingMainFrame.mockReturnValue(false)
    contents.emit('did-finish-load')
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(appEvents.command, 'daily')
    contents.send.mockClear()
    updates()
    updates()
    expect(contents.send).not.toHaveBeenCalled()
    runtime.handlers['desktop:getUpdateState']()
    runtime.handlers['desktop:getUpdateState']()
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(appEvents.openUpdates)
    updates()
    expect(contents.send).toHaveBeenCalledTimes(2)
    expect(activate).toHaveBeenCalledTimes(4)
    expect(print.webContents.send).not.toHaveBeenCalled()
    expect(capture.webContents.send).not.toHaveBeenCalled()
  })

  it('anchors cold and warm invocations, cancels a double click during load, restores shortcut bounds', () => {
    const runtime = installDesktopRuntime(manager, { disableGlobalShortcuts: true, disableAutoUpdateCheck: true })
    const tray = StatusItem.last
    tray.emit('click')
    const win = CapturePanel.last
    expect(win.visible).toBe(false)
    win.emit('ready-to-show')
    expect(win.visible).toBe(true)
    expect(native.screen.getDisplayMatching).toHaveBeenCalledWith(icon)
    const popover = { width: 548, height: 244 }
    expect(win.setBounds).toHaveBeenCalledWith({ ...popover, x: 557, y: 30 })
    tray.emit('click')
    expect(win.visible).toBe(false)
    tray.getBounds.mockReturnValue({ ...icon, x: 1 })
    tray.emit('click')
    expect(win.setBounds).toHaveBeenLastCalledWith({ ...popover, x: 12, y: 30 })
    win.emit('blur')
    runtime.toggle()
    expect(win.setBounds).toHaveBeenLastCalledWith(floating)
    win.destroy()
    tray.emit('click')
    tray.emit('click')
    CapturePanel.last.emit('ready-to-show')
    expect(CapturePanel.last.visible).toBe(false)
    runtime.dispose()
    expect(CapturePanel.last.destroyed).toBe(true)
  })
})

interface MeasuredText { rows: string[]; width: number; y: number; height: number }
interface ShareLayout {
  title: MeasuredText
  info?: MeasuredText
  sections: { text: MeasuredText; top: number; height: number }[]
  height: number
  brandY?: number
}

// The Node test project intentionally has no DOM lib. Exercise only pure exports
// here and compile the complete browser entry separately.
const { parseShareMarkdown, wrapShareText, layoutShareCard, shareTemplates } = await vi.importActual<{
  parseShareMarkdown(markdown: string): { type: string; text?: string }[]
  wrapShareText(text: string, width: number, measure: (value: string) => number, code?: boolean): string[]
  layoutShareCard(options: {
    title: string; markdown: string; template: string; width: number; updatedAt?: number; wordCount?: number
    tags?: string[]; showMeta: boolean; showBrand: boolean
  }, measure: (font: string, text: string) => number): ShareLayout
  shareTemplates: { id: string; label: string }[]
}>('../../src/renderer/features/desktop/shareCard')

describe('offline share typography', () => {
  const sample = [
    '# 城市的回声', '', '第一段 **加粗**、[链接](https://example.invalid/article) 和 [[远方|街角]]', '下一行',
    '', '> 引用', '> 两行', '', '2. 有序', '  - [x] 完成', '+ 未编号', '---',
    '````ts', '  const s = "**literal**"', '```', '', '````', '![旧图](hjm-asset://id)'
  ].join('\r\n')
  it('parses Markdown blocks, preserves code and strips link and image destinations', () => {
    expect(parseShareMarkdown(sample)).toEqual([
      { type: 'heading', level: 1, text: '城市的回声' },
      { type: 'paragraph', text: '第一段 加粗、链接 和 街角\n下一行' },
      { type: 'quote', text: '引用\n两行' },
      { type: 'list', marker: '2.', depth: 0, text: '有序' },
      { type: 'list', marker: '•', depth: 1, checked: true, text: '完成' },
      { type: 'list', marker: '•', depth: 0, text: '未编号' },
      { type: 'divider' },
      { type: 'code', language: 'ts', text: '  const s = "**literal**"\n```\n' },
      { type: 'paragraph', text: '旧图' }
    ])
    expect(parseShareMarkdown('~~~js\n  function demo() {\n\n  }')).toEqual([
      { type: 'code', language: 'js', text: '  function demo() {\n\n  }' }
    ])
    expect(parseShareMarkdown('\n \n')).toEqual([])
    expect(parseShareMarkdown('![日落](hjm-asset://private "在 \\"河畔\\" 拍摄")')).toEqual([
      { type: 'paragraph', text: '日落' }
    ])
  })

  const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
  const count = (value: string) => Array.from(segmenter.segment(value)).length
  it('wraps by grapheme, keeps punctuation off the wrong edge and preserves empty code lines', () => {
    expect(wrapShareText('夏日微风，海边', 4, count)).toEqual(['夏日微', '风，海边'])
    expect(wrapShareText('风起《海边》', 3, count)).toEqual(['风起', '《海', '边》'])
    expect(wrapShareText('你好 notes', 6, count)).toEqual(['你好', 'notes'])
    expect(wrapShareText('A👩🏻‍💻e\u0301🌿世界', 2, count)).toEqual(['A👩🏻‍💻', 'e\u0301🌿', '世界'])
    expect(wrapShareText('abcdefgh', 3, count)).toEqual(['abc', 'def', 'gh'])
    expect(wrapShareText('  if (x)\n\n\tok', 8, count, true)).toEqual(['  if (x)', '', '    ok'])
  })

  const measure = (_font: string, text: string) => count(text) * 12
  const base = {
    template: 'warm-paper', width: 560, title: '城市的回声', markdown: sample,
    updatedAt: new Date(2026, 0, 2).getTime(), wordCount: 42, tags: ['漫步', '#街角'],
    showBrand: true, showMeta: true
  }
  it('measures four stocks at all widths without overlapping or clipping the last line', () => {
    expect(shareTemplates.map(item => item.id)).toEqual([
      'warm-paper', 'editorial-minimal', 'deep-obsidian-gold', 'terracotta-postcard'
    ])
    for (const template of shareTemplates) {
      for (const width of [440, 560, 680]) {
        const layout = layoutShareCard({ ...base, width, template: template.id }, measure)
        expect(layout.sections).toHaveLength(8) // The document title is already on the cover.
        expect(layout.info!.rows.join('')).toMatch(/2026\.01\.02.*42 字.*#漫步.*#街角/)
        let previous = layout.info!.y + layout.info!.height
        for (const section of layout.sections) {
          expect(section.top).toBeGreaterThanOrEqual(previous)
          previous = section.top + section.height
          expect(section.text.y + section.text.height).toBeLessThanOrEqual(previous)
          for (const row of section.text.rows) expect(measure('', row)).toBeLessThanOrEqual(section.text.width)
        }
        expect(layout.brandY).toBeGreaterThan(previous)
        expect(layout.height).toBeGreaterThan(layout.brandY!)
      }
    }
  })

  it('reflows long titles and tags, removes optional fields and refuses to silently truncate tall images', () => {
    const options = { ...base, title: '日落的街道'.repeat(10), tags: ['城市手记'.repeat(25)] }
    const full = layoutShareCard(options, measure)
    expect(full.title.rows.length).toBeGreaterThan(1)
    expect(full.info!.rows.length).toBeGreaterThan(1)
    const bare = layoutShareCard({ ...options, showMeta: false, showBrand: false }, measure)
    expect(bare.info).toBeUndefined()
    expect(bare.brandY).toBeUndefined()
    expect(bare.height).toBeLessThan(full.height)
    expect(() => layoutShareCard({ ...base, markdown: '段落\n\n'.repeat(600) }, measure)).toThrow('画布高度')
  })

  it('stops measuring an oversized paragraph once the Retina height limit is reached', () => {
    let measured = 0
    const size = (_font: string, value: string) => { measured++; return value.length * 16 }
    expect(() => layoutShareCard({ ...base, markdown: '山水'.repeat(100_000) }, size)).toThrow('画布高度')
    expect(measured).toBeLessThan(20_000)
  })
})

it('bundles share and capture previews without privileged renderer imports', async () => {
  const result = await build({
    configFile: false, logLevel: 'silent', plugins: [react(), {
      name: 'check-desktop-boundary', enforce: 'pre',
      resolveId(id) {
        if (/^(?:node:|electron(?:\/|$)|(?:fs|path)(?:\/|$))/.test(id)) throw new Error('Privileged import: ' + id)
      }
    }],
    build: { write: false, minify: false, lib: {
      entry: 'src/renderer/features/desktop/index.ts', formats: ['es'], fileName: 'desktop'
    } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const chunks = outputs.filter(item => item.type === 'chunk')
  expect(chunks.flatMap(chunk => chunk.exports)).toContain('ShareCardModal')
  for (const chunk of chunks) expect(chunk.code).not.toMatch(/__vite-browser-external|node:sqlite/)
  const styles = outputs.map(item => item.type === 'asset' && item.fileName.endsWith('.css') ? item.source : '').join('')
  for (const selector of ['.ds-share-stage', '.ds-capture-photos', '.ds-pulse']) expect(styles).toContain(selector)
}, 15_000)

it('ships the two original template scales and the same four locales in both macOS configurations', () => {
  for (const file of ['src/main/features/desktop/electron-builder.yml', 'build/electron-builder.internal.yml']) {
    const yaml = readFileSync(file, 'utf8')
    expect(yaml).toContain('electronLanguages:\n  - zh_CN\n  - zh_TW\n  - en\n  - en_GB\n')
    expect(yaml).toContain("extraResources:\n  - from: build\n    to: tray\n    filter:\n      - 'trayTemplate*.png'")
  }
  for (const [name, size] of [['trayTemplate', 18], ['trayTemplate@2x', 36]] as const) {
    const png = readFileSync('build/' + name + '.png')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
  }
})
