import {
  canvasAnchorSchema, canvasEdgeStyleSchema, canvasNodeDataSchema, canvasViewportSchema, createCanvasSchema,
  defaultViewport, saveCanvasGraphSchema, updateCanvasSchema, type CanvasDetail, type CanvasEdge,
  type CanvasNode, type CanvasSummary, type CreateCanvasInput, type SaveCanvasGraphInput, type UpdateCanvasInput
} from '../../../shared/contracts/canvas'
import { uuidv7 } from '../../../shared/ids'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { seedShowcase } from './showcase'

const metadata = 'created_at AS createdAt, updated_at AS updatedAt, deleted_at AS deletedAt, revision'
const summaries = `SELECT id, parent_id AS parentId, title, icon, viewport_json AS json, ${metadata},
  (SELECT count(*) FROM canvas_nodes n WHERE n.canvas_id=canvases.id AND n.deleted_at IS NULL) AS nodeCount
  FROM canvases WHERE deleted_at IS NULL`
type Stored<T> = Omit<T, 'viewport' | 'data' | 'style'> & { json: string }
const storedStyle = canvasEdgeStyleSchema.extend({
  sourceAnchor: canvasAnchorSchema.optional(), targetAnchor: canvasAnchorSchema.optional()
})

function summary({ json, ...row }: Stored<CanvasSummary>): CanvasSummary {
  // The v1 table defaults viewport_json to {}.
  const viewport = canvasViewportSchema.parse({ ...defaultViewport, ...JSON.parse(json) })
  return { ...row, viewport, ...(json === '{}' && row.nodeCount > 0 && { fitOnOpen: true }) }
}

function readCanvas(db: Connection, id: string) {
  const row = db.get<Stored<CanvasSummary>>(summaries + ' AND id=?', id)
  return row ? summary(row) : null
}

function requireCanvas(db: Connection, id: string) {
  const canvas = readCanvas(db, id)
  if (!canvas) throw new Error('画布不存在或已删除')
  return canvas
}

function checkParent(db: Connection, id?: string | null) {
  if (id != null && !db.get(`SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL
    AND kind IN ('page','daily','folder')`, id)) {
    throw new Error('上级目录不存在或已移入回收站')
  }
}

const columns = {
  canvas_nodes: 'kind, x, y, width, height, z_index, ref_doc_id, ref_block_id, data_json',
  canvas_edges: 'source_node_id, target_node_id, label, style_json'
}

// Only update rows whose content actually changed. An ID from another board (including a
// tombstone) takes the INSERT path and the primary key rolls the entire transaction back.
function reconcile<T extends { id: string }>(db: Connection, table: keyof typeof columns, canvasId: string,
  rows: T[], now: number, values: (row: T) => (string | number | null)[]) {
  const fields = columns[table]
  const placeholders = fields.split(',').map(() => '?').join(', ')
  const existing = db.all<{ id: string; deleted: number | null }>(
    `SELECT id, deleted_at AS deleted FROM ${table} WHERE canvas_id=?`, canvasId)
  const prior = new Map(existing.map(row => [row.id, row.deleted]))
  const insert = db.prepare(`INSERT INTO ${table}(id, canvas_id, ${fields}, created_at, updated_at)
    VALUES (?, ?, ${placeholders}, ?, ?)`)
  const update = db.prepare(`UPDATE ${table} SET (${fields})=(${placeholders}),
    updated_at=?, revision=revision+1, deleted_at=NULL WHERE id=? AND canvas_id=?
    AND (deleted_at IS NOT NULL OR (${fields}) IS NOT (${placeholders}))`)
  for (const row of rows) {
    const args = values(row)
    if (prior.delete(row.id)) update.run(...args, now, row.id, canvasId, ...args)
    else insert.run(row.id, canvasId, ...args, now, now)
  }
  const remove = db.prepare(`UPDATE ${table} SET deleted_at=?, updated_at=?, revision=revision+1
    WHERE id=? AND canvas_id=? AND deleted_at IS NULL`)
  for (const [id, deleted] of prior) if (deleted === null) remove.run(now, now, id, canvasId)
}

export class CanvasRepo {
  constructor(private readonly manager: Pick<VaultManager, 'db'>) {}

  // Handlers outlive a vault switch. Never retain an open database handle.
  private get db() { return this.manager.db }

  list(): CanvasSummary[] {
    return this.db.all<Stored<CanvasSummary>>(summaries + ' ORDER BY updated_at DESC, id DESC').map(summary)
  }

