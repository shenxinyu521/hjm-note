import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { BrowserWindowConstructorOptions, IpcMain, WebContents } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDesktopHandlers, createQuickCaptureWindow, installDesktopRuntime, registerQuickCaptureShortcut, toggleQuickCaptureWindow
} from '../../src/main/features/desktop'
import { createHandlers, registerHandlers } from '../../src/main/ipc/registerHandlers'
import { VaultManager } from '../../src/main/vault/vaultManager'
import type { Channel } from '../../src/shared/ipc'
import {
  createDesktopApi, DEFAULT_CAPTURE_SHORTCUT
} from '../../src/shared/contracts/desktop'

vi.mock('../../src/main/features/desktop/electron', () => ({ electron: () => native }))

class TestWindow extends EventEmitter {
  static last: TestWindow
  visible = false
  destroyed = false
  webContents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(), mainFrame: {}, setWindowOpenHandler: vi.fn()
  })
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super()
    TestWindow.last = this
  }
  setVisibleOnAllWorkspaces = vi.fn()
  setHiddenInMissionControl = vi.fn()
  setOpacity = vi.fn()
  loadFile = vi.fn(async () => {})
  loadURL = vi.fn(async () => {})
  isVisible() { return this.visible }
  isDestroyed() { return this.destroyed }
  show() { this.visible = true }
  focus() { this.emit('focus') }
  hide() { this.visible = false }
  destroy() {
    this.destroyed = true
    this.emit('closed')
  }
}

type Handler = (event: { sender: object; senderFrame: object }, ...args: unknown[]) => unknown
const listeners = new Map<Channel, Handler>()
const shortcuts = new Map<string, () => void>()
const native = {
  app: Object.assign(new EventEmitter(), { isPackaged: true }),
  BrowserWindow: TestWindow,
  systemPreferences: { getAnimationSettings: () => ({ prefersReducedMotion: true }) },
  globalShortcut: {
    isRegistered: (key: string) => shortcuts.has(key),
    register(key: string, run: () => void) {
      if (key === 'Ctrl+Alt+X') return false
      shortcuts.set(key, run)
      return true
    },
    unregister(key: string) { shortcuts.delete(key) }
  },
  ipcMain: {
    handle(channel: Channel, handler: Handler) { listeners.set(channel, handler) },
    removeHandler(channel: Channel) { listeners.delete(channel) }
  }
}

afterEach(() => {
  native.app.emit('before-quit')
  native.app.emit('will-quit')
  shortcuts.clear()
  listeners.clear()
  native.app.removeAllListeners()
  native.app.isPackaged = true
})

