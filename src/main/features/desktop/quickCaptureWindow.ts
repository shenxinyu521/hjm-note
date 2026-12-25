import { join } from 'node:path'
import type { BrowserWindow, Rectangle } from 'electron'
import { captureShortcutSchema } from '../../../shared/contracts/desktop'
import type { Theme } from '../../../shared/types'

import { electron } from './electron'
import { computePopoverBounds } from './trayService'

export interface QuickCaptureWindowOptions {
  preloadPath?: string
  rendererFile?: string
  rendererUrl?: string
  theme?: Theme
  show?: boolean
  onError?: (message: string) => void
}

const hiding = new WeakMap<BrowserWindow, ReturnType<typeof setInterval>>()
const floatingBounds = new WeakMap<BrowserWindow, Rectangle>()
const windowSize = { width: 548, height: 244 }

function cancelHide(win: BrowserWindow) {
  const timer = hiding.get(win)
  if (!timer) return
  clearInterval(timer)
  hiding.delete(win)
  if (!win.isDestroyed()) win.setOpacity(1)
}

export function hideQuickCaptureWindow(win: BrowserWindow) {
  if (win.isDestroyed() || !win.isVisible() || hiding.has(win)) return
  if (process.platform === 'linux' || electron().systemPreferences.getAnimationSettings().prefersReducedMotion) {
    win.hide()
    return
  }
  const start = performance.now()
  hiding.set(win, setInterval(() => {
    const progress = Math.min(1, (performance.now() - start) / 96)
    if (progress === 1 || win.isDestroyed()) {
      if (!win.isDestroyed()) win.hide()
      cancelHide(win)
    } else win.setOpacity((1 - progress) ** 2)
  }, 16))
}

export function toggleQuickCaptureWindow(win: BrowserWindow, trayBounds?: Rectangle) {
  if (win.isDestroyed()) return
  // Clicking the status item can blur the panel before the click arrives.
  if (win.isVisible() && (trayBounds || !hiding.has(win))) return hideQuickCaptureWindow(win)
  showQuickCaptureWindow(win, trayBounds)
}

export function showQuickCaptureWindow(win: BrowserWindow, trayBounds?: Rectangle) {
  if (win.isDestroyed()) return
  cancelHide(win)
  const previous = floatingBounds.get(win)
  if (trayBounds) {
    if (!previous) floatingBounds.set(win, win.getBounds())
    const { workArea } = electron().screen.getDisplayMatching(trayBounds)
    win.setBounds(computePopoverBounds(trayBounds, workArea, windowSize))
  } else if (previous) {
    // Restore the user's free-floating position for the ordinary shortcut.
    win.setBounds(previous)
    floatingBounds.delete(win)
  }
  win.show()
  win.focus()
}

export function createQuickCaptureWindow(options: QuickCaptureWindowOptions = {}): BrowserWindow {
  const { app, BrowserWindow } = electron()
  const mac = process.platform === 'darwin'
  const win = new BrowserWindow({
    title: '闪念速记', ...windowSize, show: false, resizable: false,
    frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, fullscreenable: false,
    minimizable: false, maximizable: false, autoHideMenuBar: true, hasShadow: true,
    ...(mac && {
      type: 'panel', vibrancy: 'popover' as const, visualEffectState: 'active' as const, roundedCorners: true
    }),
    webPreferences: {
      additionalArguments: ['--hjm-quick-capture'],
      preload: options.preloadPath ?? join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
    }
  })
  if (mac) {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.setHiddenInMissionControl(true)
  }
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && !input.isComposing) {
      event.preventDefault()
      hideQuickCaptureWindow(win)
    }
  })
  win.on('blur', () => hideQuickCaptureWindow(win))
  win.on('focus', () => cancelHide(win))
  // Native window close (e.g. the system menu) should preserve the draft too.
  const destroy = () => { if (!win.isDestroyed()) win.destroy() }
  app.once('before-quit', destroy)
  win.on('close', event => {
    event.preventDefault()
    hideQuickCaptureWindow(win)
  })
  win.once('closed', () => {
    app.removeListener('before-quit', destroy)
    cancelHide(win)
  })
  if (options.show !== false) win.once('ready-to-show', () => showQuickCaptureWindow(win))

  const query = { theme: options.theme ?? 'warm-paper', platform: process.platform }
  const dev = options.rendererUrl ?? (process.env.NODE_ENV_ELECTRON_VITE === 'development'
    ? process.env.ELECTRON_RENDERER_URL : undefined)
  const url = !app.isPackaged && dev && URL.canParse(dev) ? new URL(dev) : undefined
  async function load() {
    if (url && url.protocol === 'http:' && url.hostname === '127.0.0.1') {
      for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
      url.hash = 'quick-capture'
      await win.loadURL(url.href)
    } else {
      await win.loadFile(options.rendererFile ?? join(import.meta.dirname, '../renderer/index.html'),
        { query, hash: 'quick-capture' })
    }
  }
  void load().catch(() => {
    if (win.isDestroyed()) return
    win.destroy()
    options.onError?.('无法打开速记窗口，请重试')
  })
  return win
}

export function registerQuickCaptureShortcut(shortcut: string, toggleFn: () => void) {
  const accelerator = captureShortcutSchema.parse(shortcut)
  const { globalShortcut, app } = electron()
  if (globalShortcut.isRegistered(accelerator) || !globalShortcut.register(accelerator, toggleFn)) {
    throw new Error('这个快捷键已被占用，请换一个组合')
  }
  let active = true
  function dispose() {
    if (!active) return
    active = false
    app.removeListener('will-quit', dispose)
    globalShortcut.unregister(accelerator)
  }
  app.once('will-quit', dispose)
  return dispose
}