  get(id: string): CanvasDetail | null {
    const db = this.db
    const canvas = readCanvas(db, id)
    if (!canvas) return null
    const nodes = db.all<Stored<CanvasNode>>(`SELECT id, canvas_id AS canvasId, kind, x, y, width, height,
      z_index AS zIndex, ref_doc_id AS refDocId, ref_block_id AS refBlockId, data_json AS json, ${metadata}
      FROM canvas_nodes WHERE canvas_id=? AND deleted_at IS NULL ORDER BY z_index, id`, id)
    const edges = db.all<Stored<CanvasEdge>>(`SELECT id, canvas_id AS canvasId, source_node_id AS sourceNodeId,
      target_node_id AS targetNodeId, label, style_json AS json, ${metadata}
      FROM canvas_edges WHERE canvas_id=? AND deleted_at IS NULL ORDER BY id`, id)
    return {
      canvas,
      nodes: nodes.map(({ json, ...node }) => ({ ...node, data: canvasNodeDataSchema.parse(JSON.parse(json)) })),
      edges: edges.map(({ json, ...edge }) => {
        const { sourceAnchor, targetAnchor, ...style } = storedStyle.parse(JSON.parse(json))
        return { ...edge, sourceAnchor, targetAnchor, style }
      })
    }
  }

  create(input: CreateCanvasInput): CanvasDetail {
    const { id = uuidv7(), title, icon = null, parentId = null, viewport } = createCanvasSchema.parse(input)
    const db = this.db
    return db.transaction(() => {
      checkParent(db, parentId)
      const now = Date.now()
      db.run(`INSERT INTO canvases(id, parent_id, title, icon, viewport_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, id, parentId, title, icon, JSON.stringify(viewport ?? {}), now, now)
      return this.get(id)!
    })
  }

  update(id: string, input: UpdateCanvasInput): CanvasDetail {
    const patch = updateCanvasSchema.parse(input)
    const db = this.db
    return db.transaction(() => {
      const original = requireCanvas(db, id)
      checkParent(db, patch.parentId)
      const { title = original.title, parentId = original.parentId, icon = original.icon, viewport } = patch
      db.run(`UPDATE canvases SET title=?, parent_id=?, icon=?, viewport_json=coalesce(?, viewport_json), updated_at=?, revision=revision+1
        WHERE id=?`, title, parentId, icon, viewport ? JSON.stringify(viewport) : null, Math.max(Date.now(), original.updatedAt + 1), id)
      return this.get(id)!
    })
  }

  saveGraph(input: SaveCanvasGraphInput): CanvasDetail {
    const { canvasId, nodes, edges, viewport, expectedRevision } = saveCanvasGraphSchema.parse(input)
    const db = this.db
    return db.transaction(() => {
      const canvas = requireCanvas(db, canvasId)
      if (expectedRevision !== undefined && canvas.revision !== expectedRevision) {
        throw new Error('画布已在其他窗口修改，请重新载入后再编辑')
      }
      const now = Math.max(Date.now(), canvas.updatedAt + 1)
      reconcile(db, 'canvas_nodes', canvasId, nodes, now, node => [
        node.kind, node.x, node.y, node.width, node.height, node.zIndex,
        node.refDocId, node.refBlockId, JSON.stringify(node.data)
      ])
      // v1 has no dedicated anchor columns. Keep them alongside line styling on disk only.
      reconcile(db, 'canvas_edges', canvasId, edges, now, edge => [
        edge.sourceNodeId, edge.targetNodeId, edge.label,
        JSON.stringify({ ...edge.style, sourceAnchor: edge.sourceAnchor, targetAnchor: edge.targetAnchor })
      ])
      db.run('UPDATE canvases SET viewport_json=coalesce(?, viewport_json), updated_at=?, revision=revision+1 WHERE id=?',
        viewport ? JSON.stringify(viewport) : null, now, canvasId)
      return this.get(canvasId)!
    })
  }

  delete(id: string): { ok: true } {
    const db = this.db
    return db.transaction(() => {
      const canvas = requireCanvas(db, id)
      const now = Math.max(Date.now(), canvas.updatedAt + 1)
      for (const table of ['canvas_edges', 'canvas_nodes']) {
        db.run(`UPDATE ${table} SET deleted_at=?, updated_at=?, revision=revision+1
          WHERE canvas_id=? AND deleted_at IS NULL`, now, now, id)
      }
      db.run('UPDATE canvases SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=?', now, now, id)
      return { ok: true }
    })
  }
}

export function ensureShowcaseCanvas(manager: Pick<VaultManager, 'db'>): CanvasDetail {
  return manager.db.transaction(() => {
    const repo = new CanvasRepo(manager)
    const current = repo.list()[0]
    return current ? repo.get(current.id)! : seedShowcase(repo, manager.db)
  })
}
