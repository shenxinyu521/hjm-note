import { quickCaptureInputSchema, type QuickCaptureInput, type QuickCaptureResult } from '../../../shared/contracts/desktop'
import { extractPlainTextFromDoc, markdownToRichDoc } from '../../../shared/contracts/editor'
import { localDateKey } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import type { VaultManager } from '../../vault/vaultManager'
import { saveRichContent } from '../editor/richDocumentService'
import { syncDocumentLinks } from '../knowledge/linkRepo'
import { openOrCreateDaily } from '../workbench/dailyTemplateService'

export { createQuickCaptureWindow, registerQuickCaptureShortcut } from './quickCaptureWindow'

const inboxTitle = '灵感收集箱'

function inbox(manager: VaultManager) {
  const existing = manager.db.get<{ id: string }>(`SELECT id FROM documents
    WHERE kind='page' AND title=? AND deleted_at IS NULL
    ORDER BY parent_id IS NOT NULL, created_at, id LIMIT 1`, inboxTitle)
  return existing ? manager.documents.get(existing.id)! :
    manager.documents.create({ title: inboxTitle, icon: 'bulb', tagNames: ['灵感'] })
}

function append(manager: VaultManager, doc: DocumentDetail, entry: string, tags: string[]) {
  const tagNames = tags.length ? [...new Set([...doc.tags.map(tag => tag.name), ...tags])] : undefined
  const nodes = doc.content.content ?? []
  // Legacy documents mirror each Markdown line. Rewriting a ProseMirror tree
  // this way would destroy its marks, nested blocks and transclusion targets.
  if (nodes.length && nodes.every(node => typeof node.text === 'string' &&
    (node.type === 'paragraph' || node.type === 'heading'))) {
    const separator = !doc.plainText || doc.plainText.endsWith('\n') ? '' : '\n'
    const plainText = doc.plainText + separator + entry
    if (plainText.length > 10_000_000) throw new Error('目标文档过长，请改为新建文档')
    manager.documents.update(doc.id, { plainText, tagNames })
    return
  }

  if (!nodes.length && (doc.plainText || doc.blocks.length)) {
    throw new Error('目标文档内容不完整，请改为新建文档')
  }
  const addition = markdownToRichDoc(entry)
  const content = { type: 'doc' as const, content: [...nodes, ...addition.content!] }
  saveRichContent(manager, { docId: doc.id, content, plainText: extractPlainTextFromDoc(content) })
  if (tagNames) manager.documents.update(doc.id, { tagNames })
}

export function submitQuickCapture(manager: VaultManager, input: QuickCaptureInput): QuickCaptureResult {
  const { content, title, target, tagNames = [] } = quickCaptureInputSchema.parse(input)
  return manager.db.transaction(() => {
    const now = new Date()
    let doc: DocumentDetail
    if (target === 'new_page') {
      const firstLine = content.split('\n', 1)[0]!
      doc = manager.documents.create({
        title: title || Array.from(firstLine).slice(0, 48).join(''), plainText: content, tagNames
      })
    } else {
      doc = target === 'daily' ? openOrCreateDaily(manager, localDateKey(now)) : inbox(manager)
      const time = [now.getHours(), now.getMinutes()].map(value => String(value).padStart(2, '0')).join(':')
      const hashtags = tagNames.map(name => ' #' + name).join('')
      append(manager, doc, `- **${time}** ${content}${hashtags}`, tagNames)
    }
    // DocumentRepo and saveRichContent update both FTS tables inside this
    // transaction. A failed link write also rolls back a newly created target.
    syncDocumentLinks(manager.db, doc.id)
    return { docId: doc.id, title: doc.title, target, appendedAt: now.getTime() }
  })
}

export class QuickCaptureService {
  constructor(private readonly manager: VaultManager) {}
  submitQuickCapture(input: QuickCaptureInput) { return submitQuickCapture(this.manager, input) }
}
