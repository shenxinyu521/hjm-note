import type { BrowserWindow, Rectangle } from 'electron'
import {
  defaultDesktopPreferences, desktopArgValidators, type DesktopPreferences, type UpdateState
} from '../../../shared/contracts/desktop'
import { appEvents } from '../../../shared/ipc'
import type { VaultManager } from '../../vault/vaultManager'
import { createDesktopHandlers } from './handlers'
import { electron } from './electron'
import {
  createQuickCaptureWindow, hideQuickCaptureWindow, registerQuickCaptureShortcut, showQuickCaptureWindow,
  toggleQuickCaptureWindow, type QuickCaptureWindowOptions
} from './quickCaptureWindow'
import { TrayService, type TrayActions } from './trayService'
import { createElectronUpdateDriver, hasPackagedUpdateConfig, UpdateService } from './updateService'

export interface DesktopRuntimeOptions extends Omit<QuickCaptureWindowOptions, 'show' | 'theme'>, Partial<TrayActions> {
  disableGlobalShortcuts?: boolean
  disableAutoUpdateCheck?: boolean
  getCloudFeedUrl?: () => string
  onShortcutChange?: (shortcut: string) => void
  onUpdateStateChange?: (state: UpdateState) => void
  onBeforeInstallUpdate?: () => void
}

/** Own the native panel, auto-updater, and accelerator. The shell registers all handlers once,
 * with a live getter so closed panels and previous vaults immediately lose access. */
