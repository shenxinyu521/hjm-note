import {
  anchorPoint, canvasAnchors, clampZoom, computeBoundingBox, computeSmartAnchorPath, getNodesInsideFrame, rectCenter, screenToCanvas,
  simplifyStrokePoints, type CanvasAnchor, type CanvasEdge, type CanvasGraph, type CanvasNode, type CanvasNodeData,
  type CanvasNodeKind, type CanvasPoint, type CanvasRect, type CanvasViewport
} from '../../../shared/contracts/canvas'
import { uuidv7 } from '../../../shared/ids'

export type InsertTool = 'sticky' | 'shape' | 'frame' | 'text'
export type Tool = 'select' | 'hand' | InsertTool | 'pen' | 'connect' | 'reference' | 'image'
export type Corner = 'nw' | 'ne' | 'sw' | 'se'
export type Size = Pick<CanvasRect, 'width' | 'height'>
export interface Selection { ids: string[]; edge?: string }
export interface Port { id: string; side: CanvasAnchor }
export const none: Selection = { ids: [] }

const defaults: Record<CanvasNodeKind, [number, number, CanvasNodeData]> = {
  sticky: [216, 176, { tone: 'amber', text: '' }],
  frame: [440, 320, { tone: 'paper', text: '画框' }],
  shape: [172, 96, { tone: 'sky', shape: 'rounded', text: '' }],
  text: [208, 56, { tone: 'paper', text: '' }],
  drawing: [1, 1, { tone: 'paper', strokeWidth: 3 }],
  image: [300, 200, {}],
  document_card: [312, 200, {}],
  block_card: [300, 172, {}]
}

export function makeNode(canvasId: string, kind: CanvasNodeKind, center: CanvasPoint, nodes: CanvasNode[],
  options: { size?: Size; data?: CanvasNodeData; docId?: string; blockId?: string } = {}): CanvasNode {
  const [w, h, data] = defaults[kind]
  const { width, height } = options.size ?? { width: w, height: h }
  return {
    id: uuidv7(), canvasId, kind, width, height, x: center.x - width / 2, y: center.y - height / 2,
    zIndex: nodes.reduce((max, node) => Math.max(max, node.zIndex), 0) + 1,
    refDocId: options.docId ?? null, refBlockId: options.blockId ?? null,
    data: { ...data, ...options.data }, updatedAt: Date.now()
  }
}

export function makeEdge(canvasId: string, from: Port, to: Port): CanvasEdge {
  return {
    id: uuidv7(), canvasId, sourceNodeId: from.id, sourceAnchor: from.side,
    targetNodeId: to.id, targetAnchor: to.side, label: null, style: { arrowEnd: true }, updatedAt: Date.now()
  }
}

export function makeStroke(canvasId: string, nodes: CanvasNode[], samples: CanvasPoint[], zoom: number) {
  const points = simplifyStrokePoints(samples, 0.85 / zoom)
  const bounds = computeBoundingBox(points.map(p => ({ ...p, width: 0, height: 0 })))!
  const center = rectCenter(bounds)
  const size = { width: Math.max(4, bounds.width), height: Math.max(4, bounds.height) }
  const local = points.map(p => ({
    x: (p.x - center.x) / size.width + 0.5, y: (p.y - center.y) / size.height + 0.5
  }))
  return makeNode(canvasId, 'drawing', center, nodes, { size, data: { points: local } })
}

export function between(a: CanvasPoint, b: CanvasPoint): CanvasRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) }
}

export function intersects(a: CanvasRect, b: CanvasRect) {
  return a.x <= b.x + b.width && a.y <= b.y + b.height && b.x <= a.x + a.width && b.y <= a.y + a.height
}

export function minimumSize(kind: CanvasNodeKind): Size {
  if (kind === 'document_card' || kind === 'block_card') return { width: 208, height: 128 }
  if (kind === 'drawing') return { width: 4, height: 4 }
  if (kind === 'frame' || kind === 'sticky') return { width: 104, height: 80 }
  return { width: 48, height: 36 }
}

