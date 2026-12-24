import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, type MenuItemConstructorOptions } from 'electron'
import { accelerator, commands } from '../shared/commands'
import { appEvents, type MenuCommand } from '../shared/ipc'
import { serveAsset } from './features/editor/assetProtocol'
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
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-attach-webview', event => event.preventDefault())
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  win.once('ready-to-show', () => win.show())

  let closing = false
  let confirmed = false
  win.on('close', event => {
    if (confirmed || contents.isCrashed() || contents.isLoadingMainFrame()) return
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
  })

  const devURL = process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && process.env.NODE_ENV_ELECTRON_VITE === 'development' && devURL &&
    new URL(devURL).hostname === '127.0.0.1') void win.loadURL(devURL)
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

function installMenu() {
  function action(id: MenuCommand): MenuItemConstructorOptions {
    return {
      label: commands[id][0], accelerator: accelerator(id),
      click: () => {
        if (window) window.webContents.send(appEvents.command, id)
        else showWindow()
      }
    }
  }
  const separator: MenuItemConstructorOptions = { type: 'separator' }
  const template: MenuItemConstructorOptions[] = [
    { label: '文件', submenu: [
      action('new'), action('child'), action('daily'), action('newDatabase'), separator,
      action('save'), action('favorite'), action('templates'), action('saveTemplate'),
      separator, action('vault'), action('closeTab'), { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' }
    ] },
    { label: '编辑', submenu: [
      { role: 'undo' }, { role: 'redo' }, separator, { role: 'cut' }, { role: 'copy' }, { role: 'paste' },
      { role: 'selectAll' }, separator, action('edit'), action('search')
    ] },
    { label: '视图', submenu: [
      action('palette'), action('switcher'), separator, action('sidebar'), action('inspector'),
      action('focus'), action('theme'), separator, action('graph'), action('trashView'),
      separator, action('splitRight'), action('splitDown'), action('previousTab'), action('nextTab'),
      separator, { role: 'togglefullscreen' }
    ] },
    { role: 'windowMenu' }
  ]
  if (isMac) template.unshift({ role: 'appMenu' })
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

async function start() {
  const manager = new VaultManager(profile, override ?? join(app.getPath('documents'), 'HJM·NOTE'))
  manager.initialize(override)
  protocol.handle('hjm-asset', request => serveAsset(manager, request, url => net.fetch(url)))
  app.on('will-quit', () => manager.close())
  app.on('before-quit', () => { quitting = true })
  app.on('window-all-closed', () => { if (!isMac) app.quit() })
  app.on('activate', showWindow)
  registerHandlers(ipcMain, () => window?.webContents, createHandlers(manager, async () => {
    if (!window) return null
    const result = await dialog.showOpenDialog(window, {
      title: '选择知识库文件夹', properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0] ?? null
  }))
  installMenu()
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
