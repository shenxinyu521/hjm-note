import { createHash } from 'node:crypto'
import { lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { quickCaptureInputSchema, type QuickCaptureInput, type QuickCaptureResult } from '../../../shared/contracts/desktop'
import {
  assetExtension, extractPlainTextFromDoc, markdownToRichDoc, type ProseMirrorNode, type SaveAssetInput
} from '../../../shared/contracts/editor'
import { escapeMarkdownLabel, richDocToMarkdown } from '../../../shared/contracts/portability'
import { uuidv7 } from '../../../shared/ids'
import { localDateKey } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import type { VaultManager } from '../../vault/vaultManager'
import { AssetService } from '../editor/assetService'
import { saveRichContent } from '../editor/richDocumentService'
import { syncDocumentLinks } from '../knowledge/linkRepo'
import { dailySectionEnd, dailySectionStart, isEmptyParagraph, openOrCreateDaily } from '../workbench/dailyTemplateService'

export { createQuickCaptureWindow, registerQuickCaptureShortcut } from './quickCaptureWindow'

const inboxTitle = '灵感收集箱'

function inbox(manager: VaultManager) {
  const existing = manager.db.get<{ id: string }>(`SELECT id FROM documents
    WHERE kind='page' AND title=? AND deleted_at IS NULL
    ORDER BY parent_id IS NOT NULL, created_at, id LIMIT 1`, inboxTitle)
  return existing ? manager.documents.get(existing.id)! :
    manager.documents.create({ title: inboxTitle, icon: 'bulb', tagNames: ['灵感'] })
}

interface CaptureImage { src: string; alt: string }

function saveImages(manager: VaultManager, files: SaveAssetInput[], published: string[]): CaptureImage[] {
  const service = new AssetService(manager)
  return files.map(file => {
    // AssetService owns the content-addressed files. Only compensate new publications
    // on outer rollback, never a dedup hit, repaired asset or pre-existing loose file.
    const hash = createHash('sha256').update(file.base64Data, 'base64').digest('hex')
    const ext = assetExtension(file.filename, file.mimeType)
    const relative = 'assets/' + hash.slice(0, 2) + '/' + hash + '.' + ext
    const path = join(manager.vaultRoot, relative)
    const existing = manager.db.get('SELECT 1 FROM assets WHERE sha256=?', hash) ||
      lstatSync(path, { throwIfNoEntry: false })
    const record = service.save(file)
    if (!existing && record.relPath === relative) published.push(path)
    if (!record.mimeType.startsWith('image/')) throw new Error('速记仅支持图片')
    return { src: record.url, alt: file.filename }
  })
}

function append(manager: VaultManager, doc: DocumentDetail, entry: string, tags: string[], images: CaptureImage[]) {
  const tagNames = tags.length ? [...new Set([...doc.tags.map(tag => tag.name), ...tags])] : undefined
  const nodes = doc.content.content ?? []
  const legacy = nodes.length > 0 && nodes.every(node => typeof node.text === 'string' &&
    (node.type === 'paragraph' || node.type === 'heading'))
  // Legacy documents mirror each Markdown line. Rewriting a ProseMirror tree
  // this way would destroy its marks, nested blocks and transclusion targets.
  if (legacy && !images.length && doc.kind !== 'daily') {
    manager.documents.update(doc.id, { plainText: joinEntry(doc.plainText, entry), tagNames })
    return
  }

  if (!nodes.length && (doc.plainText || doc.blocks.length)) {
    throw new Error('目标文档内容不完整，请改为新建文档')
  }
  const previous = legacy ? (doc.plainText
    ? markdownToRichDoc(doc.plainText, doc.blocks.map(block => block.id)).content! : []) : nodes
  const addition = entry ? markdownToRichDoc(entry).content! : []
  const pictures = images.map((image): ProseMirrorNode => ({
    type: 'imageBlock', attrs: { ...image, blockId: uuidv7(), caption: '', width: 100 }
  }))
  if (doc.kind === 'daily') {
    const start = dailySectionStart(previous)
    const at = dailySectionEnd(previous)
    const before = previous.slice(0, at)
    const floor = start >= 0 ? start + 1 : 0
    while (before.length > floor && isEmptyParagraph(before.at(-1))) before.pop()
    if (start >= 0 && before.length > floor && before.at(-1)?.type === 'bulletList') {
      let firstNonEmpty = floor
      while (firstNonEmpty < before.length - 1 && isEmptyParagraph(before[firstNonEmpty])) firstNonEmpty++
      if (firstNonEmpty === before.length - 1 && firstNonEmpty > floor) {
        before.splice(floor, firstNonEmpty - floor)
      }
    }
    const last = before.at(-1)
    const first = addition[0]
    if (last?.type === 'bulletList' && first?.type === 'bulletList') {
      // Retain the referenced block's identity, marks and existing list items.
      before[before.length - 1] = { ...last, content: [...(last.content ?? []), ...(first.content ?? [])] }
      addition.shift()
    }
    const content = { type: 'doc' as const, content: [...before, ...addition, ...pictures, ...previous.slice(at)] }
    // Rebuild the mirror in block order, including photos. The previous Markdown
    // has the old section boundaries and cannot simply be suffixed with entry.
    const plainText = content.content.map(node => richDocToMarkdown({ type: 'doc', content: [node] }, '')).join('\n')
    if (plainText.length > 10_000_000) throw new Error('目标文档过长，请改为新建文档')
    saveRichContent(manager, { docId: doc.id, content, plainText })
    if (tagNames) manager.documents.update(doc.id, { tagNames })
    return
  }
  const content = { type: 'doc' as const, content: [...previous, ...addition, ...pictures] }
  // Preserve the Markdown mirror used by photo imports/exports, including on a
  // subsequent text-only capture. Plain rich notes keep their normal text projection.
  const keepMarkdown = images.length > 0 || (doc.plainText.includes('](hjm-asset://') &&
    nodes.some(node => node.type === 'imageBlock'))
  const refs = images.map(image => '![' + escapeMarkdownLabel(image.alt) + '](' + image.src + ')')
  const plainText = keepMarkdown ? joinEntry(richDocToMarkdown(doc.content, doc.plainText),
    [entry, ...refs].filter(Boolean).join('\n')) : extractPlainTextFromDoc(content)
  saveRichContent(manager, { docId: doc.id, content, plainText })
  if (tagNames) manager.documents.update(doc.id, { tagNames })
}

function joinEntry(previous: string, entry: string) {
  const plainText = previous + (!previous || previous.endsWith('\n') ? '' : '\n') + entry
  if (plainText.length > 10_000_000) throw new Error('目标文档过长，请改为新建文档')
  return plainText
}

export function submitQuickCapture(manager: VaultManager, input: QuickCaptureInput): QuickCaptureResult {
  const { content, title, target, tagNames = [], attachments = [] } = quickCaptureInputSchema.parse(input)
  const published: string[] = []
  try {
    return manager.db.transaction(() => {
      const now = new Date()
      const images = saveImages(manager, attachments, published)
      let doc: DocumentDetail
      if (target === 'new_page') {
        const firstLine = content.split('\n', 1)[0] || images[0]?.alt || '图片速记'
        doc = manager.documents.create({
          title: title || Array.from(firstLine).slice(0, 48).join(''), plainText: content, tagNames
        })
        if (images.length) append(manager, doc, '', [], images)
      } else {
        doc = target === 'daily' ? openOrCreateDaily(manager, localDateKey(now)) : inbox(manager)
        const time = [now.getHours(), now.getMinutes()].map(value => String(value).padStart(2, '0')).join(':')
        const entry = [`- **${time}**`, content, ...tagNames.map(name => '#' + name)].filter(Boolean).join(' ')
        append(manager, doc, entry, tagNames, images)
      }
      syncDocumentLinks(manager.db, doc.id)
      return { docId: doc.id, title: doc.title, target, appendedAt: now.getTime() }
    })
  } catch (error) {
    for (const path of published) {
      try { unlinkSync(path) } catch { /* Retain the original write error. */ }
    }
    throw error
  }
}

export class QuickCaptureService {
  constructor(private readonly manager: VaultManager) {}
  submitQuickCapture(input: QuickCaptureInput) { return submitQuickCapture(this.manager, input) }
}