/** The opposite corner stays fixed, including when the pointer crosses the minimum size. */
export function resizeBounds(bounds: CanvasRect, corner: Corner, delta: CanvasPoint, min: Size, locked: boolean) {
  const west = corner.endsWith('w'), north = corner.startsWith('n')
  let width = Math.max(min.width, bounds.width + (west ? -delta.x : delta.x))
  let height = Math.max(min.height, bounds.height + (north ? -delta.y : delta.y))
  if (locked) {
    const sx = width / bounds.width, sy = height / bounds.height
    const scale = Math.max(min.width / bounds.width, min.height / bounds.height,
      Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy)
    width = bounds.width * scale
    height = bounds.height * scale
  }
  return { x: west ? bounds.x + bounds.width - width : bounds.x,
    y: north ? bounds.y + bounds.height - height : bounds.y, width, height }
}

export function magneticTarget(nodes: CanvasNode[], point: CanvasPoint, exclude: string, radius: number): Port | null {
  let nearest: Port | null = null, inside: Port | null = null
  for (const node of nodes) {
    if (node.id === exclude) continue
    for (const side of canvasAnchors) {
      if (side === 'auto') continue
      const port = anchorPoint(node, side)
      const distance = Math.hypot(port.x - point.x, port.y - point.y)
      if (distance <= radius) { nearest = { id: node.id, side }; radius = distance }
    }
    if (intersects(node, { ...point, width: 0, height: 0 }) && (node.kind !== 'frame' || !inside)) {
      inside = { id: node.id, side: 'auto' }
    }
  }
  return nearest ?? inside
}

/** Freeze membership at gesture start so a frame cannot collect nodes along its path. */
export function movingIds(nodes: CanvasNode[], selected: string[]) {
  const ids = new Set(selected)
  for (const frame of nodes) {
    if (frame.kind !== 'frame' || !selected.includes(frame.id)) continue
    for (const child of getNodesInsideFrame(frame, nodes)) ids.add(child.id)
  }
  return ids
}

export function translate(nodes: CanvasNode[], ids: Set<string>, delta: CanvasPoint) {
  return nodes.map(node => ids.has(node.id) ? { ...node, x: node.x + delta.x, y: node.y + delta.y } : node)
}

export function duplicate(graph: CanvasGraph, selected: string[], offset: number) {
  const members = movingIds(graph.nodes, selected)
  const copies = new Map<string, string>()
  let zIndex = graph.nodes.reduce((z, node) => Math.max(z, node.zIndex), 0)
  const additions = graph.nodes.filter(node => members.has(node.id)).map(node => {
    const id = uuidv7()
    copies.set(node.id, id)
    return { ...node, id, x: node.x + offset, y: node.y + offset, zIndex: ++zIndex, updatedAt: Date.now(),
      revision: undefined, createdAt: undefined, deletedAt: undefined }
  })
  const edges = graph.edges.flatMap(edge => {
    const from = copies.get(edge.sourceNodeId), to = copies.get(edge.targetNodeId)
    return from && to ? [{ ...edge, id: uuidv7(), sourceNodeId: from, targetNodeId: to, updatedAt: Date.now(),
      revision: undefined, createdAt: undefined, deletedAt: undefined }] : []
  })
  return {
    graph: { nodes: [...graph.nodes, ...additions], edges: [...graph.edges, ...edges] },
    ids: selected.flatMap(id => copies.get(id) ?? [])
  }
}

export function removeSelection(graph: CanvasGraph, selection: Selection): CanvasGraph {
  const ids = new Set(selection.ids)
  return {
    nodes: graph.nodes.filter(node => !ids.has(node.id)),
    edges: graph.edges.filter(edge => edge.id !== selection.edge &&
      !ids.has(edge.sourceNodeId) && !ids.has(edge.targetNodeId))
  }
}

export function reorder(nodes: CanvasNode[], ids: string[], front: boolean) {
  const selected = new Set(ids)
  const moved = nodes.filter(node => selected.has(node.id))
  const rest = nodes.filter(node => !selected.has(node.id))
  return (front ? [...rest, ...moved] : [...moved, ...rest])
    .map((node, zIndex) => node.zIndex === zIndex ? node : { ...node, zIndex })
}

