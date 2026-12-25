import { createHash } from 'node:crypto'
import { lstatSync, unlinkSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { MAX_ASSET_BYTES, assetExtension, markdownToRichDoc, type ProseMirrorNode } from '../../../shared/contracts/editor'
import { titleKey } from '../../../shared/contracts/knowledge'
import { escapeMarkdownLabel, nextMarkdownFence } from '../../../shared/contracts/portability'
import { uuidv7 } from '../../../shared/ids'
import type { VaultManager } from '../../vault/vaultManager'
import { AssetService } from '../editor/assetService'
import { saveRichContent } from '../editor/richDocumentService'
import { imageType, ImportSource, type SourcePage } from './source'

/** AssetService publishes files immediately. Track only new files for compensation
 * if a later document, database or link insert rolls the outer transaction back. */
export class ImportedAssets {
  private readonly cache = new Map<string, string>()
  private readonly published = new Set<string>()
  private readonly service: AssetService

  constructor(private readonly manager: VaultManager, private readonly source: ImportSource) {
    this.service = new AssetService(manager)
  }

  save(path: string) {
    const previous = this.cache.get(path)
    if (previous) return previous
    const mimeType = imageType(path)!
    let bytes: Buffer
    try { bytes = this.source.read(path, MAX_ASSET_BYTES) } catch { return }
    if (!bytes.length) return
    const hash = createHash('sha256').update(bytes).digest('hex')
    const filename = basename(path).replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').trim()
    const existing = this.manager.db.get<{ filename: string; mimeType: string; deleted: number | null }>(
      'SELECT filename, mime_type AS mimeType, deleted_at AS deleted FROM assets WHERE sha256=?', hash)
    const ext = existing ? assetExtension(existing.filename, existing.mimeType) : extname(filename).slice(1).toLowerCase()
    if (!ext) throw new Error('知识库中的附件记录无效')
    const relativePath = 'assets/' + hash.slice(0, 2) + '/' + hash + '.' + ext
    const file = join(this.manager.vaultRoot, relativePath)
    const exists = lstatSync(file, { throwIfNoEntry: false })
    const record = this.service.save({ filename, mimeType, base64Data: bytes.toString('base64') })
    if (!exists && record.relPath === relativePath) this.published.add(file)
    if (!existing || existing.deleted !== null) this.source.report.importedAssets++
    this.cache.set(path, record.url)
    return record.url
  }

  rollback() {
    for (const file of this.published) {
      try { unlinkSync(file) } catch { /* Keep the original database error. */ }
    }
  }
}

function noteTags(page: SourcePage) {
  const values = page.attributes.tags ?? page.attributes.tag ?? []
  const items = typeof values === 'string' ? values.split(/[,，\s]+/) : values
  return new Set(items.map(value => value.trim().replace(/^#/, '')).filter(Boolean))
}

function collectTags(text: string, tags: Set<string>) {
  for (const match of text.matchAll(/(?:^|[\s(（，。；、])#([\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*)/gu)) {
    if (!/^\d+$/.test(match[1]!)) tags.add(match[1]!)
  }
}

function wiki(target: SourcePage, alias: string, embed: boolean, unique: boolean) {
  const name = unique && !/[\[\]|\r\n]/.test(target.title) ? target.title : target.id
  const label = (alias || target.title).replace(/[[\]|\r\n]/g, ' ').trim()
  return (embed ? '!' : '') + '[[' + name + (label && label !== name ? '|' + label : '') + ']]'
}

interface Image { src: string; alt: string; caption: string; width: number }
const token = /`+[^`\r\n]*`+|(!?)\[\[([^\[\]\r\n]+)\]\]|(!?)\[([^\[\]\\\r\n]*(?:\\.[^\[\]\\\r\n]*)*)\]\(([^()\r\n]*(?:\([^()\r\n]*\)[^()\r\n]*)*)\)/g

export function importNote(manager: VaultManager, source: ImportSource, assets: ImportedAssets,
  page: SourcePage, titleCounts: Map<string, number>) {
  const tags = noteTags(page)
  const images = new Map<string, Image>()
  let fence = ''
  const markdown: string[] = []
  const editorLines: string[] = []
  for (const line of page.body.split('\n')) {
    const inside = !!fence
    fence = nextMarkdownFence(line, fence)
    if (inside || fence) {
      markdown.push(line)
      editorLines.push(line)
      continue
    }
    let offset = 0
    let plain = ''
    let editor = ''
    for (const match of line.matchAll(token)) {
      const [raw, embed, target, image, alt, destination] = match
      const prefix = line.slice(offset, match.index)
      collectTags(prefix, tags)
      plain += prefix
      editor += prefix
      offset = match.index + raw.length
      let rewritten = raw
      let marker: string | undefined
      if (!raw.startsWith('`') && !/(?:^|[^\\])(?:\\\\)*\\$/.test(prefix)) {
        const [wikiName, alias] = target?.split('|', 2) ?? []
        const parts = /^(.*?)(?:\s+"((?:[^"\\]|\\.)*)")?$/.exec(destination ?? '')
        const name = (wikiName ?? parts?.[1] ?? '').trim().replace(/^<|>$/g, '')
        const local = !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(name)
        const isImage = image || (embed && imageType(name.split(/[?#]/, 1)[0]!))
        if (isImage && local) {
          const path = source.resolve(page.path, name, true)
          if (!path) source.warn(page.path, '图片不存在、路径越界或重名：' + name)
          else {
            // An unreadable source is recoverable. A failed vault write is not.
            const src = assets.save(path)
            if (src) {
              const label = alt?.replace(/\\([\\\[\]])/g, '$1') ??
                (alias && !/^\d+(?:x\d+)?$/.test(alias) ? alias : basename(path))
              const caption = parts?.[2]?.replace(/\\(["\\])/g, '$1') ?? ''
              marker = 'hjm-image-' + uuidv7()
              images.set(marker, { src, alt: label, caption, width: 100 })
              rewritten = '![' + escapeMarkdownLabel(label) + '](' + src + (parts?.[2] ? ' "' + parts[2] + '"' : '') + ')'
            } else source.warn(page.path, '图片无法读取、为空或超过 25 MB：' + name)
          }
        } else if (local && (wikiName || /\.(?:md|markdown)(?:#.*)?$/i.test(name))) {
          const linked = source.resolve(page.path, name, false)
          if (linked) rewritten = wiki(linked, alias ?? alt ?? '', !!embed, titleCounts.get(titleKey(linked.title)) === 1)
        }
      }
      plain += rewritten
      if (!marker) editor += rewritten
      else {
        // Images are block atoms in the editor. Retain text on either side of
        // an inline image and keep the complete Markdown in the search mirror.
        if (editor.trim()) editorLines.push(editor)
        editorLines.push(marker)
        editor = ''
      }
    }
    const tail = line.slice(offset)
    collectTags(tail, tags)
    markdown.push(plain + tail)
    if (editor || tail || !line) editorLines.push(editor + tail)
  }
  const plainText = markdown.join('\n')
  const tagNames = Array.from(tags).filter(tag => !tag.includes('\0') && tag.length <= 100).slice(0, 100)
  if (tagNames.length !== tags.size) source.warn(page.path, '部分标签超出长度或数量限制')
  const doc = manager.documents.create({
    id: page.id, parentId: source.parent(page.path), title: page.title, tagNames,
    plainText: images.size ? '' : plainText
  })
  if (images.size) {
    const content = markdownToRichDoc(editorLines.join('\n'))
    content.content = content.content?.map((node): ProseMirrorNode => {
      const image = images.get(node.content?.[0]?.text ?? '')
      if (!image) return node
      return { type: 'imageBlock', attrs: { ...image, blockId: node.attrs?.blockId } }
    })
    saveRichContent(manager, { docId: doc.id, content, plainText })
  }
  // A portable export carries UTC dates. Keep its chronology on a fresh
  // import, while assigning new IDs to avoid clobbering existing pages.
  const { created, updated } = page.attributes
  if (typeof created === 'string' && typeof updated === 'string' &&
    /^\d{4}-\d{2}-\d{2}/.test(created) && /^\d{4}-\d{2}-\d{2}/.test(updated)) {
    const start = Date.parse(created)
    const end = Date.parse(updated)
    if (Number.isFinite(start) && Number.isFinite(end) && start <= end) {
      manager.db.run('UPDATE documents SET created_at=?,updated_at=? WHERE id=?', start, end, doc.id)
    }
  }
  source.report.importedDocs++
}
