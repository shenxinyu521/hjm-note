import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseFrontmatter, type ImportFolderInput, type ImportReport } from '../../../shared/contracts/portability'
import { titleKey } from '../../../shared/contracts/knowledge'
import { uuidv7 } from '../../../shared/ids'

const imageTypes = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.webp', 'image/webp'],
  ['.gif', 'image/gif'], ['.bmp', 'image/bmp'], ['.avif', 'image/avif']
])
const ignored = new Set(['.git', '.obsidian', '.hjmnote', '.DS_Store', '.trash', 'node_modules', '__MACOSX'])
const stem = (name: string) => name.slice(0, name.length - extname(name).length)
export const imageType = (file: string) => imageTypes.get(extname(file).toLowerCase())
type Frontmatter = ReturnType<typeof parseFrontmatter>['attributes']

export interface SourcePage {
  id: string
  path: string
  title: string
  attributes: Frontmatter
  body: string
  folder?: boolean
}

function inside(root: string, path: string) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

function unique<T>(map: Map<string, T | null>, key: string, value: T) {
  const name = titleKey(key)
  if (name) map.set(name, map.has(name) && map.get(name) !== value ? null : value)
}

/** Build a whitelist before creating anything. A link in a note can only select
 * one of the files seen by this walk, never an arbitrary OS path. */
export class ImportSource {
  readonly root: string
  readonly pages: SourcePage[] = []
  readonly tables: string[] = []
  private readonly directories = new Map<string, SourcePage>()
  private readonly images = new Map<string, string>()
  private readonly imageNames = new Map<string, string | null>()
  private readonly paths = new Map<string, SourcePage>()
  private readonly names = new Map<string, SourcePage | null>()
  private readonly mode: ImportFolderInput['mode']

  constructor(input: ImportFolderInput, readonly report: ImportReport) {
    // lstat follows the last symlink when a directory path ends in a slash.
    const selected = resolve(input.sourceDir)
    if (!isAbsolute(input.sourceDir) || !lstatSync(selected, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error('请选择可读取的本地文件夹')
    }
    this.root = realpathSync(selected)
    this.mode = input.mode
    const pending = [this.root]
    for (const folder of pending) {
      if (realpathSync(folder) !== folder) {
        report.skippedFiles++
        this.warn(folder, '目录已重定向，已跳过')
        continue
      }
      const entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        const path = join(folder, entry.name)
        if (ignored.has(entry.name) || entry.name.startsWith('.')) continue
        if (entry.isSymbolicLink()) {
          report.skippedFiles++
          this.warn(path, '已跳过符号链接')
        } else if (entry.isDirectory()) pending.push(path)
        else if (!entry.isFile()) report.skippedFiles++
        else if (imageType(path)) {
          this.images.set(path.normalize('NFC'), path)
          unique(this.imageNames, entry.name, path)
        } else if (/\.csv$/i.test(path)) this.tables.push(path)
        else if (/\.(?:md|markdown)$/i.test(path)) {
          const text = this.text(path)
          if (text === undefined) continue
          const { attributes, body } = parseFrontmatter(text.replace(/\r\n?/g, '\n'))
          const title = typeof attributes.title === 'string' ? attributes.title.replaceAll('\0', '').trim() : ''
          const page = { id: uuidv7(), path, attributes, body, title: (title || this.title(path)).slice(0, 1024) }
          this.pages.push(page)
          this.paths.set(path.normalize('NFC'), page)
          this.paths.set(stem(path).normalize('NFC'), page)
        } else report.skippedFiles++
      }
    }
    // A Notion page and its same-stem directory represent a single parent.
    // Likewise, re-importing a vault export must not create a second level.
    for (const path of [...this.pages.map(page => page.path), ...this.tables]) {
      for (let dir = dirname(path); dir !== this.root && !this.directories.has(dir); dir = dirname(dir)) {
        const page = this.paths.get(dir.normalize('NFC'))
        const folder = page ?? { id: uuidv7(), path: dir, title: this.title(dir, true), attributes: {}, body: '', folder: true }
        this.directories.set(dir, folder)
        if (!page) this.pages.push(folder)
      }
    }
    this.pages.sort((a, b) => a.path.split(sep).length - b.path.split(sep).length)
    for (const page of this.pages) {
      unique(this.names, page.title, page)
      unique(this.names, this.title(page.path, page.folder), page)
      const aliases = page.attributes.aliases ?? page.attributes.alias ?? []
      for (const alias of typeof aliases === 'string' ? [aliases] : aliases) unique(this.names, alias, page)
      if (typeof page.attributes.id === 'string') unique(this.names, page.attributes.id, page)
    }
  }

  title(path: string, folder = false) {
    const name = folder ? basename(path) : stem(basename(path))
    const clean = this.mode === 'obsidian' ? name : name.replace(/\s+[\da-f]{32}(?:_all)?$/i, '')
    return clean.trim() || '未命名文档'
  }

  parent(path: string) { return this.directories.get(dirname(path))?.id ?? null }
  warn(path: string, reason: string) { this.report.warnings.push(relative(this.root, path) + ' · ' + reason) }

  read(path: string, max: number): Buffer {
    if (!inside(this.root, path) || realpathSync(path) !== path) throw new Error('无法读取越界路径或符号链接')
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > max) throw new Error('文件类型无效或超过大小限制')
      return readFileSync(fd)
    } finally { closeSync(fd) }
  }

  text(path: string) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(this.read(path, 40_000_000))
      if (text.includes('\0') || text.length > 10_000_000) throw new Error()
      return text
    } catch {
      this.report.skippedFiles++
      this.warn(path, '无法读取 UTF-8 文本或内容超过 1,000 万字符')
    }
  }

  resolve(from: string, raw: string, image: true): string | undefined
  resolve(from: string, raw: string, image: false): SourcePage | undefined
  resolve(from: string, raw: string, image: boolean) {
    let name = raw.trim().replace(/^<|>$/g, '').split(/[?#]/, 1)[0]!
    try { name = decodeURIComponent(name) } catch { /* A literal percent is valid in a filename. */ }
    name = name.normalize('NFC').replaceAll('\\', '/')
    if (!name || name.includes('\0') || name.startsWith('/') || /^[a-z][\w+.-]*:/i.test(name)) return
    const local = resolve(dirname(from), name)
    if (!inside(this.root, local)) return
    const paths = image ? this.images : this.paths
    for (const path of [local, resolve(this.root, name)]) {
      const match = paths.get(path.normalize('NFC'))
      if (match) return match
    }
    // Obsidian can link to a unique basename anywhere in the vault. Never
    // guess when a path was explicit or multiple attachments share a name.
    if (name.includes('/')) return
    return image ? this.imageNames.get(titleKey(name)) ?? undefined
      : this.names.get(titleKey(name.replace(/\.(?:md|markdown)$/i, ''))) ?? undefined
  }
}
