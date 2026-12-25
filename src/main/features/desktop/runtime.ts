import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import {
  desktopArgValidators, type DesktopChannel, type DesktopPreferences
} from '../../../shared/contracts/desktop'
import type { VaultManager } from '../../vault/vaultManager'
import { createDesktopHandlers } from './handlers'
import { electron } from './electron'
import {
  createQuickCaptureWindow, registerQuickCaptureShortcut, toggleQuickCaptureWindow, type QuickCaptureWindowOptions
} from './quickCaptureWindow'

export interface DesktopRuntimeOptions extends Omit<QuickCaptureWindowOptions, 'show' | 'theme'> {
  mainContents: () => WebContents | undefined
}

/** Optional composition root for the shell. Registers only the desktop group,
 * leaving the shell's single-sender policy intact for all other channels. */
export function installDesktopRuntime(manager: VaultManager, options: DesktopRuntimeOptions) {
  const { ipcMain, app } = electron()
  const handlers = createDesktopHandlers(manager)
  const channels = Object.keys(desktopArgValidators) as DesktopChannel[]
  let disposed = false
  let capture: BrowserWindow | undefined
  let vaultId: string | undefined
  let shortcut: string | undefined
  let unregister: (() => void) | undefined

  function toggle() {
    if (disposed) return
    if (vaultId !== manager.vaultId) syncVault()
    if (capture && !capture.isDestroyed()) toggleQuickCaptureWindow(capture)
    else capture = createQuickCaptureWindow({ ...options, theme: manager.getSettings().theme })
  }

  function bind(next: string, persist?: () => DesktopPreferences) {
    if (next === shortcut) return persist?.()
    // Reserve the replacement first. Failed registration or disk writes must
    // leave the user's working accelerator intact.
    const release = registerQuickCaptureShortcut(next, toggle)
    try {
      const value = persist?.()
      unregister?.()
      shortcut = next
      unregister = release
      return value
    } catch (error) {
      release()
      throw error
    }
  }

  function syncVault() {
    if (disposed || vaultId === manager.vaultId) return
    if (capture && !capture.isDestroyed()) capture.destroy()
    capture = undefined
    vaultId = manager.vaultId
    try {
      bind(handlers['desktop:getPreferences']().quickCaptureShortcut)
    } catch (error) {
      unregister?.()
      unregister = undefined
      shortcut = undefined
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

  for (const channel of channels) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const main = event.sender === options.mainContents()
      const quick = capture && !capture.isDestroyed() && event.sender === capture.webContents &&
        vaultId === manager.vaultId && (channel === 'desktop:getPreferences' || channel === 'desktop:quickCapture')
      if (!(main || quick) || event.senderFrame !== event.sender.mainFrame) {
        return { ok: false, message: '无权访问此知识库' }
      }
      try {
        if (main) syncVault()
        // Each handler validates its full tuple, including excess arguments.
        const value: unknown = Reflect.apply(handlers[channel], undefined, args)
        return { ok: true, value }
      } catch (error) {
        return { ok: false, message: error instanceof Error && !('code' in error) ? error.message : '操作失败，请检查本地文件' }
      }
    })
  }

  function dispose() {
    if (disposed) return
    disposed = true
    app.removeListener('will-quit', dispose)
    unregister?.()
    if (capture && !capture.isDestroyed()) capture.destroy()
    for (const channel of channels) ipcMain.removeHandler(channel)
  }
  syncVault()
  app.once('will-quit', dispose)
  return { toggle, syncVault, dispose }
}
