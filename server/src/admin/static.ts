import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, relative, sep } from 'node:path'
import { Readable } from 'node:stream'
import type { Handler, Hono } from 'hono'
import { getMimeType } from 'hono/utils/mime'
import type { ServerConfig } from '../config.js'
import type { CloudEnv } from '../types.js'

function contains(root: string, path: string): boolean {
  const diff = relative(root, path)
  return diff !== '..' && !diff.startsWith('..' + sep) && !isAbsolute(diff)
}

export function serveAdmin(app: Hono<CloudEnv>, config: ServerConfig): void {
  const { adminDistDir, adminPath } = config
  if (!existsSync(adminDistDir)) return
  const root = realpathSync(adminDistDir)
  const data = realpathSync(config.dataDir)
  if (contains(root, data) || ['blobs', 'backups'].some(folder => contains(realpathSync(join(data, folder)), root))) {
    throw new Error('ADMIN_DIST_DIR 不能暴露数据目录、附件或备份')
  }
  const serve: Handler<CloudEnv> = c => {
    let relative: string
    try {
      relative = decodeURIComponent(c.req.path.slice(adminPath.length)).replace(/^\/+/, '')
    } catch {
      return c.notFound()
    }
    if (/[\\\0]/.test(relative) || relative.split('/').some(part => part.startsWith('.'))) return c.notFound()
    let path = join(root, relative)
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      if (extname(relative)) return c.notFound()
      path = join(root, 'index.html')
    }
    if (!existsSync(path) || !contains(root, realpathSync(path))) return c.notFound()
    c.header('Content-Security-Policy', "default-src 'self'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:")
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Cache-Control', 'no-cache')
    if (path === join(root, 'index.html')) {
      // Vite uses relative asset URLs. Keep them rooted at ADMIN_PATH even for deep SPA links.
      const html = readFileSync(path, 'utf8')
      const base = `<base href="${adminPath}/">`
      return c.html(html.replace(/<head\b[^>]*>/i, match => match + base))
    }
    c.header('Content-Type', getMimeType(path) ?? 'application/octet-stream')
    return c.body(Readable.toWeb(createReadStream(path)))
  }
  app.get(adminPath, serve)
  app.get(adminPath + '/*', serve)
}