export function fitViewport(nodes: CanvasNode[], size: Size): CanvasViewport {
  const bounds = computeBoundingBox(nodes)
  if (!bounds || !size.width || !size.height) return { x: 0, y: 0, zoom: 1 }
  const padding = Math.min(56, size.width * 0.08, size.height * 0.1)
  // In a split pane the map sits above the dock. Keep the lower-right cards clickable after Fit.
  const raised = size.width < 470 ? 88 : size.width < 920 ? 60 : 0
  const mapHeight = size.height < 480 ? 66 : size.width < 630 ? 74 : 96
  const bottom = Math.min(size.height * 0.42, 80 + mapHeight + raised)
  const top = Math.min(64, size.height * 0.14)
  const height = Math.max(1, size.height - top - bottom)
  const zoom = clampZoom(Math.min(1.5, (size.width - 2 * padding) / bounds.width, height / bounds.height))
  const center = rectCenter(bounds)
  return { x: size.width / 2 - center.x * zoom, y: top + height / 2 - center.y * zoom, zoom }
}

export function overview(nodes: CanvasRect[], view: CanvasViewport, size: Size, map: Size) {
  const visible = { ...screenToCanvas({ x: 0, y: 0 }, view), width: size.width / view.zoom, height: size.height / view.zoom }
  const bounds = computeBoundingBox([...nodes, visible])!
  const zoom = Math.min((map.width - 16) / Math.max(1, bounds.width), (map.height - 16) / Math.max(1, bounds.height))
  const center = rectCenter(bounds)
  return { visible, transform: { x: map.width / 2 - center.x * zoom, y: map.height / 2 - center.y * zoom, zoom } }
}
/** Automatic insertions prefer free space near the centre. Explicit pointer placements bypass this. */
export function placeInView(node: CanvasNode, graph: CanvasGraph, view: CanvasViewport, size: Size) {
  const gap = 16 / view.zoom
  const viewport = { ...screenToCanvas({ x: 16, y: 56 }, view),
    width: (size.width - 32) / view.zoom, height: (size.height - 152) / view.zoom }
  const blockers: CanvasRect[] = graph.nodes.filter(other => other.kind !== 'frame' && intersects(other, viewport))
  const byId = new Map(graph.nodes.map(item => [item.id, item]))
  for (const edge of graph.edges) {
    const a = byId.get(edge.sourceNodeId), b = byId.get(edge.targetNodeId)
    if (!edge.label || !a || !b) continue
    const p = computeSmartAnchorPath(a, b, edge.sourceAnchor, edge.targetAnchor).label
    const width = Math.min(180, edge.label.length * 12 + 18)
    blockers.push({ x: p.x - width / 2, y: p.y - 12, width, height: 24 })
  }
  const raised = size.width < 470 ? 88 : size.width < 920 ? 60 : 0
  blockers.push({ ...screenToCanvas({ x: size.width - 184, y: size.height - 160 - raised }, view),
    width: 164 / view.zoom, height: 140 / view.zoom })

  function stops(value: number, min: number, length: number) {
    if (length <= 0) return [value]
    const result = [Math.max(min, Math.min(min + length, value))]
    const steps = Math.min(24, Math.ceil(length / gap))
    for (let i = 0; i <= steps; i++) result.push(min + length * i / steps)
    return result
  }
  const xs = stops(node.x, viewport.x, viewport.width - node.width)
  const ys = stops(node.y, viewport.y, viewport.height - node.height)
  let best = node, score = Infinity
  for (const x of xs) for (const y of ys) {
    let cost = (node.x - x) ** 2 + (node.y - y) ** 2
    if (cost >= score) continue
    for (const other of blockers) {
      const w = Math.min(x + node.width + gap, other.x + other.width) - Math.max(x - gap, other.x)
      const h = Math.min(y + node.height + gap, other.y + other.height) - Math.max(y - gap, other.y)
      if (w > 0 && h > 0) cost += w * h * 100
      if (cost >= score) break
    }
    if (cost < score) { score = cost; best = { ...node, x, y } }
    if (!score) return best
  }
  return best
}
