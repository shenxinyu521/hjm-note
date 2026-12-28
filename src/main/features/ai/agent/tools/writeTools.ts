import { tool, type StructuredToolInterface } from '@langchain/core/tools'
import { z } from 'zod'
import type { AgentProposalAction } from '../../../../../shared/contracts/agent'
import { cellValueSchema } from '../../../../../shared/contracts/database'
import { uuidv7 } from '../../../../../shared/ids'
import type { VaultManager } from '../../../../vault/vaultManager'
import { previewEdit } from '../executor/markdownToRich'
import { canvasTarget, databaseTarget, taskTargets } from './validation'
import { identifier, message, name, parentTitle, requireDocument, text, title } from './vaultAccess'

const optionalId = identifier.nullish()
const tags = z.array(name).max(100).optional()
const markdown = text.max(64_000)
const taskText = text.trim().min(1).max(10_000)
const createSchema = z.strictObject({ title, parentId: optionalId, markdown, tags, icon: text.max(64).nullish() })
const editSchema = z.strictObject({
  docId: identifier, editMode: z.enum(['replace_block', 'append_section', 'replace_full']),
  targetBlockId: optionalId, sectionHeading: title.nullish(),
  markdown: markdown.describe('替换块的新内容、要追加的片段或全文。不含 [block:ID] 标记。'),
  summary: text.trim().max(1000).optional()
})
const organizeSchema = z.strictObject({
  docId: identifier, moveToParentId: optionalId.describe('省略表示不移动，null 表示移至根目录'),
  addTags: tags, removeTags: tags,
  addLinks: z.array(z.strictObject({
    targetDocId: identifier, targetTitle: text.max(1024).optional(), reason: text.max(1000).optional()
  })).max(100).optional()
})
const cleanupSchema = z.strictObject({
  sourceDocId: identifier, markSourceProcessed: z.boolean().optional(),
  groups: z.array(z.strictObject({
    targetDocId: optionalId, targetTitle: title.optional(), parentId: optionalId,
    items: z.array(taskText).max(100), extractedTasks: z.array(taskText).max(100).optional()
  })).min(1).max(50)
})
const tasksSchema = z.strictObject({
  operations: z.array(z.strictObject({
    op: z.enum(['add', 'toggle', 'defer_to_today']), docId: optionalId, blockId: optionalId,
    text: taskText.optional(), checked: z.boolean().optional()
  })).min(1).max(100)
})
const databaseSchema = z.strictObject({
  operation: z.enum(['create_database', 'upsert_rows', 'embed_in_doc']),
  databaseId: optionalId, databaseTitle: title.optional(), parentId: optionalId, embedDocId: optionalId,
  properties: z.array(z.strictObject({
    name, type: z.enum(['text', 'number', 'select', 'multi_select', 'date', 'checkbox', 'url'])
  })).max(100).optional(),
  rows: z.array(z.strictObject({
    rowId: optionalId, title, values: z.record(name, cellValueSchema).optional()
  })).max(200).optional()
})
const color = text.max(50).optional().describe('paper、terracotta、amber、sage、sky 或 lavender')
const canvasSchema = z.strictObject({
  canvasId: optionalId, canvasTitle: title.optional(), parentId: optionalId,
  frames: z.array(z.strictObject({ key: name, title, color })).max(50).optional(),
  nodes: z.array(z.strictObject({
    key: name, type: z.enum(['note', 'text', 'doc_card']), frameKey: name.nullish(),
    title: title.optional(), text: text.max(10_000).optional(), docId: optionalId, color
  })).min(1).max(200),
  edges: z.array(z.strictObject({ fromKey: name, toKey: name, label: text.max(1024).optional() })).max(500).optional()
})