export function installDesktopRuntime(manager: VaultManager, options: DesktopRuntimeOptions = {}) {
  const { app } = electron()
  let updatePreferences = defaultDesktopPreferences
  const isPackaged = Boolean(app.isPackaged)
  const feedConfigured = isPackaged && hasPackagedUpdateConfig(process.resourcesPath)
  const updates = new UpdateService({
    currentVersion: typeof app.getVersion === 'function' ? app.getVersion() : '1.0.0',
    isPackaged,
    feedConfigured,
    driver: feedConfigured ? createElectronUpdateDriver() : undefined,
    getAutoCheckEnabled: () => updatePreferences.autoCheckUpdates,
    getUpdateSource: () => updatePreferences.updateSource ?? 'cloud',
    getCloudFeedUrl: options.getCloudFeedUrl ?? (process.env.HJM_CLOUD_UPDATE_FEED_URL
      ? () => process.env.HJM_CLOUD_UPDATE_FEED_URL! : undefined),
    onStateChange: options.onUpdateStateChange,
    onBeforeInstall: options.onBeforeInstallUpdate
  })
  const handlers = createDesktopHandlers(manager, { updates })
  function syncUpdatePreferences(preferences: DesktopPreferences) {
    updatePreferences = preferences
    updates.syncPreferences()
  }

  let disposed = false
  let capture: BrowserWindow | undefined
  let pending: { show: boolean; trayBounds?: Rectangle } | undefined
  let vaultId: string | undefined
  let shortcut: string | undefined
  let unregister: (() => void) | undefined

  // The existing shell handles activation even when its last workspace was closed.
  // An embedding shell can override each action without changing the tray service.
  const onOpenMainWindow = options.onOpenMainWindow ?? (() => { app.emit('activate') })
  function workspaceWindow() {
    return electron().BrowserWindow.getAllWindows().find(item => item !== capture && !item.webContents.isOffscreen())
  }
  function openDaily() {
    onOpenMainWindow()
    const win = workspaceWindow()
    if (!win) return
    const send = () => {
      if (!disposed && !win.isDestroyed()) win.webContents.send(appEvents.command, 'daily')
    }
    if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', send)
    else send()
  }

  // The workspace is lazy-loaded. Its update listener can mount after did-finish-load.
  // Reuse its first state read as the readiness signal, scoped to that window.
  const updatePanels = new WeakMap<BrowserWindow, 'pending' | 'ready'>()
  function openUpdates() {
    onOpenMainWindow()
    const win = workspaceWindow()
    if (!win) return
    if (updatePanels.get(win) === 'ready' && !win.webContents.isLoadingMainFrame()) {
      win.webContents.send(appEvents.openUpdates)
    } else updatePanels.set(win, 'pending')
  }
  if (process.platform === 'darwin' && !options.onOpenUpdates) {
    const readState = handlers['desktop:getUpdateState']
    handlers['desktop:getUpdateState'] = (...values) => {
      const state = readState(...values)
      const win = !disposed && workspaceWindow()
      if (win) {
        const pending = updatePanels.get(win) === 'pending'
        updatePanels.set(win, 'ready')
        if (pending) win.webContents.send(appEvents.openUpdates)
      }
      return state
    }
  }
  const tray = new TrayService({
    toggleFromTray, onOpenMainWindow,
    onOpenDaily: options.onOpenDaily ?? openDaily,
    onOpenUpdates: options.onOpenUpdates ?? openUpdates,
    onQuit: options.onQuit ?? (() => app.quit())
  })
  function syncTray(preferences: DesktopPreferences) {
    if (disposed) return
    try { tray.sync(preferences) }
    catch {
      tray.destroy()
      options.onError?.('无法显示状态栏图标，仍可使用快捷键速记')
    }
  }

  function captureContents() {
    if (!disposed && capture && !capture.isDestroyed() && vaultId === manager.vaultId) return capture.webContents
  }

  function present(mode: 'open' | 'toggle', trayBounds?: Rectangle) {
    if (disposed) return
    syncVault()
    if (capture && !capture.isDestroyed()) {
      if (pending) pending = { show: mode === 'open' || !pending.show, trayBounds }
      else if (mode === 'toggle') toggleQuickCaptureWindow(capture, trayBounds)
      else showQuickCaptureWindow(capture)
      return
    }
    // A second click during cold start must cancel the pending reveal.
    const win = createQuickCaptureWindow({ ...options, show: false, theme: manager.getSettings().theme })
    capture = win
    pending = { show: true, trayBounds }
    win.once('ready-to-show', () => {
      if (win !== capture || disposed || win.isDestroyed()) return
      const request = pending
      pending = undefined
      if (request?.show) showQuickCaptureWindow(win, request.trayBounds)
    })
  }

  function toggle() { present('toggle') }
  function toggleFromTray(bounds: Rectangle) { present('toggle', bounds) }
  function open() { present('open') }
  function hide() {
    if (pending) pending.show = false
    if (capture && captureContents()) hideQuickCaptureWindow(capture)
  }

  function bind(next: string, persist?: () => DesktopPreferences) {
    if (next === shortcut) return persist?.()
    // Reserve the replacement first. A refused key or failed write must
    // leave the user's working accelerator intact.
    const release = options.disableGlobalShortcuts ? undefined : registerQuickCaptureShortcut(next, toggle)
    let value: DesktopPreferences | undefined
    try { value = persist?.() }
    catch (error) { release?.(); throw error }
    unregister?.()
    shortcut = next
    unregister = release
    options.onShortcutChange?.(next)
    return value
  }

  function syncVault() {
    if (disposed || vaultId === manager.vaultId) return
    if (capture && !capture.isDestroyed()) capture.destroy()
    capture = undefined
    pending = undefined
    vaultId = manager.vaultId
    let preferences = defaultDesktopPreferences
    try {
      preferences = handlers['desktop:getPreferences']()
      bind(preferences.quickCaptureShortcut)
    } catch (error) {
      unregister?.()
      unregister = undefined
      shortcut = undefined
      // System-wide registration can fail even when the in-app menu is usable.
      options.onShortcutChange?.(preferences.quickCaptureShortcut)
      options.onError?.(error instanceof Error ? error.message : '速记快捷键注册失败')
    }
    syncTray(preferences)
    syncUpdatePreferences(preferences)
  }

  const update = handlers['desktop:updatePreferences']
  handlers['desktop:updatePreferences'] = (...values) => {
    const parsed = desktopArgValidators['desktop:updatePreferences'].safeParse(values)
    if (!parsed.success) throw new Error('快捷键或默认目标无效')
    const [patch] = parsed.data
    const persist = () => {
      const next = update(patch)
      syncTray(next)
      syncUpdatePreferences(next)
      return next
    }
    return patch.quickCaptureShortcut ? bind(patch.quickCaptureShortcut, persist)! : persist()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    app.removeListener('will-quit', dispose)
    unregister?.()
    tray.destroy()
    updates.dispose()
    if (capture && !capture.isDestroyed()) capture.destroy()
  }
  syncVault()
  if (!options.disableAutoUpdateCheck) updates.scheduleStartupCheck()
  app.once('will-quit', dispose)
  return { handlers, updates, captureContents, open, hide, toggle, toggleFromTray, syncVault, dispose }
}
