import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, protocol, shell, type MenuItemConstructorOptions } from 'electron'
import { accelerator, commands } from '../shared/commands'
import { appEvents, type MenuCommand } from '../shared/ipc'
import { installDesktopRuntime } from './features/desktop'
import { serveAsset } from './features/editor/assetProtocol'
import { maybeRunAutoBackup } from './features/portability'
import { createHandlers, registerHandlers } from './ipc/registerHandlers'
import { VaultManager } from './vault/vaultManager'

const isMac = process.platform === 'darwin'
const override = process.env.HJM_VAULT_DIR ? resolve(process.env.HJM_VAULT_DIR) : undefined
app.setName('HJM·NOTE')
protocol.registerSchemesAsPrivileged([{
  scheme: 'hjm-asset',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false }
}])
// Isolate Chromium storage, vault history and the single-instance lock as well as the DB.
const profile = override ? join(override, '.hjmnote', 'profile') : join(app.getPath('appData'), 'HJM·NOTE')
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', profile)

let window: BrowserWindow | null = null
let quitting = false
let installingUpdate = false

type PanelEvent = typeof appEvents.openUpdates | typeof appEvents.openChangelog | typeof appEvents.openFeedback
// The renderer subscribes to desktop panels only after the lazy workspace mounts.
let panelsReady = false
let pendingPanel: PanelEvent | undefined

function showWindow() {
  if (!window) {
    createWindow()
    return
  }
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 960, minHeight: 620, show: false, title: app.name,
    ...(isMac ? {
      titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 12 }, vibrancy: 'sidebar' as const
    } : { autoHideMenuBar: true }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true
    }
  })
  window = win
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) panelsReady = false
  })
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  win.once('ready-to-show', () => win.show())

  let closing = false
  let confirmed = false
  win.on('close', event => {
    if (confirmed || installingUpdate || contents.isCrashed() || contents.isLoadingMainFrame()) return
    event.preventDefault()
    if (closing) return
    closing = true
    contents.send(appEvents.requestClose)
  })
  function confirmClose(event: Electron.IpcMainEvent, saved: unknown) {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame || !closing) return
    closing = false
    if (saved !== true) {
      quitting = false
      return
    }
    confirmed = true
    if (quitting) app.quit()
    else win.close()
  }
  ipcMain.on(appEvents.confirmClose, confirmClose)
  win.once('closed', () => {
    ipcMain.removeListener(appEvents.confirmClose, confirmClose)
    window = null
    panelsReady = false
    pendingPanel = undefined
    // A hidden panel must not keep the process running after the last workspace closes.
    if (!isMac && !quitting && BrowserWindow.getAllWindows().length) app.quit()
  })

  const devURL = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && process.env.NODE_ENV_ELECTRON_VITE === 'development' && devURL &&
    new URL(devURL).hostname === '127.0.0.1') void win.loadURL(devURL)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function sendMainEvent(event: PanelEvent) {
  if (!window?.isFocused() || window.isMinimized()) showWindow()
  if (panelsReady) window?.webContents.send(event)
  else pendingPanel = event
}

function sendCommand(command: MenuCommand) {
  const creating = !window
  if (!window?.isFocused() || window.isMinimized()) showWindow()
  const contents = window?.webContents
  if (!contents) return
  const send = () => contents.send(appEvents.command, command)
  if (creating || contents.isLoadingMainFrame()) contents.once('did-finish-load', send)
  else send()
}

function openUpdatesPanel() { sendMainEvent(appEvents.openUpdates) }
function openChangelogModal() { sendMainEvent(appEvents.openChangelog) }
function openFeedbackModal() { sendMainEvent(appEvents.openFeedback) }

