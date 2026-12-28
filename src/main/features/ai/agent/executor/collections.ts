import {
  canvasToneSchema, computeBoundingBox, type CanvasEdge, type CanvasNode, type CanvasTone
} from '../../../../../shared/contracts/canvas'
import { uuidv7 } from '../../../../../shared/ids'
import type { VaultManager } from '../../../../vault/vaultManager'
import { CanvasRepo } from '../../../canvas/canvasRepo'
import { DatabaseRepo } from '../../../database/databaseRepo'
import { syncDocumentLinks } from '../../../knowledge/linkRepo'
import { type Action, canvasTarget, databaseTarget, rowValues } from '../tools/validation'
import { protect, save, type Changes } from './changes'
import { documentNodes } from './markdownToRich'

export function applyDatabase(vault: VaultManager, changes: Changes, action: Action<'database_action'>) {
  const repo = new DatabaseRepo(vault)
  const { databaseTitle, columns, existing } = databaseTarget(vault, action)
  const { parentId, embedDocId, rows = [] } = action
  const embed = embedDocId ? protect(vault, changes, embedDocId) : undefined
  const detail = existing ?? repo.create({ title: databaseTitle, docId: parentId })
  const databaseId = detail.database.id
  if (!existing) {
    changes.createdDatabaseIds.push(databaseId)
    for (const column of columns) detail.properties.push(repo.addProperty(databaseId, column))
  }
  changes.touchedDatabaseIds.push(databaseId)
  const originals = new Map(detail.rows.map(row => [row.id, row]))
  for (const { rowId } of rows) {
    if (!rowId || changes.updatedRows.some(row => row.id === rowId)) continue
    const original = originals.get(rowId)!
    protect(vault, changes, original.docId)
    changes.updatedRows.push({ id: rowId, databaseId, docId: original.docId, values: original.values })
  }
  for (const row of rows) {
    const data = { title: row.title, values: rowValues(detail.properties, row) }
    if (row.rowId) {
      const updated = repo.updateRow(row.rowId, data)
      syncDocumentLinks(vault.db, updated.docId)
    } else {
      const created = repo.createRow(databaseId, data)
      changes.createdDocIds.push(created.docId)
    }
  }
  if (embed) {
    const attrs = { blockId: uuidv7(), databaseId, viewId: detail.views[0]?.id ?? null, title: detail.database.title }
    save(vault, embed.id, { type: 'doc', content: [...documentNodes(embed), { type: 'embeddedDatabase', attrs }] })
  }
}

function tone(value: string | undefined, fallback: CanvasTone) {
  const parsed = canvasToneSchema.safeParse(value)
  return parsed.success ? parsed.data : fallback
}

export function applyCanvas(vault: VaultManager, changes: Changes, action: Action<'canvas_nodes'>) {
  const repo = new CanvasRepo(vault)
  const { canvasTitle, existing } = canvasTarget(vault, action)
  const detail = existing ?? repo.create({ title: canvasTitle, parentId: action.parentId })
  const { id: canvasId, revision } = detail.canvas
  if (!action.canvasId) changes.createdCanvasIds.push(canvasId)
  changes.touchedCanvasIds.push(canvasId)
  const nodes: CanvasNode[] = []
  const keys = new Map<string, string>()
  const bounds = computeBoundingBox(detail.nodes)
  const left = bounds ? bounds.x + bounds.width + 80 : 0
  let y = bounds?.y ?? 0
  let zIndex = detail.nodes.reduce((max, node) => Math.max(max, node.zIndex), -1)
  const updatedAt = Date.now()
  function add(key: string, node: Omit<CanvasNode, 'id' | 'zIndex' | 'canvasId' | 'updatedAt' | 'refBlockId'>) {
    const id = uuidv7()
    keys.set(key, id)
    nodes.push({ ...node, id, canvasId, updatedAt, zIndex: ++zIndex, refBlockId: null })
  }

  // Frames own nodes geometrically. Allocate a separate band for each group and
  // reserve the entire previous graph's bounding box when extending a board.
  const groups = Map.groupBy(action.nodes, node => node.frameKey ?? null)
  const width = 280, height = 176, gap = 24
  for (const frame of [...(action.frames ?? []), null]) {
    const group = groups.get(frame?.key ?? null) ?? []
    if (!frame && !group.length) continue
    const columns = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(group.length))))
    const rows = Math.max(1, Math.ceil(group.length / columns))
    const band = rows * (height + gap) + 56
    if (frame) add(frame.key, {
      kind: 'frame', x: left, y, width: columns * (width + gap) + gap, height: band, refDocId: null,
      data: { text: frame.title, tone: tone(frame.color, 'paper') }
    })
    group.forEach((item, i) => {
      const kind = item.type === 'note' ? 'sticky' : item.type === 'doc_card' ? 'document_card' : 'text'
      add(item.key, {
        kind, x: left + gap + i % columns * (width + gap), y: y + 56 + Math.floor(i / columns) * (height + gap),
        width, height, refDocId: item.docId ?? null,
        data: { text: [item.title, item.text].filter(Boolean).join('\n'), tone: tone(item.color, kind === 'sticky' ? 'amber' : 'paper') }
      })
    })
    y += band + 56
  }
  const edges: CanvasEdge[] = (action.edges ?? []).map(edge => ({
    id: uuidv7(), canvasId, updatedAt, sourceNodeId: keys.get(edge.fromKey)!, targetNodeId: keys.get(edge.toKey)!,
    label: edge.label ?? null, style: { arrowEnd: true }
  }))
  repo.saveGraph({ canvasId, expectedRevision: revision, nodes: [...detail.nodes, ...nodes], edges: [...detail.edges, ...edges] })
  if (action.canvasId) changes.canvasAdditions.push({ canvasId, nodeIds: nodes.map(n => n.id), edgeIds: edges.map(e => e.id) })
}
