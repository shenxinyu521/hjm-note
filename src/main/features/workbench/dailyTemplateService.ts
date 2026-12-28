import { z } from 'zod'
import {
  dailyKeySchema, yearMonthSchema, type CreateFromTemplateInput, type DailyDate, type SaveAsTemplateInput
} from '../../../shared/contracts/workbench'
import { extractNodeText, type ProseMirrorNode } from '../../../shared/contracts/editor'
import { dailyNote, displayTitle } from '../../../shared/text'
import { uuidv7 } from '../../../shared/ids'
import type { CreateDocumentInput, DocumentDetail } from '../../../shared/types'
import type { Connection } from '../../db/connection'
import { DocumentRepo } from '../../db/repositories/documentRepo'
import type { VaultManager } from '../../vault/vaultManager'
import { getPreferences } from './preferences'

const templates = [
  {
    title: '会议纪要', icon: 'pen',
    plainText: `## 参会人
主持人 · 记录人 · 参与决策的同事

## 议程
1. 今天需要做出什么决定？
2. 还有哪些分歧需要讨论？

## 核心结论
我们决定……
依据与取舍……

## 行动项
- [ ] 下一步 · 负责人 · 截止日期
- [ ] 向未参会的同事同步结论`
  },
  {
    title: '每周复盘', icon: 'calendar',
    plainText: `## 本周成就
哪件事最值得庆祝？是谁让它成为可能？

## 关键指标
- 目标值 / 实际值
- 哪个变化超出预期？为什么？

## 阻碍与反思
最耗精力的一件事是什么？如果重来，我会……

## 下周 Top 3
1. 必须完成的交付
2. 值得尝试的小实验
3. 留给自己的时间`
  },
  {
    title: '项目方案 Brief', icon: 'layers',
    plainText: `## 背景目标
谁在什么情境下遇到了什么问题？
我们将如何判断问题已解决？

## 核心范围
- 本期交付
- 暂不包含

## 里程碑
1. 验证假设 · 负责人 / 日期
2. 首次交付 · 验收标准 / 日期
3. 回访与复盘 · 衡量指标 / 日期

## 风险预案
最可能失效的假设是什么？出现哪些信号时启动备选方案？`
  },
  {
    title: '读书笔记', icon: 'book',
    plainText: `## 书籍信息
书名 · 作者 · 阅读日期

## 一句话核心
用自己的话向朋友介绍这本书……

## 摘录与思考
> 摘录原文，记下页码。

这段话让我想起……我不同意的地方是……

## 行动启发
- [ ] 这周可以试着改变的一件小事
- [ ] 回头检验它带来的影响`
  }
]

export function ensureBuiltInTemplates(db: Connection) {
  db.transaction(() => {
    // A trashed template still belongs to this vault and can be restored.
    if (db.get("SELECT 1 FROM documents WHERE kind='template' LIMIT 1")) return
    const docs = new DocumentRepo(db)
    for (const template of templates) docs.create({ ...template, kind: 'template' })
  })
}

export function listTemplates(manager: VaultManager) {
  return manager.documents.listTree().filter(document => document.kind === 'template')
}

export function listDailyDates(db: Connection, yearMonth: string): DailyDate[] {
  if (!yearMonthSchema.safeParse(yearMonth).success) throw new Error('月份无效')
  return db.all<DailyDate>(`SELECT daily_key AS dailyKey, id AS docId, word_count AS wordCount
    FROM documents WHERE kind='daily' AND deleted_at IS NULL AND daily_key LIKE ?
    ORDER BY daily_key`, yearMonth + '-%')
}

// M0 stores Markdown lines. Wave 2 also stores structured blocks with independent identities.
// Preserve attributes, marks and nested content without depending on the editor's implementation.
const structuredContent = z.looseObject({
  type: z.literal('doc'),
  content: z.array(z.looseObject({
    type: z.string(), attrs: z.looseObject({ blockId: z.uuidv7() })
  })).min(1)
})

