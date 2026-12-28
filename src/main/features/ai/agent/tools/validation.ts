import { z } from 'zod'
import type { AgentProposalAction } from '../../../../../shared/contracts/agent'
import { cellValueSchema, type CellValue, type DatabaseProperty, type SelectOption } from '../../../../../shared/contracts/database'
import type { TaskItemRecord } from '../../../../../shared/contracts/tasks'
import { uuidv7 } from '../../../../../shared/ids'
import type { VaultManager } from '../../../../vault/vaultManager'
import { normalizeValues } from '../../../database/validation'
import { TasksService } from '../../../tasks/tasksService'
import { name, parentTitle, requireCanvas, requireDatabase, requireDocument, title } from './vaultAccess'

export type Action<K extends AgentProposalAction['kind']> = Extract<AgentProposalAction, { kind: K }>
type TaskOperation = Action<'manage_tasks'>['operations'][number]
type DatabaseAction = Action<'database_action'>
type Row = NonNullable<DatabaseAction['rows']>[number]

export function taskTargets(vault: VaultManager, operations: TaskOperation[]) {
  const items = operations.some(op => op.op !== 'add') ? new TasksService(vault).list().items : []
  const seen = new Set<string>()
  return operations.map(op => {
    const doc = op.docId != null ? requireDocument(vault, op.docId) : undefined
    if (op.op === 'add') {
      if (!op.text.trim() || op.blockId != null) throw new Error('新增待办请提供正文，无需 blockId')
      return { ...op, docTitle: doc?.title ?? '今日日记', task: undefined }
    }
    if (!op.blockId && (!doc || !op.text)) throw new Error('请先用 list_tasks 获取待办块 ID 与正文')
    const matches = items.filter(item => (!doc || item.docId === doc.id) && (!op.blockId || item.blockId === op.blockId) &&
      (!op.text || item.text === op.text.trim()))
    if (matches.length !== 1) throw new Error('待办不存在或匹配不唯一，请用 list_tasks 核实来源、块 ID 与原文')
    const task: TaskItemRecord = matches[0]!
    if (seen.has(task.key)) throw new Error('同一提案不能重复操作同一待办')
    seen.add(task.key)
    if (op.op === 'defer_to_today' && task.checked) throw new Error('已完成待办不能顺延')
    return { ...op, text: task.text, docId: task.docId, docTitle: task.docTitle, blockId: task.blockId,
      checked: op.op === 'toggle' ? op.checked ?? !task.checked : undefined, task }
  })
}

export function rowValues(columns: DatabaseProperty[], row: Row) {
  const values: Record<string, CellValue> = {}
  for (const [key, value] of Object.entries(row.values)) {
    const field = columns.find(f => f.id === key) ?? columns.find(f => f.name === key)
    if (!field || field.type === 'title') throw new Error('未知或重复指定的属性 “' + key + '”，标题请放在 title 中')
    if (Object.hasOwn(values, field.id)) throw new Error('同一行重复指定了属性 ' + field.name)
    const parsed = cellValueSchema.parse(value)
    if (field.type === 'select' && typeof parsed === 'string') values[field.id] = parsed.trim()
    else if (field.type === 'multi_select' && Array.isArray(parsed)) {
      values[field.id] = parsed.map(v => typeof v === 'string' ? v.trim() : v)
    } else values[field.id] = parsed
  }
  return values
}

