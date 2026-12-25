import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CanvasRepo, createCanvasHandlers, ensureShowcaseCanvas } from '../../src/main/features/canvas'
import { VaultManager } from '../../src/main/vault/vaultManager'
import {
  anchorPoint, canvasArgValidators, canvasDetailSchema, canvasNodeSchema, canvasToScreen,
  canvasViewportSchema, computeBoundingBox, computeSmartAnchorPath, computeSnapGuides, defaultViewport,
  getNodesInsideFrame, saveCanvasGraphSchema, screenToCanvas, simplifyStrokePoints, smoothStrokePath,
  zoomAtPoint, type CanvasEdge, type CanvasNode
} from '../../src/shared/contracts/canvas'
import { uuidv7 } from '../../src/shared/ids'

const rect = { x: 0, y: 0, width: 100, height: 80 }
function sticky(canvasId: string, x = 0): CanvasNode {
  return {
    ...rect, x, id: uuidv7(), canvasId, zIndex: 0, kind: 'sticky', data: { text: '你好', tone: 'sage' },
    refDocId: null, refBlockId: null, updatedAt: 1
  }
}
function connect(source: CanvasNode, target: CanvasNode): CanvasEdge {
  return {
    id: uuidv7(), canvasId: source.canvasId, sourceNodeId: source.id, targetNodeId: target.id, updatedAt: 1,
    sourceAnchor: 'bottom', targetAnchor: 'auto', label: '引出', style: { dashed: true, arrowEnd: true, tone: 'amber' }
  }
}
function graph(canvasId: string) {
  const a = sticky(canvasId), b = sticky(canvasId, 250)
  return { canvasId, nodes: [a, b], edges: [connect(a, b)] }
}

describe('canvas geometry', () => {
  it('round-trips fractional and negative coordinates at both zoom limits', () => {
    const point = { x: -817.3, y: 219.7 }
    for (const zoom of [0.15, 0.37, 1, 3]) {
      const view = { x: 201, y: -250, zoom }
      const result = screenToCanvas(canvasToScreen(point, view), view)
      expect(result.x).toBeCloseTo(point.x, 10)
      expect(result.y).toBeCloseTo(point.y, 10)
    }
  })

  it('clamps zoom while pinning the cursor to the same world point', () => {
    const before = { x: -82, y: 25, zoom: 2 }, cursor = { x: 300, y: 4 }
    for (const [requested, expected] of [[-1, 0.15], [10, 3]] as const) {
      const next = zoomAtPoint(before, cursor, requested)
      expect(next.zoom).toBe(expected)
      const result = canvasToScreen(screenToCanvas(cursor, before), next)
      expect(result.x).toBeCloseTo(cursor.x)
      expect(result.y).toBeCloseTo(cursor.y)
    }
    expect(canvasViewportSchema.safeParse({ ...before, zoom: Infinity }).success).toBe(false)
  })

  it('computes a tight group union, including negative coordinates and empty boards', () => {
    expect(computeBoundingBox([])).toBeNull()
    expect(computeBoundingBox([rect, { ...rect, x: -40, y: 60 }])).toEqual({ x: -40, y: 0, width: 140, height: 140 })
  })

  it('snaps the nearest edges on both axes independently, with zoom-adjustable tolerance', () => {
    const neighbors = [{ ...rect, x: 104, y: 300 }, { ...rect, x: -220, y: -83 }]
    expect(computeSnapGuides(rect, neighbors)).toEqual({
      dx: 4, dy: -3,
      guides: [{ axis: 'x', value: 104, from: 0, to: 380 }, { axis: 'y', value: -3, from: -220, to: 100 }]
    })
    expect(computeSnapGuides(rect, neighbors, 2)).toEqual({ dx: 0, dy: 0, guides: [] })
    expect(computeSnapGuides(rect, [...neighbors, { ...rect, x: 1, y: 400 }]).dx).toBe(1)
  })

  it('aligns centres across differing dimensions and keeps an exact alignment visible', () => {
    const result = computeSnapGuides(rect, [{ x: 27, y: 30, width: 50, height: 20 }])
    expect(result).toMatchObject({ dx: 2, dy: 0, guides: [{ value: 52 }, { value: 40 }] })
  })

  it('groups by inclusive centres, ignoring partial intersections and the frame itself', () => {
    const frame = { ...rect, id: 'frame' }
    const child = { ...rect, x: 50, y: -40, id: 'child' }
    expect(getNodesInsideFrame(frame, [frame, child, { ...child, id: 'outside', x: 50.01 }])).toEqual([child])
  })

  it('anchors a curved arrow on facing sides, flips direction, and supports explicit ports', () => {
    const other = { ...rect, x: 300, y: 40 }
    const link = computeSmartAnchorPath(rect, other)
    expect(link).toMatchObject({
      from: 'right', to: 'left', start: { x: 100, y: 40 }, end: { x: 300, y: 80 }, label: { x: 200, y: 60 }
    })
    expect(link.path).toMatch(/^M 100 40 C .+ 300 80$/)
    expect(computeSmartAnchorPath(other, rect)).toMatchObject({ from: 'left', to: 'right' })
    expect(computeSmartAnchorPath(rect, { ...rect, y: -140 })).toMatchObject({ from: 'top', to: 'bottom' })
    const fixed = computeSmartAnchorPath(rect, other, 'bottom', 'right')
    expect(fixed.start).toEqual(anchorPoint(rect, 'bottom'))
    expect(fixed.end).toEqual({ x: 400, y: 80 })
    expect(fixed.label.y).toBeGreaterThan(80)
    expect(computeSmartAnchorPath(rect, rect).path).not.toMatch(/NaN|Infinity/)
  })

  it('reduces jitter without losing corners, endpoints or a single pen tap', () => {
    const points = [{ x: 0, y: 0 }, { x: 3, y: 0.05 }, { x: 5, y: 0 }, { x: 5, y: 10 }]
    const simplified = simplifyStrokePoints(points, 0.1)
    expect(simplified).toEqual([points[0], points[2], points[3]])
    expect(smoothStrokePath(simplified)).toBe('M 0 0 Q 5 0 5 5 L 5 10')
    expect(smoothStrokePath(simplifyStrokePoints([]))).toBe('')
    expect(smoothStrokePath(simplifyStrokePoints(points.slice(0, 1)))).toBe('M 0 0 L 0 0')
    expect(simplifyStrokePoints([points[0]!, points[2]!, points[0]!])).toHaveLength(3)
    expect(simplifyStrokePoints(Array.from({ length: 10000 }, (_, x) => ({ x, y: 0 })))).toHaveLength(2)
  })
})