function createCopy(manager: VaultManager, source: DocumentDetail, input: CreateDocumentInput) {
  const { documents, db } = manager
  const id = uuidv7()
  const copy = documents.create({
    plainText: source.plainText, icon: source.icon, cover: source.cover,
    fontFamily: source.fontFamily, fullWidth: source.fullWidth, tagNames: source.tags.map(tag => tag.name),
    ...input, id
  })
  const rich = structuredContent.safeParse(source.content)
  if (copy.id !== id || !rich.success) return copy

  // Replace only the newly created line placeholders, inside the caller's transaction.
  // The document repository has already indexed the same plain text in both FTS tables.
  const originals = new Map(source.blocks.map(block => [block.id, block]))
  db.run('DELETE FROM blocks WHERE doc_id=?', id)
  const insert = db.prepare(`INSERT INTO blocks(id, doc_id, type, rank, content_json, plain_text, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  for (const node of rich.data.content) {
    const block = originals.get(node.attrs.blockId)
    if (!block) throw new Error('文档内容块不完整，请先保存原文档')
    node.attrs.blockId = uuidv7()
    insert.run(node.attrs.blockId, id, node.type, block.rank, JSON.stringify(node), block.plainText,
      copy.createdAt, copy.updatedAt)
  }
  db.run('UPDATE documents SET content_json=? WHERE id=?', JSON.stringify(rich.data), id)
  return documents.get(id)!
}

export function openOrCreateDaily(manager: VaultManager, dailyKey: string): DocumentDetail {
  if (!dailyKeySchema.safeParse(dailyKey).success) throw new Error('日记日期无效')
  const { db, documents } = manager
  return db.transaction(() => {
    const row = db.get<{ id: string }>(
      "SELECT id FROM documents WHERE kind='daily' AND daily_key=? AND deleted_at IS NULL", dailyKey)
    if (row) return documents.get(row.id)!
    const { dailyTemplateId } = getPreferences(manager, manager.vaultId)
    const template = dailyTemplateId ? documents.get(dailyTemplateId) : null
    const daily = { kind: 'daily', dailyKey, title: dailyKey } as const
    if (template) return createCopy(manager, template, {
      ...daily, tagNames: [...template.tags.map(tag => tag.name), '日记']
    })
    return documents.create(dailyNote(dailyKey))
  })
}

// Only top-level headings delimit a section. A nested heading or a heading in
// a quote must not divert an entry. Custom journals can omit this section.
export function dailySectionStart(nodes: readonly ProseMirrorNode[]) {
  return nodes.findIndex(node => node.type === 'heading' && extractNodeText(node).trim() === '今日记录')
}

export function dailySectionEnd(nodes: readonly ProseMirrorNode[]) {
  const start = dailySectionStart(nodes)
  if (start < 0) return nodes.length
  const level = Number(nodes[start]!.attrs?.level ?? 1)
  const next = nodes.findIndex((node, index) => index > start && node.type === 'heading' &&
    Number(node.attrs?.level ?? 1) <= level)
  return next < 0 ? nodes.length : next
}

export function isEmptyParagraph(node: ProseMirrorNode | undefined): boolean {
  if (node?.type !== 'paragraph') return false
  if (!node.content?.length) return true
  return node.content.every(child => child.type === 'text' && !(child.text ?? '').trim())
}

export function createFromTemplate(manager: VaultManager, input: CreateFromTemplateInput): DocumentDetail {
  return manager.db.transaction(() => {
    const template = manager.documents.get(input.templateId)
    if (!template || template.kind !== 'template' || template.deletedAt !== null) {
      throw new Error('模板不存在或已移入回收站')
    }
    return createCopy(manager, template, {
      kind: 'page', parentId: input.parentId ?? null,
      title: input.title?.trim() || template.title
    })
  })
}

export function saveAsTemplate(manager: VaultManager, input: SaveAsTemplateInput): DocumentDetail {
  return manager.db.transaction(() => {
    const source = manager.documents.get(input.docId)
    if (!source || source.deletedAt !== null) throw new Error('文档不存在或已移入回收站')
    return createCopy(manager, source, {
      kind: 'template', title: input.title?.trim() || displayTitle(source.title)
    })
  })
}

export function emptyTrash(manager: VaultManager) {
  return manager.db.transaction(() => {
    // softDelete has already de-indexed these pages. FK cascades remove blocks, tags and links.
    const result = manager.db.run('DELETE FROM documents WHERE deleted_at IS NOT NULL')
    return { deletedCount: Number(result.changes) }
  })
}
