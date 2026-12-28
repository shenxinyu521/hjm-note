import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import type { VaultManager } from '../../../../vault/vaultManager'
import { CanvasRepo } from '../../../canvas/canvasRepo'
import { DatabaseRepo } from '../../../database/databaseRepo'
import { syncDocumentLinks } from '../../../knowledge/linkRepo'
import { getSnapshot, restoreSnapshot } from '../../../portability/snapshotService'
import { parentTitle, requireCanvas } from '../tools/vaultAccess'
import { changesSchema, type Changes } from './changes'

type Table = 'agent_history.agent_rollbacks' | 'temp.agent_rollbacks'

// Attach only while the synchronous transaction is active. The undo record and the
// local writes commit together, and neither the path nor a connection survives a vault switch.
export function withHistory<T>(vault: VaultManager, path: string | undefined, operation: (table: Table) => T) {
  const { db } = vault
  const memory = path === ':memory:'
  const table = memory ? 'temp.agent_rollbacks' : 'agent_history.agent_rollbacks'
  if (!memory) db.run('ATTACH DATABASE ? AS agent_history', path ?? join(vault.vaultRoot, '.hjmnote', 'agent-rollbacks.db'))
  try {
    return db.transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
        id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, payload TEXT NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
        revision INTEGER NOT NULL DEFAULT 1, rolled_back INTEGER NOT NULL DEFAULT 0
      ) STRICT`)
      return operation(table)
    })
  } finally {
    if (!memory) db.exec('DETACH DATABASE agent_history')
  }
}

export function affectedDocs(changes: Changes) {
  return [...changes.snapshots.map(s => s.docId), ...changes.createdDocIds]
}

// Never undo over a later edit, or cascade a trash operation into someone else's
// new content. Compare the actual data so undoing two successive edits in reverse
// order still works despite the monotonically increasing entity revisions.
function fingerprint(vault: VaultManager, changes: Changes) {
  const { db } = vault
  const hash = createHash('sha256')
  const include = (sql: string, ids: string[]) => {
    if (ids.length) hash.update(JSON.stringify(db.all(sql + ' ORDER BY id', JSON.stringify(ids))))
  }
  const docs = affectedDocs(changes)
  const created = changes.createdDocIds
  include(`SELECT id, title, kind, parent_id, rank, icon, cover, is_favorite, is_pinned, daily_key, deleted_at,
    content_json, plain_text, font_family, full_width,
    (SELECT json_group_array(tag_id ORDER BY tag_id) FROM document_tags WHERE doc_id=documents.id) AS tags
    FROM documents WHERE id IN (SELECT value FROM json_each(?))`, docs)
  include(`SELECT id,database_id,doc_id,rank,values_json,deleted_at FROM database_rows
    WHERE doc_id IN (SELECT value FROM json_each(?))`, docs)
  include(`SELECT id FROM documents WHERE parent_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`, created)
  include(`SELECT id FROM databases WHERE doc_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`, created)
  include(`SELECT id FROM canvases WHERE parent_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`, created)
  include(`SELECT id,revision,deleted_at FROM databases WHERE id IN (SELECT value FROM json_each(?))`,
    changes.createdDatabaseIds)
  for (const table of ['database_rows', 'database_views', 'database_properties']) {
    include(`SELECT id,revision FROM ${table} WHERE database_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`,
      changes.createdDatabaseIds)
  }
  const boards = changes.touchedCanvasIds
  include(`SELECT id,title,icon,parent_id,deleted_at FROM canvases WHERE id IN (SELECT value FROM json_each(?))`, boards)
  include(`SELECT id,kind,x,y,width,height,z_index,data_json,ref_doc_id,ref_block_id FROM canvas_nodes
    WHERE canvas_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`, boards)
  include(`SELECT id,source_node_id,target_node_id,label,style_json FROM canvas_edges
    WHERE canvas_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`, boards)
  return hash.digest('hex')
}

const recordSchema = z.strictObject({ changes: changesSchema, fingerprint: z.string() })

export function recordHistory(vault: VaultManager, table: Table, executionId: string, now: number, changes: Changes) {
  const payload = recordSchema.parse({ changes, fingerprint: fingerprint(vault, changes) })
  vault.db.run(`INSERT INTO ${table}(id,vault_id,payload,created_at,updated_at) VALUES (?,?,?,?,?)`,
    executionId, vault.vaultId, JSON.stringify(payload), now, now)
}

function removeCreated(vault: VaultManager, changes: Changes) {
  const { db, documents } = vault
  const boards = new CanvasRepo(vault)
  for (const { canvasId, nodeIds, edgeIds } of changes.canvasAdditions) {
    const detail = requireCanvas(vault, canvasId)
    const nodes = detail.nodes.filter(node => !nodeIds.includes(node.id))
    const edges = detail.edges.filter(edge => !edgeIds.includes(edge.id))
    boards.saveGraph({ canvasId, expectedRevision: detail.canvas.revision, nodes, edges })
  }
  for (const id of changes.createdCanvasIds) boards.delete(id)
  const databases = new DatabaseRepo(vault)
  for (const id of changes.createdDatabaseIds) databases.delete(id)
  for (const id of changes.createdDocIds) {
    // DatabaseRepo.delete already trashes row documents and their FTS entries.
    if (documents.get(id)?.deletedAt === null) documents.softDelete(id)
    syncDocumentLinks(db, id)
  }
  const inbound = db.all<{ id: string }>(`SELECT DISTINCT source_doc_id AS id FROM links
    WHERE target_doc_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL`, JSON.stringify(changes.createdDocIds))
  for (const source of inbound) syncDocumentLinks(db, source.id)
}

function restoreDocuments(vault: VaultManager, changes: Changes) {
  const { db } = vault
  // A child may now be the parent of its old parent. Detach changed edges before
  // rebuilding the original tree, so restoration order cannot create a transient cycle.
  for (const { docId, parentId } of changes.snapshots) {
    db.run('UPDATE documents SET parent_id=NULL WHERE id=? AND parent_id IS NOT ?', docId, parentId)
  }
  for (const { docId, snapshotId, parentId, rank, tagIds } of changes.snapshots) {
    if (getSnapshot(vault, snapshotId)?.docId !== docId) throw new Error('回滚快照已失效')
    restoreSnapshot(vault, snapshotId)
    parentTitle(vault, parentId, docId)
    db.run('UPDATE documents SET parent_id=?,rank=? WHERE id=?', parentId, rank, docId)
    db.run('DELETE FROM document_tags WHERE doc_id=?', docId)
    const result = db.run(`INSERT INTO document_tags(doc_id,tag_id) SELECT ?,id FROM tags
      WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))`, docId, JSON.stringify(tagIds))
    if (Number(result.changes) !== tagIds.length) throw new Error('原标签已变更，无法安全回滚')
  }
  const now = Date.now()
  for (const row of changes.updatedRows) {
    const result = db.run(`UPDATE database_rows SET values_json=?,updated_at=?,revision=revision+1
      WHERE id=? AND database_id=? AND doc_id=? AND deleted_at IS NULL`,
    JSON.stringify(row.values), now, row.id, row.databaseId, row.docId)
    if (!result.changes) throw new Error('原记录已失效，无法安全回滚')
  }
  for (const id of changes.addedTags) {
    // tags.name is unique even for tombstones. Release the name for subsequent edits.
    db.run(`UPDATE tags SET deleted_at=?,updated_at=?,revision=revision+1,name='已撤回-'||id
      WHERE id=? AND deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM document_tags dt
      JOIN documents d ON d.id=dt.doc_id WHERE dt.tag_id=tags.id AND d.deleted_at IS NULL)`, now, now, id)
  }
}

export function rollbackHistory(vault: VaultManager, table: Table, executionId: string) {
  const { db } = vault
  const row = db.get<{ payload: string; rolledBack: number }>(
    `SELECT payload,rolled_back AS rolledBack FROM ${table} WHERE id=? AND vault_id=? AND deleted_at IS NULL`,
    executionId, vault.vaultId)
  if (!row) throw new Error('找不到当前知识库的回滚记录')
  if (row.rolledBack) throw new Error('本次变更已回滚，不能重复回滚')
  const record = recordSchema.parse(JSON.parse(row.payload))
  const { changes } = record
  if (record.fingerprint !== fingerprint(vault, changes)) throw new Error('执行后内容已变化，无法安全回滚')
  removeCreated(vault, changes)
  restoreDocuments(vault, changes)
  db.run(`UPDATE ${table} SET rolled_back=1,updated_at=?,revision=revision+1 WHERE id=?`, Date.now(), executionId)
  const removedIds = [...changes.createdDocIds, ...changes.createdDatabaseIds, ...changes.createdCanvasIds]
  return { ok: true as const, restoredDocIds: changes.snapshots.map(s => s.docId), removedIds }
}
