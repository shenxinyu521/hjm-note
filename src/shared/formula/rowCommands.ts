import type {
  DatabaseApi, DatabaseDetail, DatabaseRowRecord, MoveRowInput, UpdateRowInput
} from '../contracts/database'
import { rankForMove } from './mutations'

export type RowOperation =
  | { kind: 'create' | 'restore'; row: DatabaseRowRecord }
  | { kind: 'update'; id: string; patch: UpdateRowInput }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; id: string; move: MoveRowInput }

type Step = { key: symbol; operations: RowOperation[] }
export type RowRequest = ({ kind: 'edit' } & Step) | { kind: 'undo' | 'redo'; key: symbol }
export type RowHistory = { undoStack: Step[]; redoStack: Step[] }
export type RestoreDocument = (docId: string) => Promise<unknown>
const LIMIT = 50

function inversePatch(row: DatabaseRowRecord, patch: UpdateRowInput): UpdateRowInput {
  const previous: UpdateRowInput = {}
  if (patch.title !== undefined) previous.title = row.title
  if (patch.icon !== undefined) previous.icon = row.icon
  if (patch.values) {
    previous.values = Object.fromEntries(Object.keys(patch.values).map(id => [id, row.values[id] ?? null]))
  }
  return previous
}

function withRows(detail: DatabaseDetail, rows: DatabaseRowRecord[]): DatabaseDetail {
  return { ...detail, rows, database: { ...detail.database, rowCount: rows.length } }
}

function ordered(rows: DatabaseRowRecord[]) {
  return rows.sort((a, b) => a.rank === b.rank ? 0 : a.rank < b.rank ? -1 : 1)
}

// Keep only affected fields (or deleted rows) in history. Build one index and
// publish one optimistic snapshot for a batch, even for a large CSV import.
function stage(detail: DatabaseDetail, operations: RowOperation[]) {
  const rows = new Map(detail.rows.map(row => [row.id, row]))
  const inverse: RowOperation[] = []
  let sort = false
  for (const op of operations) {
    if ('row' in op) {
      if (rows.has(op.row.id)) throw new Error('记录已经存在')
      rows.set(op.row.id, op.row)
      inverse.push({ kind: 'delete', id: op.row.id })
      sort ||= op.kind === 'restore'
      continue
    }
    const row = rows.get(op.id)
    if (!row) throw new Error('记录已不存在')
    if (op.kind === 'delete') {
      inverse.push({ kind: 'restore', row })
      rows.delete(op.id)
    } else if (op.kind === 'update') {
      inverse.push({ kind: 'update', id: op.id, patch: inversePatch(row, op.patch) })
      rows.set(op.id, { ...row, ...op.patch, values: { ...row.values, ...op.patch.values } })
    } else {
      const rank = rankForMove(detail.rows, op.id, op.move)
      const next = detail.rows[detail.rows.indexOf(row) + 1]
      const move: MoveRowInput = { beforeRowId: next?.id ?? null }
      const { groupPropertyId: field, groupValue } = op.move
      if (field) {
        move.groupPropertyId = field
        move.groupValue = row.values[field] ?? null
      }
      inverse.push({ kind: 'move', id: op.id, move })
      rows.set(op.id, { ...row, rank, values: field ? { ...row.values, [field]: groupValue ?? null } : row.values })
      sort = true
    }
  }
  const result = [...rows.values()]
  return { detail: withRows(detail, sort ? ordered(result) : result), inverse }
}

async function write(api: DatabaseApi, databaseId: string, op: RowOperation, restore?: RestoreDocument) {
  switch (op.kind) {
    case 'delete': await api.deleteRow(op.id); return null
    case 'move': return api.moveRow(op.id, op.move)
    case 'update': return api.updateRow(op.id, op.patch)
    default: {
      const { id, docId, values, title, icon } = op.row
      // The desktop store soft-deletes both records. Restoring the original
      // document also recovers its rich body, rank, links and row identity.
      if (op.kind === 'restore' && restore) {
        await restore(docId)
        return op.row
      }
      return api.createRow(databaseId, { id, docId, values, ...(title && { title }), ...(icon && { icon }) })
    }
  }
}

export class BatchWriteError extends Error {
  constructor(cause: unknown, readonly rollbackFailed: boolean) {
    super(rollbackFailed ? '部分记录未能还原，已尝试重新加载数据库，请核对修改。' :
      cause instanceof Error ? cause.message : '批量写入失败，已还原记录。', { cause })
  }
}

async function saveRows(api: DatabaseApi, base: DatabaseDetail, operations: RowOperation[], inverse: RowOperation[],
  restore?: RestoreDocument) {
  const rows = new Map(base.rows.map(row => [row.id, row]))
  let completed = 0
  try {
    for (const op of operations) {
      const saved = await write(api, base.database.id, op, restore)
      completed++
      if (saved) rows.set(saved.id, saved)
      else if (op.kind === 'delete') rows.delete(op.id)
    }
    if (restore && operations[0]?.kind === 'restore') {
      const refreshed = await api.get(base.database.id)
      if (!refreshed) throw new Error('数据库已不存在')
      return refreshed
    }
  } catch (error) {
    // IPC offers a transaction per row. Compensate every completed call before
    // rebasing pending edits or notifying other sessions about the batch.
    if (!completed) throw error
    let partial = false
    while (completed) {
      try { await write(api, base.database.id, inverse[--completed]!, restore) }
      catch { partial = true }
    }
    throw new BatchWriteError(error, partial)
  }
  return withRows(base, ordered([...rows.values()]))
}

export function planRows(request: RowRequest, detail: DatabaseDetail, history: RowHistory, api: DatabaseApi,
  restore?: RestoreDocument) {
  const { undoStack, redoStack } = history
  const step = request.kind === 'edit' ? request : (request.kind === 'undo' ? undoStack : redoStack).at(-1)
  // An undo queued behind a rejected operation must never undo an unrelated change.
  if (!step || step.key !== request.key) return null
  const { operations } = step
  const { detail: optimistic, inverse } = stage(detail, operations)
  const opposite = { key: step.key, operations: inverse }
  const next: RowHistory = {
    undoStack: request.kind === 'undo' ? undoStack.slice(0, -1) : [...undoStack, opposite].slice(-LIMIT),
    redoStack: request.kind === 'undo' ? [...redoStack, opposite] : request.kind === 'redo' ? redoStack.slice(0, -1) : []
  }
  return {
    detail: optimistic, history: next,
    save: (base: DatabaseDetail) => saveRows(api, base, operations, inverse, restore)
  }
}