describe('standalone window and global shortcut', () => {
  it('uses a sandboxed local hash route and rejects navigation, webviews and other frames', () => {
    createQuickCaptureWindow({ rendererFile: '/local/index.html', preloadPath: '/local/index.cjs',
      rendererUrl: 'http://127.0.0.1:4444', theme: 'deep-obsidian' })
    const win = TestWindow.last
    expect(win.options).toMatchObject({
      width: 548, height: 244, frame: false, transparent: true, alwaysOnTop: true, resizable: false,
      webPreferences: { additionalArguments: ['--hjm-quick-capture'], preload: '/local/index.cjs', nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true }
    })
    expect(win.loadFile).toHaveBeenCalledWith('/local/index.html', {
      hash: 'quick-capture', query: { theme: 'deep-obsidian', platform: process.platform }
    })
    expect(win.loadURL).not.toHaveBeenCalled()
    win.emit('ready-to-show')
    expect(win.visible).toBe(true)
    const event = { preventDefault: vi.fn() }
    const sender = win.webContents
    sender.emit('will-navigate', event)
    sender.emit('will-attach-webview', event)
    expect(event.preventDefault).toHaveBeenCalledTimes(2)
    sender.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', isComposing: true })
    expect(win.visible).toBe(true)
    sender.emit('before-input-event', event, { type: 'keyDown', key: 'Escape', isComposing: false })
    expect(win.visible).toBe(false)
    win.show()
    win.emit('blur')
    expect(win.visible).toBe(false)
    expect(win.destroyed).toBe(false)
    native.app.emit('before-quit')
    expect(win.destroyed).toBe(true)
  })

  it('limits development navigation to loopback and toggles a preloaded window', () => {
    native.app.isPackaged = false
    const capture = createQuickCaptureWindow({ rendererUrl: 'http://127.0.0.1:5173/', show: false })
    const local = TestWindow.last
    expect(local.loadURL).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/127\.0\.0\.1:5173\/\?.*#quick-capture$/))
    local.emit('ready-to-show')
    expect(local.visible).toBe(false)
    toggleQuickCaptureWindow(capture)
    expect(local.visible).toBe(true)
    toggleQuickCaptureWindow(capture)
    expect(local.visible).toBe(false)
    createQuickCaptureWindow({ rendererUrl: 'https://example.invalid' })
    expect(TestWindow.last.loadURL).not.toHaveBeenCalled()
    expect(TestWindow.last.loadFile).toHaveBeenCalledOnce()
  })

  it('does not unregister other actions, even on duplicate disposal or a failed registration', () => {
    const toggle = vi.fn()
    const off = registerQuickCaptureShortcut(DEFAULT_CAPTURE_SHORTCUT, toggle)
    shortcuts.get(DEFAULT_CAPTURE_SHORTCUT)!()
    expect(toggle).toHaveBeenCalledOnce()
    expect(() => registerQuickCaptureShortcut(DEFAULT_CAPTURE_SHORTCUT, vi.fn())).toThrow('占用')
    expect(() => registerQuickCaptureShortcut('Ctrl+Alt+X', vi.fn())).toThrow('占用')
    off()
    const other = vi.fn()
    shortcuts.set(DEFAULT_CAPTURE_SHORTCUT, other)
    off()
    expect(shortcuts.get(DEFAULT_CAPTURE_SHORTCUT)).toBe(other)
  })
})

