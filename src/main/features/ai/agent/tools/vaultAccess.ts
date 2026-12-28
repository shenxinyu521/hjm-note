import { z } from 'zod'
import type { VaultManager } from '../../../../vault/vaultManager'
import { CanvasRepo } from '../../../canvas/canvasRepo'
import { DatabaseRepo } from '../../../database/databaseRepo'

export const text = z.string().refine(value => !value.includes('\0'), '内容不能包含空字符')
export const name = text.trim().min(1).max(100)
export const title = text.trim().min(1).max(1024)
export const maxChars = z.int().min(1).max(24_000).optional()

// Keep semantic ID failures visible to the model, including a title supplied in place of an ID.
export const identifier = text.min(1).max(128).describe('从工具结果中复制的真实 UUIDv7')

export function requireDocument(vault: VaultManager, id: string) {
  const doc = vault.documents.get(id)
  if (!doc || doc.deletedAt !== null || !['page', 'daily', 'database_row'].includes(doc.kind)) {
    throw new Error('文档不存在、已删除或不是可编辑文档，请用 search_vault 核实 docId')
  }
  return doc
}

export function parentTitle(vault: VaultManager, id?: string | null, movingId?: string) {
  if (id == null) return null
  const parent = vault.db.get<{ title: string }>(`SELECT title FROM documents WHERE id=? AND deleted_at IS NULL
    AND kind IN ('page','daily','folder')`, id)
  if (!parent) throw new Error('上级目录不存在或已删除，请用 get_vault_overview 核实 parentId')
  if (movingId && vault.db.get(`WITH RECURSIVE path(id,parent_id) AS (
    SELECT id,parent_id FROM documents WHERE id=? UNION
    SELECT d.id,d.parent_id FROM documents d JOIN path p ON d.id=p.parent_id
  ) SELECT 1 FROM path WHERE id=?`, id, movingId)) throw new Error('不能移动到自身或子页面下')
  return parent.title
}

export function requireDatabase(vault: VaultManager, id?: string | null) {
  const detail = id && new DatabaseRepo(vault).get(id)
  if (!detail) throw new Error('数据库不存在或已删除，请核实 databaseId')
  return detail
}

export function requireCanvas(vault: VaultManager, id: string) {
  const detail = new CanvasRepo(vault).get(id)
  if (!detail) throw new Error('白板不存在或已删除，请核实 canvasId')
  return detail
}

export function message(error: unknown) {
  if (error instanceof z.ZodError) return error.issues[0]?.message ?? '参数无效'
  return error instanceof Error ? error.message.slice(0, 500) : '操作失败'
}
