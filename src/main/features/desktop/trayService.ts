import { join } from 'node:path'
import type { Rectangle, Size, Tray } from 'electron'
import type { DesktopPreferences } from '../../../shared/contracts/desktop'
import { electron } from './electron'

/** Tray, display and BrowserWindow coordinates are all in DIP, even across mixed-DPI displays. */
export function computePopoverBounds(trayBounds: Rectangle, workArea: Rectangle, windowSize: Size): Rectangle {
  const margin = Math.min(12, Math.floor(workArea.width / 2))
  const width = Math.min(windowSize.width, workArea.width - 2 * margin)
  const height = Math.min(windowSize.height, workArea.height)
  const center = trayBounds.x + trayBounds.width / 2
  const below = trayBounds.y + trayBounds.height + 6
  return {
    x: Math.max(workArea.x + margin, Math.min(Math.round(center - width / 2),
      workArea.x + workArea.width - margin - width)),
    y: Math.max(workArea.y, Math.min(Math.round(below), workArea.y + workArea.height - height)),
    width, height
  }
}

export interface TrayActions {
  onOpenMainWindow: () => void
  onOpenDaily: () => void
  onOpenUpdates: () => void
  onQuit: () => void
}

export class TrayService {
  private tray?: Tray
  private shortcut = ''

  constructor(private readonly actions: TrayActions & { toggleFromTray: (bounds: Rectangle) => void }) {}

  sync({ showTrayIcon, quickCaptureShortcut }: Pick<DesktopPreferences, 'showTrayIcon' | 'quickCaptureShortcut'>) {
    if (process.platform !== 'darwin' || process.env.HJM_DISABLE_TRAY === '1' || !showTrayIcon) {
      this.destroy()
      return
    }
    this.shortcut = quickCaptureShortcut
    if (this.tray) return
    const { app, nativeImage, Tray, Menu } = electron()
    if (!Tray || !nativeImage) return
    const path = app.isPackaged ? join(process.resourcesPath, 'tray', 'trayTemplate.png')
      : join(app.getAppPath(), 'build', 'trayTemplate.png')
    const image = nativeImage.createFromPath(path)
    if (image.isEmpty()) throw new Error('无法读取状态栏图标')
    image.setTemplateImage(true)
    const tray = new Tray(image)
    this.tray = tray
    tray.setToolTip('HJM·NOTE · 闪念速记')
    tray.setIgnoreDoubleClickEvents(true)
    const toggle = () => {
      if (this.tray === tray) this.actions.toggleFromTray(tray.getBounds())
    }
    tray.on('click', toggle)
    // A permanent context menu would intercept left clicks on macOS.
    tray.on('right-click', () => {
      if (this.tray !== tray) return
      tray.popUpContextMenu(Menu.buildFromTemplate([
        { label: '闪念速记', accelerator: this.shortcut, click: toggle },
        { label: '打开今日日记', click: this.actions.onOpenDaily },
        { label: '打开 HJM·NOTE 主窗口', click: this.actions.onOpenMainWindow },
        { type: 'separator' },
        { label: '检查更新…', click: this.actions.onOpenUpdates },
        { type: 'separator' },
        { label: '退出 HJM·NOTE', click: this.actions.onQuit }
      ]))
    })
  }

  destroy() {
    this.tray?.destroy()
    this.tray = undefined
  }
}
