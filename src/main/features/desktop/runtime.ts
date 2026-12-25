import type { BrowserWindow } from 'electron'
import { DEFAULT_CAPTURE_SHORTCUT, desktopArgValidators, type DesktopPreferences } from '../../../shared/contracts/desktop'
import type { VaultManager } from '../../vault/vaultManager'
import { createDesktopHandlers } from './handlers'
import { electron } from './electron'
import {
  createQuickCaptureWindow, hideQuickCaptureWindow, registerQuickCaptureShortcut, showQuickCaptureWindow,
  toggleQuickCaptureWindow, type QuickCaptureWindowOptions
} from './quickCaptureWindow'

export interface DesktopRuntimeOptions extends Omit<QuickCaptureWindowOptions, 'show' | 'theme'> {
  disableGlobalShortcuts?: boolean
  onShortcutChange?: (shortcut: string) => void
}

/** Own the native panel and accelerator. The shell registers all handlers once,
 * with a live getter so closed panels and previous vaults immediately lose access. */
export function installDesktopRuntime(manager: VaultManager, options: DesktopRuntimeOptions = {}) {
  const { app } = electron()
  const handlers = createDesktopHandlers(manager)
  let disposed = false
  let capture: BrowserWindow | undefined
  let vaultId: string | undefined
  let shortcut: string | undefined
  let unregister: (() => void) | undefined

  function captureContents() {
    if (!disposed && capture && !capture.isDestroyed() && vaultId === manager.vaultId) return capture.webContents
  }

  function present(show: (win: BrowserWindow) => void) {
    if (disposed) return
    syncVault()
    if (capture && !capture.isDestroyed()) show(capture)
    else capture = createQuickCaptureWindow({ ...options, theme: manager.getSettings().theme })
  }

  function toggle() { present(toggleQuickCaptureWindow) }
  function open() { present(showQuickCaptureWindow) }
  function hide() { if (capture && captureContents()) hideQuickCaptureWindow(capture) }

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
    vaultId = manager.vaultId
    let requested = DEFAULT_CAPTURE_SHORTCUT
    try {
      requested = handlers['desktop:getPreferences']().quickCaptureShortcut
      bind(requested)
    } catch (error) {
      unregister?.()
      unregister = undefined
      shortcut = undefined
      // System-wide registration can fail even when the in-app menu is usable.
      options.onShortcutChange?.(requested)
      options.onError?.(error instanceof Error ? error.message : '速记快捷键注册失败')
    }
  }

  const update = handlers['desktop:updatePreferences']
  handlers['desktop:updatePreferences'] = (...values) => {
    const parsed = desktopArgValidators['desktop:updatePreferences'].safeParse(values)
    if (!parsed.success) throw new Error('快捷键或默认目标无效')
    const [patch] = parsed.data
    const persist = () => update(patch)
    return patch.quickCaptureShortcut ? bind(patch.quickCaptureShortcut, persist)! : persist()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    app.removeListener('will-quit', dispose)
    unregister?.()
    if (capture && !capture.isDestroyed()) capture.destroy()
  }
  syncVault()
  app.once('will-quit', dispose)
  return { handlers, captureContents, open, hide, toggle, syncVault, dispose }
}