function installMenu(toggleCapture: () => void, captureShortcut: string) {
  function action(id: MenuCommand, label: string = commands[id][0]): MenuItemConstructorOptions {
    if (id === 'quickCapture') return {
      label, accelerator: captureShortcut, click: toggleCapture
    }
    return {
      label, accelerator: accelerator(id),
      click: (_item, focused) => {
        // The frameless capture panel has no tabs. Let its own close handler
        // preserve the draft instead of closing a tab behind the panel.
        if (id === 'closeTab' && focused && focused !== window) {
          focused.close()
          return
        }
        sendCommand(id)
      }
    }
  }
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  const template: MenuItemConstructorOptions[] = [
    { label: '文件', submenu: [
      action('new'), action('newFolder'), action('child'), action('daily'), action('quickCapture'), separator,
      action('newDatabase'), action('newCanvas'), separator,
      action('save'), action('duplicateDoc'), action('copyMarkdown'), action('favorite'), action('templates'), action('saveTemplate'),
      action('history'), separator, action('cloudSync'), action('transfer'), action('vault'),
      ...(!isMac ? [action('preferences')] : []), separator, action('closeTab'), { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' }
    ] },
    { label: '编辑', submenu: [
      { role: 'undo' }, { role: 'redo' }, separator, { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
      { role: 'selectAll' }, separator, action('edit'), action('find'), action('search')
    ] },
    { label: '视图', submenu: [
      action('palette'), action('switcher'), separator, action('sidebar'), action('inspector'),
      action('focus'), action('typewriter', '打字机聚焦模式'), action('theme'), separator,
      action('tasks', '今日与待办'), action('graph'), action('aiAssistant'), action('manageTags'), action('trashView'),
      separator, action('navigateBack'), action('navigateForward'), separator, action('splitRight'), action('splitDown'), action('previousTab'), action('nextTab'),
      separator, { role: 'togglefullscreen' }
    ] },
    { role: 'windowMenu' },
    { label: '帮助', role: 'help', submenu: [
      { label: '问题反馈…', accelerator: accelerator('feedback'), click: openFeedbackModal },
      separator,
      { label: '检查更新…', click: openUpdatesPanel },
      { label: '更新日志…', click: openChangelogModal }
    ] }
  ]
  if (isMac) template.unshift({ label: app.name, submenu: [
    { role: 'about' }, { label: '检查更新…', click: openUpdatesPanel }, { label: '更新日志…', click: openChangelogModal },
    { label: '问题反馈…', accelerator: accelerator('feedback'), click: openFeedbackModal },
    separator, action('preferences'), separator, { role: 'services' },
    separator, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, separator, { role: 'quit' }
  ] })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function start() {
  if (isMac) {
    app.setAboutPanelOptions({
      applicationName: 'HJM·NOTE',
      applicationVersion: app.getVersion(),
      version: app.getVersion(),
      copyright: 'HJM·NOTE · Local-First Knowledge Studio'
    })
    if (!app.isPackaged) {
      const devIconPath = join(app.getAppPath(), 'build', 'icon.png')
      if (existsSync(devIconPath)) {
        const icon = nativeImage.createFromPath(devIconPath)
        if (!icon.isEmpty()) app.dock?.setIcon(icon)
      }
    }
  }
  const manager = new VaultManager(profile, override ?? join(app.getPath('documents'), 'HJM·NOTE'))
  manager.initialize(override)
  protocol.handle('hjm-asset', request => serveAsset(manager, request, url => net.fetch(url)))
  app.on('will-quit', () => manager.close())
  app.on('before-quit', () => { quitting = true })
  app.on('window-all-closed', () => { if (!isMac && !quitting) app.quit() })
  app.on('activate', showWindow)
  let captureShortcut = accelerator('quickCapture')
  const toggleCapture = () => desktop.toggle()
  const desktop = installDesktopRuntime(manager, {
    onOpenMainWindow: showWindow,
    onOpenDaily: () => sendCommand('daily'),
    onOpenUpdates: openUpdatesPanel,
    onQuit: () => { quitting = true; app.quit() },
    disableGlobalShortcuts: process.env.HJM_DISABLE_GLOBAL_SHORTCUTS === '1',
    disableAutoUpdateCheck: !!override || process.env.HJM_DISABLE_AUTO_UPDATE === '1',
    onShortcutChange: shortcut => {
      captureShortcut = shortcut
      if (window) installMenu(toggleCapture, shortcut)
    },
    onUpdateStateChange: state => {
      if (window && !window.isDestroyed()) window.webContents.send(appEvents.updateState, state)
    },
    onBeforeInstallUpdate: () => {
      quitting = true
      installingUpdate = true
    },
    onError: message => dialog.showErrorBox('闪念速记', message)
  })
  const handlers = createHandlers(manager, async () => {
    if (!window) return null
    const result = await dialog.showOpenDialog(window, {
      title: '选择文件夹', properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  }, {
    desktop,
    appVersion: app.getVersion(),
    saveDialog: async (filename, format) => {
      if (!window) return null
      const extension = format === 'markdown' ? 'md' : format
      const result = await dialog.showSaveDialog(window, {
        title: '导出文档', defaultPath: filename,
        filters: [{ name: format === 'markdown' ? 'Markdown' : format.toUpperCase(), extensions: [extension] }]
      })
      return result.canceled ? null : result.filePath ?? null
    },
    openExternal: url => shell.openExternal(url),
    autoStartSync: true,
    onSyncStateChange: state => {
      if (window && !window.isDestroyed()) window.webContents.send(appEvents.syncState, state)
    },
    onVaultPulled: notice => {
      if (window && !window.isDestroyed()) window.webContents.send(appEvents.vaultPulled, notice)
    },
    onAiStreamEvent: event => {
      if (window && !window.isDestroyed()) window.webContents.send(appEvents.aiStreamEvent, event)
    },
    onAgentStreamEvent: event => {
      if (window && !window.isDestroyed()) window.webContents.send(appEvents.agentStreamEvent, event)
    },
    registerDisposer: dispose => {
      app.once('will-quit', dispose)
    }
  })
  // DesktopProvider reads update state after subscribing to both native events.
  // Opening an item repeatedly during launch should show just the last panel.
  const readUpdateState = handlers['desktop:getUpdateState']
  handlers['desktop:getUpdateState'] = () => {
    const state = readUpdateState()
    panelsReady = true
    if (pendingPanel) {
      window?.webContents.send(pendingPanel)
      pendingPanel = undefined
    }
    return state
  }
  const unregister = registerHandlers(ipcMain, () => window?.webContents, handlers, desktop.captureContents)
  app.once('will-quit', unregister)
  if (!override) {
    const autoBackupTimer = setTimeout(() => {
      void maybeRunAutoBackup(manager).catch(() => {})
    }, 15_000)
    autoBackupTimer.unref()
    app.once('will-quit', () => clearTimeout(autoBackupTimer))
  }
  installMenu(toggleCapture, captureShortcut)
  createWindow()
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => { if (app.isReady()) showWindow() })
  void app.whenReady().then(start).catch((error: unknown) => {
    dialog.showErrorBox('无法打开 HJM·NOTE', error instanceof Error ? error.message : '请检查知识库文件夹')
    app.quit()
  })
}
