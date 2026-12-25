import { createHash } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmdirSync,
  unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { DocumentSummary } from '../../../shared/types'
import type { VaultManager } from '../../vault/vaultManager'
import { resolveAssetFilePath } from '../editor/assetService'

const exists = (file: string) => lstatSync(file, { throwIfNoEntry: false })
const identity = (name: string) => name.normalize('NFC').toLowerCase()

function safeStem(title: string) {
  const clean = title.normalize('NFC').replace(/[\\/:*?"<>|#\[\]\u0000-\u001f\u007f]/g, ' ')
    .trim().replace(/^\.+|[. ]+$/g, '').replace(/\s+/g, ' ').trim() || '未命名文档'
  // Leave room for suffixes under both UTF-8 and UTF-16 filename limits.
  let name = ''
  for (const character of clean) {
    if (Buffer.byteLength(name + character) > 180) break
    name += character
  }
  name = name.replace(/[. ]+$/, '')
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name)) name = '_' + name
  return name.trimEnd()
}

export function readAsset(manager: VaultManager, id: string) {
  const asset = resolveAssetFilePath(manager, id)
  if (!asset) throw new Error('找不到文档引用的本地附件，请检查知识库的 assets 文件夹')
  const bytes = readFileSync(asset.filePath)
  const name = basename(asset.filePath)
  if (createHash('sha256').update(bytes).digest('hex') !== name.slice(0, 64)) throw new Error('本地附件校验失败')
  return { name, bytes, mimeType: asset.mimeType }
}

/** Publish exclusively, never replacing a pre-existing note, symlink or asset.
 * On failure, clean up only the new entries belonging to this export. */
export class ExportTarget {
  readonly root: string
  readonly assets = new Map<string, string>()
  private files: string[] = []
  private folders: string[] = []

  constructor(dir: string) {
    if (!isAbsolute(dir)) throw new Error('请选择本地导出位置')
    const selected = resolve(dir)
    if (!exists(selected)) mkdirSync(selected, { recursive: true, mode: 0o700 })
    if (!exists(selected)?.isDirectory()) throw new Error('导出位置不是有效的文件夹')
    this.root = realpathSync(selected)
  }

  paths(docs: DocumentSummary[]) {
    const result = new Map<string, string>()
    const children = new Set(docs.map(doc => doc.parentId))
    const directories = new Map<string, string>()
    const names = new Map<string, Set<string>>()
    names.set(this.root, new Set(['assets', ...readdirSync(this.root).map(identity)]))
    for (const doc of docs) {
      const folder = (doc.parentId && directories.get(doc.parentId)) || this.root
      const used = names.get(folder)!
      const stem = safeStem(doc.title)
      let name = stem
      for (let n = 2; used.has(identity(name)) || used.has(identity(name + '.md')); n++) {
        name = stem + ' (' + n + ')'
      }
      used.add(identity(name))
      used.add(identity(name + '.md'))
      result.set(doc.id, join(folder, name + '.md'))
      if (children.has(doc.id)) {
        const sub = join(folder, name)
        this.createDirectory(sub)
        directories.set(doc.id, sub)
        names.set(sub, new Set())
      }
    }
    return result
  }

  private createDirectory(dir: string) {
    mkdirSync(dir, { mode: 0o700 })
    this.folders.push(dir)
  }

  write(path: string, bytes: Buffer) {
    if (exists(path)) throw new Error('目标文件已存在，请选择其他文件名')
    const fd = openSync(path, 'wx', 0o600)
    this.files.push(path)
    try { writeFileSync(fd, bytes) } finally { closeSync(fd) }
  }

  copyAsset(manager: VaultManager, id: string, notePath: string) {
    let dest = this.assets.get(id)
    if (!dest) {
      const { name, bytes } = readAsset(manager, id)
      const folder = join(this.root, 'assets')
      if (!exists(folder)) this.createDirectory(folder)
      if (!exists(folder)?.isDirectory()) throw new Error('导出位置的 assets 不是本地文件夹')
      dest = join(folder, name)
      const file = exists(dest)
      if (!file) this.write(dest, bytes)
      else if (!file.isFile() || file.size !== bytes.length || !readFileSync(dest).equals(bytes)) {
        throw new Error('导出位置存在同名但内容不符的附件')
      }
      this.assets.set(id, dest)
    }
    return relative(dirname(notePath), dest).split(sep).join('/')
  }

  rollback() {
    for (const file of this.files.reverse()) {
      try { unlinkSync(file) } catch { /* Already removed or no longer writable. */ }
    }
    for (const dir of this.folders.reverse()) {
      try { rmdirSync(dir) } catch { /* Never remove non-empty destinations. */ }
    }
  }
}

export function singleTarget(targetPath: string, extension: string) {
  if (!isAbsolute(targetPath) || extname(targetPath).toLowerCase() !== extension) {
    throw new Error('请选择扩展名为 ' + extension + ' 的本地文件')
  }
  const target = new ExportTarget(dirname(targetPath))
  const path = join(target.root, basename(targetPath))
  if (exists(path)) throw new Error('目标文件已存在，请选择其他文件名')
  return { target, path }
}
