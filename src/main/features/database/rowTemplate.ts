import { richBlockDocSchema } from '../../../shared/contracts/editor'
import { uuidv7 } from '../../../shared/ids'
import type { CreateDocumentInput } from '../../../shared/types'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { syncDocumentLinks } from '../knowledge/linkRepo'

export function validateTemplate(db: Connection, id?: string | null) {
  if (id && !db.get("SELECT 1 FROM documents WHERE id=? AND kind='template' AND deleted_at IS NULL", id)) {
    throw new Error('默认行模板不可用，请重新选择模板或改用空白页面')
  }
}

/** createRow is database-scoped. All tabs use the first bound view in rank order. */
export function createRowDocument({ db, documents }: Pick<VaultManager, 'db' | 'documents'>,
  databaseId: string, input: CreateDocumentInput): string {
  // Imports and explicit bodies, including an intentional blank, take precedence.
  if (input.plainText !== undefined) return documents.create(input).id
  const template = db.get<{ id: string }>(`SELECT json_extract(config_json, '$.rowTemplateDocId') AS id
    FROM database_views WHERE database_id=? AND deleted_at IS NULL
      AND json_extract(config_json, '$.rowTemplateDocId') IS NOT NULL ORDER BY rank LIMIT 1`, databaseId)
  if (!template) return documents.create(input).id
  validateTemplate(db, template.id)
  const source = documents.get(template.id)!
  const copy = documents.create({ ...input, plainText: source.plainText })
  const nodes = source.content.content ?? []
  // Legacy line documents are already fully copied and indexed by DocumentRepo.
  if (nodes.some(node => typeof node.text !== 'string' || !['paragraph', 'heading'].includes(node.type))) {
    const content = richBlockDocSchema.parse(source.content)
    const originals = new Map(source.blocks.map(block => [block.id, block]))
    // Discard only the uncommitted line placeholders, as in daily template creation.
    db.run('DELETE FROM blocks WHERE doc_id=?', copy.id)
    const insert = db.prepare(`INSERT INTO blocks(id, doc_id, type, rank, content_json, plain_text, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const node of content.content ?? []) {
      const original = originals.get(String(node.attrs?.blockId))
      if (!original) throw new Error('行模板内容块不完整，请先保存模板')
      const blockId = uuidv7()
      node.attrs = { ...node.attrs, blockId }
      insert.run(blockId, copy.id, node.type, original.rank, JSON.stringify(node), original.plainText,
        copy.createdAt, copy.updatedAt)
    }
    db.run('UPDATE documents SET content_json=? WHERE id=?', JSON.stringify(content), copy.id)
  }
  syncDocumentLinks(db, copy.id)
  return copy.id
}
