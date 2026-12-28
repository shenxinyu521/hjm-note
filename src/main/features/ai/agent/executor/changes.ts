import { z } from 'zod'
import { cellValuesSchema } from '../../../../../shared/contracts/database'
import { extractPlainTextFromDoc, type RichBlockDoc } from '../../../../../shared/contracts/editor'
import type { VaultManager } from '../../../../vault/vaultManager'
import { saveRichContent } from '../../../editor/richDocumentService'
import { pageLookup, syncDocumentLinks } from '../../../knowledge/linkRepo'
import { captureSnapshot } from '../../../portability/snapshotService'
import { requireDocument } from '../tools/vaultAccess'

const id = z.uuidv7()
const ids = z.array(id)
export const changesSchema = z.strictObject({
  snapshots: z.array(z.strictObject({
    docId: id, docTitle: z.string(), snapshotId: id, parentId: id.nullable(), rank: z.string(), tagIds: ids
  })),
  createdDocIds: ids, createdDatabaseIds: ids, createdCanvasIds: ids,
  touchedDatabaseIds: ids, touchedCanvasIds: ids,
  updatedRows: z.array(z.strictObject({ id, databaseId: id, docId: id, values: cellValuesSchema })),
  canvasAdditions: z.array(z.strictObject({ canvasId: id, nodeIds: ids, edgeIds: ids })),
  addedTags: ids
})
export type Changes = z.infer<typeof changesSchema>

export function emptyChanges(): Changes {
  return {
    snapshots: [], createdDocIds: [], createdDatabaseIds: [], createdCanvasIds: [],
    touchedDatabaseIds: [], touchedCanvasIds: [], updatedRows: [], canvasAdditions: [], addedTags: []
  }
}

// An action only appends undo records. Pair their lengths with the SQLite
// savepoint instead of repeatedly cloning the values of every previously updated row.
export function checkpoint(changes: Changes) {
  const lists = Object.values(changes)
  const lengths = lists.map(list => list.length)
  return () => lists.forEach((list, i) => { list.length = lengths[i]! })
}

export function protect(vault: VaultManager, changes: Changes, docId: string) {
  const doc = requireDocument(vault, docId)
  if (changes.createdDocIds.includes(docId) || changes.snapshots.some(item => item.docId === docId)) return doc
  // Manual snapshots keep their label and are neither deduplicated nor expired by auto-save.
  const snapshot = captureSnapshot(vault, { docId, reason: 'manual', label: 'Agent 变更前自动快照' })
  if (!snapshot) throw new Error('无法为目标文档创建快照')
  changes.snapshots.push({ docId, docTitle: doc.title, snapshotId: snapshot.id, parentId: doc.parentId,
    rank: doc.rank, tagIds: doc.tags.map(t => t.id) })
  return doc
}

export function save(vault: VaultManager, docId: string, content: RichBlockDoc) {
  saveRichContent(vault, { docId, content, plainText: extractPlainTextFromDoc(content) })
  syncDocumentLinks(vault.db, docId)
}

// The destination of a link can be created or renamed by a later approved action.
// Resolve those references against the final set of titles while still under the write lock.
export function reconcileBatchLinks(vault: VaultManager, changes: Changes) {
  const targets = [...changes.createdDocIds, ...changes.updatedRows.map(row => row.docId)]
  if (!targets.length) return
  const { db } = vault
  const pages = db.all<{ id: string; title: string }>('SELECT id,title FROM documents WHERE deleted_at IS NULL ORDER BY id')
  const lookup = pageLookup(pages)
  const sources = db.all<{ id: string }>(`WITH targets AS (
    SELECT id,title FROM documents WHERE id IN (SELECT value FROM json_each(?))
  ) SELECT id FROM documents d WHERE d.deleted_at IS NULL AND (
    id IN (SELECT source_doc_id FROM links WHERE target_doc_id IN (SELECT id FROM targets) AND deleted_at IS NULL)
    OR ((instr(d.plain_text,'[[') OR instr(d.content_json,'"targetTitle"')) AND EXISTS (
      SELECT 1 FROM targets t WHERE (t.title<>'' AND instr(lower(d.content_json),lower(t.title))) OR instr(d.content_json,t.id)
    ))
  )`, JSON.stringify(targets))
  for (const source of sources) syncDocumentLinks(db, source.id, lookup)
}