export function createWriteTools(vault: VaultManager, enqueue: (action: AgentProposalAction) => void): StructuredToolInterface[] {
  function propose(build: () => AgentProposalAction) {
    try {
      const action = build()
      enqueue(action)
      return '已生成变更提案（等待用户审批） ' + action.id
    } catch (error) {
      return '未生成提案。' + message(error)
    }
  }

  return [
    tool(input => propose(() => ({
      id: uuidv7(), kind: 'create_document', ...input, parentId: input.parentId ?? null,
      parentTitle: parentTitle(vault, input.parentId), autoApplyEligible: true
    })), {
      name: 'propose_create_document', description: '提议在根目录或已有目录下新建 Markdown 文档。', schema: createSchema
    }),
    tool(({ markdown, summary, ...location }) => propose(() => {
      const doc = requireDocument(vault, location.docId)
      if (location.editMode !== 'replace_block' && location.targetBlockId != null) {
        throw new Error('仅替换指定块时填写 targetBlockId')
      }
      const diff = previewEdit(doc, location, markdown)
      return { id: uuidv7(), kind: 'edit_document', ...location, docTitle: doc.title, ...diff,
        summary: summary || '编辑《' + doc.title + '》', autoApplyEligible: false }
    }), {
      name: 'propose_edit_document', description: '提议替换指定块、在指定小节末尾追加（未匹配则追加到文末）或替换全文。',
      schema: editSchema
    }),
    tool(input => propose(() => {
      const doc = requireDocument(vault, input.docId)
      if (input.moveToParentId === undefined && !input.addTags?.length && !input.removeTags?.length && !input.addLinks?.length) {
        throw new Error('请指定目标目录、标签或双链')
      }
      const addLinks = input.addLinks?.map(link => {
        const target = requireDocument(vault, link.targetDocId)
        if (doc.id === target.id) throw new Error('不能链接到文档自身')
        return { ...link, targetTitle: target.title }
      })
      return { id: uuidv7(), kind: 'organize_doc', ...input, docTitle: doc.title, addLinks,
        moveToParentTitle: parentTitle(vault, input.moveToParentId, doc.id), autoApplyEligible: true }
    }), {
      name: 'propose_organize_doc', description: '提议移动文档、增删标签、添加到已知文档的双链。', schema: organizeSchema
    }),
    tool(input => propose(() => {
      const source = requireDocument(vault, input.sourceDocId)
      if (source.kind === 'database_row') throw new Error('请指定收集箱页面或日记')
      const groups = input.groups.map(group => {
        const target = group.targetDocId != null ? requireDocument(vault, group.targetDocId) : undefined
        if (target?.id === source.id) throw new Error('不能归档回来源文档')
        if (target && group.parentId != null) throw new Error('仅新建归档文档时指定 parentId')
        parentTitle(vault, group.parentId)
        if (!group.items.length && !group.extractedTasks?.length) throw new Error('分组需包含内容或待办')
        if (!target && !group.targetTitle) throw new Error('新建归档文档需要 targetTitle')
        return { ...group, targetDocId: target?.id ?? null, targetTitle: target?.title ?? group.targetTitle! }
      })
      return { id: uuidv7(), kind: 'cleanup_inbox', ...input, sourceDocTitle: source.title, groups, autoApplyEligible: false }
    }), {
      name: 'propose_cleanup_inbox', description: '提议按主题归档收集箱或日记，提取待办，可标记来源为已整理。', schema: cleanupSchema
    }),
    tool(input => propose(() => {
      const targets = taskTargets(vault, input.operations.map(op => ({ ...op, text: op.text ?? '' })))
      const operations = targets.map(({ task: _task, ...op }) => op)
      return { id: uuidv7(), kind: 'manage_tasks', operations, autoApplyEligible: false }
    }), {
      name: 'propose_manage_tasks', description: '提议新增待办（省略 docId 则写入今日）、勾选或顺延至今日。定位时提供块 ID 与原文。',
      schema: tasksSchema
    }),
    tool(input => propose(() => {
      const data = { ...input, databaseTitle: input.databaseTitle ?? '',
        rows: input.rows?.map(row => ({ ...row, values: row.values ?? {} })) }
      const { databaseTitle, embedDocTitle } = databaseTarget(vault, data)
      return { id: uuidv7(), kind: 'database_action', ...data, databaseTitle, embedDocTitle, autoApplyEligible: false }
    }), {
      name: 'propose_database_action', description: '提议建表、写行或嵌入文档。values 用列名，更新行提供 rowId，建表可同时指定 embedDocId。',
      schema: databaseSchema
    }),
    tool(input => propose(() => {
      const data = { ...input, canvasTitle: input.canvasTitle ?? '',
        nodes: input.nodes.map(node => ({ ...node, text: node.text ?? '' })) }
      return { id: uuidv7(), kind: 'canvas_nodes', ...data, canvasTitle: canvasTarget(vault, data).canvasTitle, autoApplyEligible: false }
    }), {
      name: 'propose_canvas_nodes', description: '提议在已有或新建白板上排列分组、便签、文本、文档卡片和连线。key 在本批次内唯一。',
      schema: canvasSchema
    })
  ]
}