describe('canvas input boundary', () => {
  it('rejects invalid references, payloads, sizes and untrusted image sources', () => {
    const base = sticky(uuidv7())
    for (const data of [
      { ...base, width: 0 }, { ...base, id: 'a' }, { ...base, x: NaN }, { ...base, data: { tone: 'blue' } },
      { ...base, kind: 'image', data: { src: 'file:///secret' } }, { ...base, kind: 'drawing' },
      { ...base, kind: 'document_card' }, { ...base, kind: 'block_card', refDocId: uuidv7() }
    ]) expect(canvasNodeSchema.safeParse(data).success).toBe(false)
    expect(canvasNodeSchema.parse({ ...base, kind: 'image', data: { assetId: uuidv7() } }).kind).toBe('image')
    expect(canvasNodeSchema.parse({ ...base, kind: 'block_card', refBlockId: uuidv7() }).kind).toBe('block_card')
  })

  it('requires a complete graph with unique IDs and endpoints on this board', () => {
    const input = graph(uuidv7()), edge = input.edges[0]!
    for (const patch of [
      { nodes: [] }, { edges: undefined }, { nodes: [...input.nodes, input.nodes[0]] },
      { edges: [edge, edge] }, { edges: [{ ...edge, id: input.nodes[0]!.id }] }, { edges: [{ ...edge, sourceNodeId: edge.targetNodeId }] },
      { edges: [{ ...edge, canvasId: uuidv7() }] }, { nodes: [...input.nodes, sticky(uuidv7())] }
    ]) expect(saveCanvasGraphSchema.safeParse({ ...input, ...patch }).success).toBe(false)
    expect(canvasArgValidators['canvases:saveGraph'].parse([input])).toEqual([input])
  })
})
describe('CanvasRepo with a real vault', () => {
  let root: string, manager: VaultManager, repo: CanvasRepo
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hjm-canvas-'))
    manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
    manager.initialize()
    repo = new CanvasRepo(manager)
  })
  afterEach(() => {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('creates, lists, reparents and renames a board with monotone metadata', () => {
    const id = uuidv7()
    const parentId = manager.documents.listTree()[0]!.id
    const existing = repo.list()
    const created = repo.create({ id, parentId, title: '灵感', icon: 'book' })
    expect(created).toMatchObject({
      canvas: { id, parentId, viewport: defaultViewport, revision: 1, deletedAt: null, nodeCount: 0 },
      nodes: [], edges: []
    })
    const patch = { title: '札记', icon: null, parentId: null, viewport: { x: 200, y: 90, zoom: 8 } }
    const updated = repo.update(id, patch)
    expect(updated.canvas).toMatchObject({ ...patch, viewport: { ...patch.viewport, zoom: 3 }, revision: 2 })
    expect(updated.canvas.updatedAt).toBeGreaterThan(created.canvas.updatedAt)
    expect(repo.list()).toEqual([updated.canvas, ...existing])
    expect(() => repo.update(id, { parentId: uuidv7() })).toThrow()
    expect(() => repo.create({ title: '新建', parentId: uuidv7() })).toThrow()
    expect(repo.get(id)).toEqual(updated)
    manager.db.run("UPDATE canvases SET viewport_json='{}' WHERE id=?", id)
    expect(repo.get(id)?.canvas.viewport).toEqual(defaultViewport)
  })

  it('persists the graph, line ports and camera, updating only changed items, even across reopen', () => {
    const { id } = repo.create({ title: '思考' }).canvas
    const input = graph(id)
    const viewport = { x: -111, y: 234.5, zoom: 0.6 }
    const first = repo.saveGraph({ ...input, viewport })
    expect(first.canvas).toMatchObject({ nodeCount: 2, viewport, revision: 2 })
    expect(first.nodes[0]).toMatchObject({ revision: 1, data: input.nodes[0]?.data })
    expect(first.edges[0]).toMatchObject({ ...input.edges[0], updatedAt: first.canvas.updatedAt, revision: 1 })
    const saved = repo.saveGraph({
      ...input, expectedRevision: 2, nodes: [first.nodes[0]!, { ...first.nodes[1]!, x: 77, zIndex: -2 }],
      edges: [{ ...first.edges[0]!, label: '编辑', style: { arrowStart: true, arrowEnd: false } }]
    })
    expect(saved.nodes[0]).toMatchObject({ x: 77, revision: 2, createdAt: first.nodes[1]?.createdAt })
    expect(saved.nodes[1]).toEqual(first.nodes[0])
    expect(saved.edges[0]).toMatchObject({ label: '编辑', revision: 2, sourceAnchor: 'bottom', targetAnchor: 'auto' })
    expect(saved.canvas.viewport).toEqual(viewport)
    expect(canvasDetailSchema.parse(saved)).toEqual(saved)
    manager.close()
    manager.initialize()
    expect(repo.get(id)).toEqual(saved)
    const moved = repo.saveGraph({ canvasId: id, nodes: saved.nodes, edges: saved.edges,
      viewport: { ...viewport, zoom: 0.05 } })
    expect(moved.nodes).toEqual(saved.nodes)
    expect(moved.edges).toEqual(saved.edges)
    expect(moved.canvas.viewport.zoom).toBe(0.15)
    expect(() => repo.saveGraph({ ...input, expectedRevision: 2 })).toThrow(/其他窗口/)
    expect(repo.get(id)).toEqual(moved)
  })

  it('distinguishes a fresh graph from an explicitly saved viewport at the origin', () => {
    const { id } = repo.create({ title: '初始视口' }).canvas
    const input = graph(id)
    expect(repo.saveGraph(input).canvas.fitOnOpen).toBe(true)
    expect(repo.update(id, { title: '空间' }).canvas.fitOnOpen).toBe(true)
    expect(repo.saveGraph({ ...input, viewport: defaultViewport }).canvas.fitOnOpen).toBeUndefined()
    expect(repo.get(id)!.canvas.viewport).toEqual(defaultViewport)
    expect(repo.saveGraph(input).canvas.fitOnOpen).toBeUndefined()
  })

  it('soft deletes missing rows, revives their original identities on undo and cascades deletion', () => {
    const existing = repo.list()
    const { id } = repo.create({ title: '计划' }).canvas
    const input = graph(id)
    const saved = repo.saveGraph(input)
    const pruned = repo.saveGraph({ canvasId: id, nodes: [saved.nodes[0]!], edges: [] })
    expect(pruned.nodes).toHaveLength(1)
    expect(pruned.edges).toEqual([])
    for (const table of ['canvas_nodes', 'canvas_edges']) {
      expect(manager.db.get(`SELECT revision,deleted_at FROM ${table} WHERE deleted_at IS NOT NULL`))
        .toEqual({ revision: 2, deleted_at: pruned.canvas.updatedAt })
    }
    const revived = repo.saveGraph(input)
    expect(revived.nodes[1]).toMatchObject({ revision: 3, createdAt: saved.nodes[1]?.createdAt, deletedAt: null })
    expect(revived.edges[0]).toMatchObject({ revision: 3, id: saved.edges[0]?.id, deletedAt: null })
    expect(repo.delete(id)).toEqual({ ok: true })
    expect(repo.list()).toEqual(existing)
    expect(repo.get(id)).toBeNull()
    expect(() => repo.saveGraph(input)).toThrow()
    expect(() => repo.update(id, { title: '旧标题' })).toThrow()
    for (const table of ['canvases', 'canvas_nodes', 'canvas_edges']) {
      const column = table === 'canvases' ? 'id' : 'canvas_id'
      expect(manager.db.get(`SELECT 1 FROM ${table} WHERE ${column}=? AND (deleted_at IS NULL OR revision<2)`, id)).toBeUndefined()
    }
    expect(manager.db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('rolls back node inserts, updates and deletions on a late edge collision, even with a tombstone', () => {
    const first = graph(repo.create({ title: 'A' }).canvas.id)
    const second = graph(repo.create({ title: 'B' }).canvas.id)
    repo.saveGraph(first)
    const saved = repo.saveGraph(second)
    repo.delete(first.canvasId)
    const replacement = sticky(second.canvasId)
    const changed = { ...second.nodes[0]!, x: 999 }
    const bad = { ...connect(changed, replacement), id: first.edges[0]!.id }
    expect(() => repo.saveGraph({ ...second, nodes: [changed, replacement], edges: [bad],
      viewport: { x: 1, y: 1, zoom: 2 } })).toThrow()
    expect(repo.get(second.canvasId)).toEqual(saved)
    expect(manager.db.get('SELECT 1 FROM canvas_nodes WHERE id=?', replacement.id)).toBeUndefined()
    expect(() => repo.saveGraph({ ...second, nodes: [...second.nodes, { ...replacement, id: first.nodes[0]!.id }] })).toThrow()
    expect(repo.get(second.canvasId)).toEqual(saved)
  })

  it('creates one spatial showcase using real welcome and architecture IDs, never overwrites edits', () => {
    const detail = ensureShowcaseCanvas(manager)
    expect(detail.canvas.title).toBe('知识架构空间板')
    const frame = detail.nodes[0]!
    expect(frame).toMatchObject({ kind: 'frame', data: { text: '核心理念' } })
    expect(getNodesInsideFrame(frame, detail.nodes).map(n => n.kind)).toEqual(['sticky', 'sticky'])
    expect(detail.nodes.filter(node => node.kind === 'shape')).toHaveLength(1)
    const docs = detail.nodes.filter(node => node.kind === 'document_card')
    expect(docs.map(node => manager.documents.get(node.refDocId!)?.title)).toEqual(['欢迎使用 HJM·NOTE', '知识库架构'])
    expect(detail.edges).toHaveLength(4)
    expect(detail.edges.every(edge => edge.style.arrowEnd && edge.label)).toBe(true)
    expect(ensureShowcaseCanvas(manager)).toEqual(detail)
    repo.update(detail.canvas.id, { title: '我的画布' })
    expect(ensureShowcaseCanvas(manager).canvas.title).toBe('我的画布')
    expect(repo.list()).toHaveLength(1)
    repo.delete(detail.canvas.id)
    expect(manager.documents.get(docs[0]!.refDocId!)?.deletedAt).toBeNull()
  })

  it('skips missing sources and their arrows without dangling references', () => {
    const page = manager.documents.listTree().find(doc => doc.title === '知识库架构')!
    repo.delete(repo.list()[0]!.id)
    manager.documents.softDelete(page.id)
    const detail = ensureShowcaseCanvas(manager)
    expect(detail.nodes.filter(node => node.kind === 'document_card')).toHaveLength(1)
    expect(detail.edges).toHaveLength(3)
    expect(repo.saveGraph({ canvasId: detail.canvas.id, nodes: detail.nodes, edges: detail.edges }).nodes).toHaveLength(5)
  })

  it('validates all six handlers and resolves the active database after a vault switch', () => {
    const api = createCanvasHandlers(manager)
    expect(() => api['canvases:get']('bogus')).toThrow(/参数/)
    expect(() => api['canvases:create']({ title: 'bad\0' })).toThrow(/参数/)
    const id = api['canvases:create']({ title: 'A' }).canvas.id
    expect(api['canvases:list']()[0]?.id).toBe(id)
    expect(api['canvases:update'](id, { title: 'B' }).canvas.title).toBe('B')
    expect(api['canvases:saveGraph'](graph(id)).edges).toHaveLength(1)
    manager.createVault(join(root, 'second'))
    expect(api['canvases:get'](id)).toBeNull()
    expect(api['canvases:list']()).toMatchObject([{ title: '知识架构空间板' }])
    manager.switchVault(join(root, 'vault'))
    expect(api['canvases:delete'](id)).toEqual({ ok: true })
  })
})
