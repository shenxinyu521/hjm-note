import { z } from 'zod'
import {
  extractNodeText, extractPlainTextFromDoc, initialRichDoc, richBlockDocSchema,
  type ProseMirrorNode, type RichBlockDoc
} from '../../../shared/contracts/editor'
import {
  quickAddTaskSchema, taskSourceKindSchema, toggleTaskSchema, type QuickAddTaskInput, type RolloverResult,
  type TaskItemRecord, type TasksOverview, type ToggleTaskInput
} from '../../../shared/contracts/tasks'
import { uuidv7 } from '../../../shared/ids'
import { localDateKey } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import type { VaultManager } from '../../vault/vaultManager'
import { saveRichContent } from '../editor/richDocumentService'
import { syncDocumentLinks } from '../knowledge/linkRepo'
import { decode } from '../knowledge/source'
import { dailySectionEnd, dailySectionStart, isEmptyParagraph, openOrCreateDaily } from '../workbench/dailyTemplateService'
import { getPreferences } from '../workbench/preferences'

type Source = Pick<DocumentDetail, 'id' | 'title' | 'kind' | 'dailyKey' | 'updatedAt'>
type Located = { record: TaskItemRecord; node: ProseMirrorNode }
const legacySchema = z.object({
  type: z.literal('doc'), content: z.array(z.object({ type: z.enum(['paragraph', 'heading']), text: z.string() })).min(1)
})

function body(doc: DocumentDetail) {
  if (legacySchema.safeParse(doc.content).success) {
    return initialRichDoc(doc.content, doc.plainText, doc.blocks.map(block => block.id))
  }
  return richBlockDocSchema.parse(doc.content)
}