describe('desktop runtime', () => {
  let manager: VaultManager
  let root: string
  const main = { mainFrame: {} }
  function start(disableGlobalShortcuts = false) {
    const desktop = installDesktopRuntime(manager, { disableGlobalShortcuts })
    const handlers = createHandlers(manager, async () => null, { desktop })
    const unregister = registerHandlers(native.ipcMain as unknown as IpcMain, () => main as WebContents,
      handlers, desktop.captureContents)
    const dispose = () => {
      native.app.removeListener('will-quit', dispose)
      desktop.dispose()
      unregister()
    }
    native.app.once('will-quit', dispose)
    return { ...desktop, dispose }
  }
  const registered = () => [...listeners.keys()].filter(channel => channel.startsWith('desktop:')).length
  const from = (sender: { mainFrame: object }, senderFrame = sender.mainFrame) =>
    createDesktopApi(async (channel, ...args) => listeners.get(channel)!({ sender, senderFrame }, ...args))

  beforeEach(() => {
    root = mkdtempSync(resolve('src/main/features/desktop/.runtime-'))
    manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
    manager.initialize()
  })
  afterEach(() => {
    manager.close()
    rmSync(root, { force: true, recursive: true })
  })

  it('limits the capture frame to preferences and capture and rejects requests from a previous vault', async () => {
    const runtime = start()
    expect(registered()).toBe(15)
    await expect(from(main, {}).getPreferences()).rejects.toThrow('无权')
    await expect(from({ mainFrame: {} }).getPreferences()).rejects.toThrow('无权')
    await expect(from(main).checkVaultHealth()).resolves.toMatchObject({ integrityOk: true })
    runtime.toggle()
    const win = TestWindow.last
    const quick = from(win.webContents)
    await expect(quick.getPreferences()).resolves.toMatchObject({ defaultCaptureTarget: 'daily' })
    await expect(quick.runVaultMaintenance()).rejects.toThrow('无权')
    await expect(quick.updatePreferences({ defaultCaptureTarget: 'inbox' })).rejects.toThrow('无权')
    await expect(quick.quickCapture({ target: 'inbox', content: '已保存' })).resolves.toMatchObject({ title: '灵感收集箱' })
    manager.createVault(join(root, 'other'))
    await expect(quick.quickCapture({ target: 'new_page', content: '跨库草稿' })).rejects.toThrow('无权')
    runtime.syncVault()
    expect(win.destroyed).toBe(true)
    expect(manager.search.query('跨库草稿')).toEqual([])
    runtime.dispose()
    expect(listeners.size).toBe(0)
    expect(shortcuts.size).toBe(0)
  })

  it('keeps IPC and vault changes working without registering global shortcuts', async () => {
    start(true)
    const event = { sender: main, senderFrame: main.mainFrame }
    await from(main).updatePreferences({ quickCaptureShortcut: 'CmdOrCtrl+Alt+J' })
    await listeners.get('window:openQuickCapture')!(event)
    const win = TestWindow.last
    win.emit('ready-to-show')
    const sender = win.webContents
    const hide = listeners.get('window:hideQuickCapture')!
    await hide({ sender, senderFrame: {} })
    expect(win.visible).toBe(true)
    await hide({ sender, senderFrame: sender.mainFrame })
    expect(win.visible).toBe(false)
    await listeners.get('window:openQuickCapture')!(event)
    expect(win.visible).toBe(true)
    await listeners.get('vault:createVault')!(event, join(root, 'other'))
    expect(win.destroyed).toBe(true)
    expect(shortcuts.size).toBe(0)
  })

  it('keeps the current vault’s menu accelerator when global registration is unavailable', () => {
    const onShortcutChange = vi.fn()
    const onError = vi.fn()
    const runtime = installDesktopRuntime(manager, { onShortcutChange, onError })
    expect(onShortcutChange).toHaveBeenLastCalledWith(DEFAULT_CAPTURE_SHORTCUT)
    manager.createVault(join(root, 'busy-shortcut'))
    // A binding saved on a different device may already have an owner on this one.
    createDesktopHandlers(manager)['desktop:updatePreferences']({ quickCaptureShortcut: 'Ctrl+Alt+X' })
    runtime.syncVault()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('占用'))
    expect(onShortcutChange).toHaveBeenLastCalledWith('Ctrl+Alt+X')
    expect(shortcuts.size).toBe(0)
    runtime.open()
    expect(runtime.captureContents()).toBe(TestWindow.last.webContents)
    runtime.dispose()
  })

  it('cannot tear down a newer runtime or re-open an orphan window after disposal', () => {
    const original = start()
    original.dispose()
    const next = start()
    original.dispose()
    expect(registered()).toBe(15)
    expect(shortcuts.size).toBe(1)
    const previous = TestWindow.last
    original.toggle()
    expect(TestWindow.last).toBe(previous)
    next.dispose()
    expect(listeners.size).toBe(0)
  })

  it('atomically rebinds shortcuts and recovers from OS refusal or a failed preferences write', async () => {
    start()
    const api = from(main)
    const key = 'CmdOrCtrl+Alt+J'
    await api.updatePreferences({ quickCaptureShortcut: key })
    expect([...shortcuts.keys()]).toEqual([key])
    await expect(api.updatePreferences({ quickCaptureShortcut: 'Ctrl+Alt+X' })).rejects.toThrow('占用')
    expect((await api.getPreferences()).quickCaptureShortcut).toBe(key)
    expect([...shortcuts.keys()]).toEqual([key])
    writeFileSync(join(manager.vaultRoot, '.hjmnote', 'desktop-prefs.json'), 'corrupt')
    await expect(api.updatePreferences({ quickCaptureShortcut: 'Ctrl+Shift+X' })).rejects.toThrow('偏好')
    expect([...shortcuts.keys()]).toEqual([key])
    native.app.emit('will-quit')
    expect(listeners.size).toBe(0)
    expect(shortcuts.size).toBe(0)
  })
})
