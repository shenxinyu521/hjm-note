import { uuidv7 } from '../../../shared/ids'

export type RenderPdf = (html: string) => Promise<Buffer>

/** Load the self-contained article entirely in memory. An isolated session
 * avoids the data-URL size limit and never exposes the vault or its preload. */
export const renderHtmlToPdf: RenderPdf = async html => {
  const { BrowserWindow } = await import('electron')
  const scheme = 'hjm-print-' + uuidv7()
  const win = new BrowserWindow({
    show: false, width: 960, height: 1200,
    webPreferences: {
      offscreen: true, partition: 'hjm-print', sandbox: true,
      contextIsolation: true, nodeIntegration: false, javascript: false, webSecurity: true
    }
  })
  const contents = win.webContents
  const protocol = contents.session.protocol
  const url = scheme + '://local/article'
  try {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    contents.session.setPermissionRequestHandler((_sender, _permission, reply) => reply(false))
    protocol.handle(scheme, request => request.url === url
      ? new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
      : new Response(null, { status: 404 }))
    await win.loadURL(url)
    return await contents.printToPDF({
      pageSize: 'A4', preferCSSPageSize: true, printBackground: true, generateTaggedPDF: true,
      // The shared print stylesheet owns the physical page margins.
      margins: { top: 0, bottom: 0, left: 0, right: 0 }
    })
  } finally {
    try { protocol.unhandle(scheme) } finally { if (!win.isDestroyed()) win.destroy() }
  }
}