function tagsIn(text: string) {
  return [...new Set(Array.from(text.matchAll(/(?:^|[\s，。；、（(])#([\p{L}\p{N}_][\p{L}\p{M}\p{N}_/-]*)/gu),
    match => match[1]!))]
}

// Nested tasks are independent records. Their labels must not leak into the
// parent, and rolling the parent forward must not duplicate its descendants.
function ownContent(node: ProseMirrorNode): ProseMirrorNode {
  if (!node.content) return node
  return { ...node, content: node.content
    .filter(child => child.type !== 'taskList' && child.type !== 'taskItem').map(ownContent) }
}

function locate(doc: Source, content: RichBlockDoc): Located[] {
  const { id: docId, title: docTitle, dailyKey, updatedAt } = doc
  const kind = taskSourceKindSchema.safeParse(doc.kind)
  if (!kind.success) return []
  const docKind = kind.data
  const items: Located[] = []
  for (const block of content.content ?? []) {
    const blockId = block.attrs?.blockId
    if (typeof blockId !== 'string') continue
    let taskIndex = 0
    const visit = (node: ProseMirrorNode) => {
      if (node.type === 'taskItem') {
        const text = extractNodeText(ownContent(node)).trim()
        const record = { key: [docId, blockId, taskIndex].join(':'), docId, docKind, docTitle, dailyKey,
          blockId, taskIndex, text, checked: node.attrs?.checked === true, tags: tagsIn(text), updatedAt }
        items.push({ node, record })
        taskIndex++
      }
      node.content?.forEach(visit)
    }
    visit(block)
  }
  return items
}

function pending<T extends { text: string; checked: boolean }>(previous: T[], today: { text: string }[]) {
  const key = ({ text }: { text: string }) => text.normalize('NFC').trim().replace(/\s+/gu, ' ')
  const seen = new Set(today.map(key))
  return previous.filter(item => {
    const value = key(item)
    if (item.checked || !value || seen.has(value)) return false
    seen.add(value)
    return true
  })
}

export class TasksService {
  constructor(private readonly manager: VaultManager) {}

  private requireDocument(id: string) {
    const doc = this.manager.documents.get(id)
    if (!doc || doc.deletedAt !== null || !taskSourceKindSchema.safeParse(doc.kind).success) {
      throw new Error('待办来源不存在或不可编辑')
    }
    return doc
  }

  private previousDaily(today: string) {
    // Resolve the date independently of the task scan. A more recent empty
    // journal must not revive an older backlog.
    return this.manager.db.get<{ id: string }>(`SELECT id FROM documents
      WHERE kind='daily' AND deleted_at IS NULL AND daily_key < ? ORDER BY daily_key DESC LIMIT 1`, today)?.id
  }

  list(): TasksOverview {
    const { db } = this.manager
    return db.transaction(() => {
      const today = localDateKey()
      const previousId = this.previousDaily(today)
      const items: TaskItemRecord[] = []
      const legacy: Source[] = []
      // Only materialize candidate bodies. The editor parser distinguishes
      // legacy Markdown checklists from examples inside fenced code.
      const rows = db.all<Source & { json: string }>(`SELECT id, title, kind, daily_key AS dailyKey,
        updated_at AS updatedAt, content_json AS json FROM documents
        WHERE deleted_at IS NULL AND kind IN ('page', 'daily', 'database_row')
          AND (instr(content_json, '"taskItem"')
            OR instr(plain_text, '[ ]') OR instr(plain_text, '[x]') OR instr(plain_text, '[X]'))
        ORDER BY updated_at DESC, id DESC`)
      for (const row of rows) {
        const raw = decode(row.json)
        const rich = richBlockDocSchema.safeParse(raw)
        if (rich.success) {
          for (const { record } of locate(row, rich.data)) items.push(record)
        } else if (legacySchema.safeParse(raw).success) legacy.push(row)
      }
      if (legacy.length) {
        // M0 JSON lacks block IDs. Load all original lines in one query, without
        // fetching every document's backlinks, tags and full block payloads.
        const lines = db.all<{ docId: string; id: string; text: string }>(`SELECT doc_id AS docId, id, plain_text AS text
          FROM blocks WHERE deleted_at IS NULL AND doc_id IN (SELECT value FROM json_each(?))
          ORDER BY doc_id, rank`, JSON.stringify(legacy.map(doc => doc.id)))
        const byDoc = Map.groupBy(lines, line => line.docId)
        for (const row of legacy) {
          const blocks = byDoc.get(row.id)
          if (!blocks) continue
          const content = initialRichDoc(null, blocks.map(line => line.text).join('\n'), blocks.map(line => line.id))
          for (const { record } of locate(row, content)) items.push(record)
        }
      }
      items.sort((a, b) => Number(a.checked) - Number(b.checked) ||
        Number(b.dailyKey === today) - Number(a.dailyKey === today) || b.updatedAt - a.updatedAt)
      const todayItems = items.filter(item => item.dailyKey === today)
      const totalCompleted = items.filter(item => item.checked).length
      const previous = items.filter(item => item.docId === previousId)
      let existing: { text: string }[] = todayItems
      if (previous.length && !todayItems.length && !db.get(
        'SELECT 1 FROM documents WHERE daily_key=? AND deleted_at IS NULL', today)) {
        const { dailyTemplateId } = getPreferences(this.manager, this.manager.vaultId)
        const template = dailyTemplateId && this.manager.documents.get(dailyTemplateId)
        if (template) existing = locate({ ...template, kind: 'daily' }, body(template)).map(item => item.record)
      }
      return { items, todayCount: todayItems.length, todayCompleted: todayItems.filter(item => item.checked).length,
        totalOpen: items.length - totalCompleted, totalCompleted, yesterdayRolloverCount: pending(previous, existing).length }
    })
  }

  private save(docId: string, content: RichBlockDoc) {
    // saveRichContent reconciles stable block IDs and both FTS5 tables in a
    // savepoint. Link changes and daily creation share the outer transaction.
    const saved = saveRichContent(this.manager, { docId, content, plainText: extractPlainTextFromDoc(content) })
    syncDocumentLinks(this.manager.db, docId)
    return saved
  }

  toggle(input: ToggleTaskInput): TaskItemRecord {
    const { docId, blockId, taskIndex, checked } = toggleTaskSchema.parse(input)
    return this.manager.db.transaction(() => {
      const doc = this.requireDocument(docId)
      const content = body(doc)
      const target = locate(doc, content).find(({ record }) => record.blockId === blockId && record.taskIndex === taskIndex)
      if (!target) throw new Error('待办已移动或删除，请刷新后重试')
      if (target.record.checked === checked) return target.record
      target.node.attrs = { ...target.node.attrs, checked }
      const saved = this.save(docId, content)
      return { ...target.record, checked, updatedAt: saved.updatedAt }
    })
  }

  private append(doc: DocumentDetail, content: RichBlockDoc, tasks: ProseMirrorNode[]) {
    const list = { type: 'taskList', attrs: { blockId: uuidv7() }, content: tasks }
    const nodes = [...(content.content ?? [])]
    if (doc.kind === 'daily') {
      const start = dailySectionStart(nodes)
      const at = dailySectionEnd(nodes)
      const floor = start >= 0 ? start + 1 : 0
      let insertAt = at
      while (insertAt > floor && isEmptyParagraph(nodes[insertAt - 1])) insertAt--
      nodes.splice(insertAt, at - insertAt, list)
    } else {
      nodes.push(list)
    }
    const saved = this.save(doc.id, { type: 'doc', content: nodes })
    return locate(saved, { type: 'doc', content: [list] })[0]!.record
  }

  quickAdd(input: QuickAddTaskInput): TaskItemRecord {
    const { text, docId } = quickAddTaskSchema.parse(input)
    return this.manager.db.transaction(() => {
      const doc = docId ? this.requireDocument(docId) : openOrCreateDaily(this.manager, localDateKey())
      return this.append(doc, body(doc), [{
        type: 'taskItem', attrs: { checked: false },
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
      }])
    })
  }

  rolloverYesterday(): RolloverResult {
    return this.manager.db.transaction(() => {
      const today = localDateKey()
      const previousId = this.previousDaily(today)
      const daily = openOrCreateDaily(this.manager, today)
      const result = { dailyDocId: daily.id, rolledOverCount: 0 }
      if (!previousId) return result
      const previous = this.requireDocument(previousId)
      const content = body(daily)
      const source = locate(previous, body(previous)).map(({ record, node }) => ({ ...record, node }))
      const tasks = pending(source, locate(daily, content).map(item => item.record))
      if (tasks.length) this.append(daily, content, tasks.map(({ node }) => ownContent(node)))
      return { ...result, rolledOverCount: tasks.length }
    })
  }
}