// New select columns have no option IDs yet. Derive the options from the reviewed
// labels. Existing tables must use their own option IDs/labels, without schema edits.
function newColumns(action: Pick<DatabaseAction, 'properties' | 'rows'>) {
  const columns = action.properties ?? []
  const names = new Set(['标题'])
  for (const column of columns) {
    if (names.has(column.name)) throw new Error('属性名不能重复或使用保留名 “标题”')
    names.add(column.name)
  }
  for (const row of action.rows ?? []) {
    if (row.rowId != null) throw new Error('新数据库不能指定已有 rowId')
    for (const key of Object.keys(row.values)) {
      if (!names.has(key) || key === '标题') throw new Error('请先定义属性 ' + key)
    }
  }
  return columns.map(column => {
    const labels = new Set<string>()
    for (const row of action.rows ?? []) {
      if (!Object.hasOwn(row.values, column.name)) continue
      const value = row.values[column.name]
      if (value == null) continue
      if (column.type === 'multi_select' && Array.isArray(value)) {
        for (const item of value) labels.add(name.parse(item))
      } else if (column.type === 'select') labels.add(name.parse(value))
      else if (column.type === 'number' && typeof value === 'number') continue
      else if (column.type === 'checkbox' && typeof value === 'boolean') continue
      else if (column.type === 'date' && z.iso.date().safeParse(value).success) continue
      else if (['url', 'text'].includes(column.type) && typeof value === 'string') continue
      else throw new Error('“' + column.name + '”的值与属性类型不符')
    }
    if (labels.size > 500) throw new Error('单列选项过多')
    const options = Array.from(labels, (label): SelectOption => ({ id: uuidv7(), label, color: 'gray' }))
    return { ...column, config: options.length ? { options } : {} }
  })
}

export function databaseTarget(vault: VaultManager, action: Pick<DatabaseAction,
  'operation' | 'databaseId' | 'databaseTitle' | 'parentId' | 'embedDocId' | 'properties' | 'rows'>) {
  const { operation, databaseId, parentId, embedDocId, rows = [] } = action
  const embed = embedDocId != null ? requireDocument(vault, embedDocId) : undefined
  if (operation === 'create_database') {
    if (databaseId != null) throw new Error('新数据库不能指定已有 databaseId')
    parentTitle(vault, parentId)
    return { databaseTitle: title.parse(action.databaseTitle), embedDocTitle: embed?.title,
      columns: newColumns(action), existing: null }
  }
  const existing = requireDatabase(vault, databaseId)
  if (parentId != null || action.properties?.length) throw new Error('已有数据库不能变更目录或列定义')
  if (operation === 'embed_in_doc' && (!embed || rows.length)) throw new Error('嵌入数据库仅需 databaseId 和 embedDocId')
  if (operation === 'upsert_rows' && !rows.length) throw new Error('请提供待写入的记录')
  const seen = new Set<string>()
  for (const row of rows) {
    if (row.rowId != null) {
      if (!existing.rows.some(r => r.id === row.rowId) || seen.has(row.rowId)) {
        throw new Error('记录不存在、重复或不属于该数据库，请用 query_database 核实 rowId')
      }
      seen.add(row.rowId)
    }
    normalizeValues(vault.db, existing.properties, rowValues(existing.properties, row))
  }
  return { databaseTitle: existing.database.title, embedDocTitle: embed?.title, columns: [], existing }
}

export function canvasTarget(vault: VaultManager, action: Pick<Action<'canvas_nodes'>,
  'canvasId' | 'canvasTitle' | 'parentId' | 'nodes' | 'frames' | 'edges'>) {
  const { canvasId, parentId, nodes, frames = [], edges = [] } = action
  const existing = canvasId != null ? requireCanvas(vault, canvasId) : undefined
  if (existing && parentId != null) throw new Error('已有白板不能变更目录')
  parentTitle(vault, parentId)
  const frameKeys = new Set(frames.map(frame => frame.key))
  const keys = new Set([...frames, ...nodes].map(item => item.key))
  if (keys.size !== frames.length + nodes.length) throw new Error('白板分组和卡片的 key 必须唯一')
  for (const node of nodes) {
    if (node.frameKey != null && !frameKeys.has(node.frameKey)) throw new Error('分组 frameKey 不存在')
    if (node.type === 'doc_card') {
      if (!node.docId) throw new Error('文档卡片需要真实 docId')
      requireDocument(vault, node.docId)
    } else if (node.docId != null) throw new Error('仅文档卡片可关联 docId')
  }
  for (const edge of edges) {
    if (edge.fromKey === edge.toKey || !keys.has(edge.fromKey) || !keys.has(edge.toKey)) {
      throw new Error('白板连线的两个端点必须存在且不同')
    }
  }
  return { canvasTitle: existing?.canvas.title ?? title.parse(action.canvasTitle), existing }
}
