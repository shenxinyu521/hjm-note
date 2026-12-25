import { generateNKeysBetween } from 'fractional-indexing'
import type { MoveDocumentInput } from '../../../shared/contracts/workbench'
import { rankBetween } from '../../../shared/ids'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'

interface Neighbor { id: string; rank: string }

export function createFolder(manager: VaultManager, title: string, parentId: string | null = null) {
  return manager.documents.create({ kind: 'folder', title, parentId })
}

function validateMove(db: Connection, { id, parentId }: MoveDocumentInput) {
  const available = db.prepare(`SELECT 1 FROM documents
    WHERE id=? AND deleted_at IS NULL AND kind IN ('page','daily','folder')`)
  if (!available.get(id)) {
    throw new Error('文档不存在或已移入回收站')
  }
  if (parentId === null) return
  if (!available.get(parentId)) {
    throw new Error('上级文档不存在或已移入回收站')
  }
  // Walk upward, so moving a large subtree costs only the depth of its new parent.
  if (db.get(`WITH RECURSIVE ancestors(id, parent_id) AS (
    SELECT id, parent_id FROM documents WHERE id=?
    UNION SELECT d.id, d.parent_id FROM documents d JOIN ancestors a ON d.id=a.parent_id
  ) SELECT 1 FROM ancestors WHERE id=?`, parentId, id)) {
    throw new Error('上级文档不能是文档自身或其子页面')
  }
}

function neighbors(db: Connection, { id, parentId, beforeId, afterId }: MoveDocumentInput) {
  const siblings = `SELECT id, rank FROM documents
    WHERE parent_id IS ? AND deleted_at IS NULL AND id<>?`
  function anchor(key: string) {
    const row = db.get<Neighbor>(siblings + ' AND id=?', parentId, id, key)
    if (!row) throw new Error('目标位置已改变，请重新拖动')
    return row
  }
  const before = beforeId ? anchor(beforeId) : undefined
  const after = afterId ? anchor(afterId) : undefined
  if (before && after && (before.rank > after.rank || (before.rank === after.rank && before.id >= after.id))) {
    throw new Error('文档顺序无效，请重新拖动')
  }

  // With a single anchor, find its other neighbor, not an arbitrary rank in the open interval.
  // Hidden siblings (e.g. templates) can also occur between two visible rows.
  if (before) {
    const next = db.get<Neighbor>(siblings + ' AND (rank,id) > (?,?) ORDER BY rank,id LIMIT 1',
      parentId, id, before.rank, before.id)
    return [before.rank, next?.rank ?? null] as const
  }
  if (after) {
    const previous = db.get<Neighbor>(siblings + ' AND (rank,id) < (?,?) ORDER BY rank DESC,id DESC LIMIT 1',
      parentId, id, after.rank, after.id)
    return [previous?.rank ?? null, after.rank] as const
  }
  const last = db.get<Neighbor>(siblings + ' ORDER BY rank DESC,id DESC LIMIT 1', parentId, id)
  return [last?.rank ?? null, null] as const
}

function rankForMove(db: Connection, input: MoveDocumentInput, now: number) {
  const bounds = neighbors(db, input)
  try {
    return rankBetween(...bounds)
  } catch {
    // Only a malformed or exhausted interval needs a rewrite. Preserve SQLite BINARY order.
    const rows = db.all<Neighbor>(`SELECT id, rank FROM documents WHERE parent_id IS ?
      AND deleted_at IS NULL AND id<>? ORDER BY rank,id`, input.parentId, input.id)
    const ranks = generateNKeysBetween(null, null, rows.length)
    const write = db.prepare('UPDATE documents SET rank=?, revision=revision+1, updated_at=? WHERE id=?')
    rows.forEach((row, index) => {
      if (ranks[index] !== row.rank) write.run(ranks[index]!, now, row.id)
    })
    return rankBetween(...neighbors(db, input))
  }
}

export function moveDocument(manager: VaultManager, input: MoveDocumentInput) {
  const { db } = manager
  return db.transaction(() => {
    validateMove(db, input)
    const now = Date.now()
    const rank = rankForMove(db, input, now)
    db.run('UPDATE documents SET parent_id=?, rank=?, revision=revision+1, updated_at=? WHERE id=?',
      input.parentId, rank, now, input.id)
    return manager.documents.listTree(true)
  })
}
