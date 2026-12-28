import { z } from 'zod'

export const canvasNodeKinds = [
  'sticky', 'shape', 'frame', 'text', 'image', 'drawing', 'document_card', 'block_card'
] as const
export const canvasTones = ['paper', 'terracotta', 'amber', 'sage', 'sky', 'lavender'] as const
export const canvasShapes = ['rect', 'rounded', 'diamond', 'ellipse'] as const
export const canvasRoutes = ['curve', 'orthogonal', 'straight'] as const
export type CanvasRoute = typeof canvasRoutes[number]
export const canvasAnchors = ['auto', 'top', 'right', 'bottom', 'left'] as const
export const canvasToneSchema = z.enum(canvasTones)
export const canvasNodeKindSchema = z.enum(canvasNodeKinds)
export const canvasAnchorSchema = z.enum(canvasAnchors)
export type CanvasNodeKind = typeof canvasNodeKinds[number]
export type CanvasTone = typeof canvasTones[number]
export type CanvasShape = typeof canvasShapes[number]
export type CanvasAnchor = typeof canvasAnchors[number]

export const MIN_ZOOM = 0.15
export const MAX_ZOOM = 3
export function clampZoom(value: number) {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value))
}

const id = z.uuidv7()
const text = z.string().refine(value => !value.includes('\0'), '文本不能包含空字符')
const point = z.strictObject({ x: z.number(), y: z.number() })
export type CanvasPoint = z.infer<typeof point>
export interface CanvasRect extends CanvasPoint { width: number; height: number }

export const canvasViewportSchema = point.extend({ zoom: z.number().transform(clampZoom) })
export type CanvasViewport = z.infer<typeof canvasViewportSchema>
export const defaultViewport: CanvasViewport = { x: 0, y: 0, zoom: 1 }

const metadata = z.strictObject({
  id, createdAt: z.int(), updatedAt: z.int(), deletedAt: z.int().nullable(), revision: z.int().positive()
})
export const canvasNodeDataSchema = z.strictObject({
  locked: z.boolean().optional(),
  tone: canvasToneSchema.optional(),
  text: text.max(100_000).optional(),
  shape: z.enum(canvasShapes).optional(),
  // Stroke samples are local to the original bounding box, never screen pixels.
  points: z.array(point).min(1).max(50_000).optional(),
  strokeWidth: z.number().positive().max(64).optional(),
  assetId: id.optional(), alt: text.max(1024).optional()
})
export type CanvasNodeData = z.infer<typeof canvasNodeDataSchema>

// New client objects only know their ID and edit time. SQLite owns all lifecycle fields.
const item = metadata.partial({ createdAt: true, deletedAt: true, revision: true }).extend({ canvasId: id })
export const canvasNodeSchema = item.extend({
  kind: canvasNodeKindSchema, x: z.number(), y: z.number(),
  width: z.number().positive(), height: z.number().positive(), zIndex: z.int(),
  refDocId: id.nullable(), refBlockId: id.nullable(), data: canvasNodeDataSchema
}).refine(node => {
  if (node.kind === 'block_card') return !!node.refBlockId
  if (node.kind === 'document_card') return !!node.refDocId && !node.refBlockId
  if (node.refDocId || node.refBlockId) return false
  if (node.kind === 'drawing') return !!node.data.points
  if (node.kind === 'image') return !!node.data.assetId
  return true
}, '画布元素缺少内容或引用不匹配')
export type CanvasNode = z.infer<typeof canvasNodeSchema>
export const canvasEdgeStyleSchema = z.strictObject({
  route: z.enum(canvasRoutes).optional(),
  dashed: z.boolean().optional(), arrowStart: z.boolean().optional(),
  arrowEnd: z.boolean().optional(), tone: canvasToneSchema.optional()
})
export const canvasEdgeSchema = item.extend({
  sourceNodeId: id, targetNodeId: id, sourceAnchor: canvasAnchorSchema.optional(),
  targetAnchor: canvasAnchorSchema.optional(), label: text.max(1024).nullable(), style: canvasEdgeStyleSchema
}).refine(edge => edge.sourceNodeId !== edge.targetNodeId, '连线需要两个不同的端点')
export type CanvasEdge = z.infer<typeof canvasEdgeSchema>

export const canvasSummarySchema = metadata.extend({
  parentId: id.nullable(), title: text.max(1024), icon: text.max(64).nullable(),
  viewport: canvasViewportSchema, nodeCount: z.int().nonnegative(), fitOnOpen: z.boolean().optional()
})
export type CanvasSummary = z.infer<typeof canvasSummarySchema>
const graph = z.strictObject({ nodes: z.array(canvasNodeSchema), edges: z.array(canvasEdgeSchema) })
export type CanvasGraph = z.infer<typeof graph>
export const canvasDetailSchema = graph.extend({ canvas: canvasSummarySchema })
export type CanvasDetail = z.infer<typeof canvasDetailSchema>

export const createCanvasSchema = canvasSummarySchema.pick({
  id: true, parentId: true, title: true, icon: true, viewport: true
}).partial({ id: true, icon: true, parentId: true, viewport: true })
export const updateCanvasSchema = createCanvasSchema.omit({ id: true }).partial()
export type CreateCanvasInput = z.infer<typeof createCanvasSchema>
export type UpdateCanvasInput = z.infer<typeof updateCanvasSchema>

/** A complete live graph. Omitted rows become tombstones, undo can revive the same IDs. */
export const saveCanvasGraphSchema = graph.extend({
  canvasId: id, viewport: canvasViewportSchema.optional(), expectedRevision: z.int().positive().optional()
}).superRefine(({ canvasId, nodes, edges }, ctx) => {
  const ids = new Set<string>()
  for (const node of nodes) {
    if (node.canvasId !== canvasId || ids.has(node.id)) {
      ctx.addIssue({ code: 'custom', message: '节点重复或不属于当前画布' })
      return
    }
    ids.add(node.id)
  }
  const edgeIds = new Set<string>()
  for (const edge of edges) {
    if (edge.canvasId !== canvasId || edgeIds.has(edge.id) || ids.has(edge.id) ||
        !ids.has(edge.sourceNodeId) || !ids.has(edge.targetNodeId)) {
      ctx.addIssue({ code: 'custom', message: '连线重复、缺少端点或不属于当前画布' })
      return
    }
    edgeIds.add(edge.id)
  }
})
export type SaveCanvasGraphInput = z.infer<typeof saveCanvasGraphSchema>

export interface CanvasIpcContract {
  'canvases:list': () => CanvasSummary[]
  'canvases:get': (canvasId: string) => CanvasDetail | null
  'canvases:create': (input: CreateCanvasInput) => CanvasDetail
  'canvases:update': (canvasId: string, patch: UpdateCanvasInput) => CanvasDetail
  'canvases:delete': (canvasId: string) => { ok: true }
  'canvases:saveGraph': (input: SaveCanvasGraphInput) => CanvasDetail
}

export type CanvasApi = {
  [C in keyof CanvasIpcContract as C extends `canvases:${infer Method}` ? Method : never]:
    (...args: Parameters<CanvasIpcContract[C]>) => Promise<ReturnType<CanvasIpcContract[C]>>
}

export const canvasArgValidators: {
  [C in keyof CanvasIpcContract]: z.ZodType<Parameters<CanvasIpcContract[C]>>
} = {
  'canvases:list': z.tuple([]),
  'canvases:get': z.tuple([id]),
  'canvases:create': z.tuple([createCanvasSchema]),
  'canvases:update': z.tuple([id, updateCanvasSchema]),
  'canvases:delete': z.tuple([id]),
  'canvases:saveGraph': z.tuple([saveCanvasGraphSchema])
}
export function screenToCanvas(point: CanvasPoint, viewport: CanvasViewport): CanvasPoint {
  return { x: (point.x - viewport.x) / viewport.zoom, y: (point.y - viewport.y) / viewport.zoom }
}

export function canvasToScreen(point: CanvasPoint, viewport: CanvasViewport): CanvasPoint {
  return { x: point.x * viewport.zoom + viewport.x, y: point.y * viewport.zoom + viewport.y }
}

/** Preserve the world coordinate under the cursor, including when hitting a zoom limit. */
export function zoomAtPoint(view: CanvasViewport, cursor: CanvasPoint, nextZoom: number): CanvasViewport {
  const world = screenToCanvas(cursor, view)
  const zoom = clampZoom(nextZoom)
  return { x: cursor.x - world.x * zoom, y: cursor.y - world.y * zoom, zoom }
}

export function computeBoundingBox(rects: readonly CanvasRect[]): CanvasRect | null {
  if (!rects.length) return null
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity
  for (const rect of rects) {
    x = Math.min(x, rect.x)
    y = Math.min(y, rect.y)
    right = Math.max(right, rect.x + rect.width)
    bottom = Math.max(bottom, rect.y + rect.height)
  }
  return { x, y, width: right - x, height: bottom - y }
}

export function rectCenter(rect: CanvasRect): CanvasPoint {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
}

export function getNodesInsideFrame<T extends CanvasRect & { id: string }>(frame: CanvasRect & { id: string },
  nodes: readonly T[]): T[] {
  return nodes.filter(node => {
    if (node.id === frame.id) return false
    const center = rectCenter(node)
    return center.x >= frame.x && center.x <= frame.x + frame.width &&
      center.y >= frame.y && center.y <= frame.y + frame.height
  })
}

export interface SnapGuide {
  axis: 'x' | 'y'
  value: number
  from: number
  to: number
}

/** Work in world units. The caller scales the tolerance to keep a constant screen hit area. */
export function computeSnapGuides(moving: CanvasRect, others: readonly CanvasRect[], threshold = 6) {
  const guides: SnapGuide[] = []
  function snap(axis: SnapGuide['axis']) {
    const side = axis === 'x' ? 'width' : 'height'
    const cross = axis === 'x' ? 'y' : 'x'
    const span = axis === 'x' ? 'height' : 'width'
    const origin = moving[axis]
    const half = moving[side] / 2
    let best: SnapGuide | undefined
    let delta = 0, distance = Infinity, separation = Infinity
    for (const rect of others) {
      const gap = Math.abs(rect[cross] + rect[span] / 2 - moving[cross] - moving[span] / 2)
      for (let i = 0; i < 3; i++) {
        const value = rect[axis] + i * rect[side] / 2
        // Match centres to centres and either edge to either edge.
        const offset = i === 1 ? value - origin - half :
          value - origin - (value > origin + half ? moving[side] : 0)
        const diff = Math.abs(offset)
        if (diff > threshold || diff > distance || (diff === distance && gap >= separation)) continue
        distance = diff
        separation = gap
        delta = offset
        best = { axis, value, from: Math.min(rect[cross], moving[cross]),
          to: Math.max(rect[cross] + rect[span], moving[cross] + moving[span]) }
      }
    }
    if (best) guides.push(best)
    return delta
  }
  const dx = snap('x'), dy = snap('y')
  return { dx, dy, guides }
}

type Side = Exclude<CanvasAnchor, 'auto'>
const directions: Record<Side, CanvasPoint> = {
  top: { x: 0, y: -1 }, right: { x: 1, y: 0 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }
}
export function anchorPoint(rect: CanvasRect, side: Side): CanvasPoint {
  const normal = directions[side]
  return { x: rect.x + (normal.x + 1) * rect.width / 2, y: rect.y + (normal.y + 1) * rect.height / 2 }
}

function midpoint(a: CanvasPoint, b: CanvasPoint): CanvasPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function distance(a: CanvasPoint, b: CanvasPoint) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
}

function crosses(a: CanvasPoint, b: CanvasPoint, box: CanvasRect) {
  return Math.max(a.x, b.x) > box.x && Math.min(a.x, b.x) < box.x + box.width &&
    Math.max(a.y, b.y) > box.y && Math.min(a.y, b.y) < box.y + box.height
}

// Leave the ports along their normals. Prefer a centered segment between
// facing ports. For fixed ports also consider elbows and exterior lanes.
function orthogonalPoints(source: CanvasRect, target: CanvasRect, start: CanvasPoint, end: CanvasPoint,
  from: Side, to: Side) {
  const gap = 24
  // Fixed ports may face away from each other. A route can still turn in
  // the free strip between the boxes, even if it is narrower than a bend.
  function corridor(a: number, sizeA: number, b: number, sizeB: number) {
    if (a + sizeA < b) return (a + sizeA + b) / 2
    if (b + sizeB < a) return (b + sizeB + a) / 2
  }
  const laneX = corridor(source.x, source.width, target.x, target.width)
  const laneY = corridor(source.y, source.height, target.y, target.height)
  function exit(point: CanvasPoint, side: Side, other: CanvasPoint) {
    const dir = directions[side]
    const space = (other.x - point.x) * dir.x + (other.y - point.y) * dir.y
    const clearance = dir.x ? ((laneX ?? point.x) - point.x) * dir.x : ((laneY ?? point.y) - point.y) * dir.y
    const step = Math.min(gap, space > 0 ? space / 2 : gap, clearance > 0 ? clearance : gap)
    return { x: point.x + dir.x * step, y: point.y + dir.y * step }
  }
  const a = exit(start, from, end), b = exit(end, to, start)
  const center = midpoint(a, b)
  const viaX = (x: number) => [{ x, y: a.y }, { x, y: b.y }]
  const viaY = (y: number) => [{ x: a.x, y }, { x: b.x, y }]
  const candidates = [
    viaX(center.x), viaY(center.y), [{ x: a.x, y: b.y }], [{ x: b.x, y: a.y }],
    viaX(Math.min(source.x, target.x) - gap), viaX(Math.max(source.x + source.width, target.x + target.width) + gap),
    viaY(Math.min(source.y, target.y) - gap), viaY(Math.max(source.y + source.height, target.y + target.height) + gap)
  ]
  if (laneX !== undefined) candidates.push(viaX(laneX))
  if (laneY !== undefined) candidates.push(viaY(laneY))
  let best: CanvasPoint[] = [], score = Infinity
  for (const corners of candidates) {
    const points = [start]
    let cost = 0
    for (const next of [a, ...corners, b, end]) {
      const prev = points.at(-1)!, before = points.at(-2)
      if (!distance(prev, next)) continue
      if (before && ((before.x === prev.x && prev.x === next.x) || (before.y === prev.y && prev.y === next.y))) {
        if (distance(before, next) < Math.max(distance(before, prev), distance(prev, next))) cost += 1e6
        else points.pop()
      }
      if (crosses(prev, next, source) || crosses(prev, next, target)) cost += 1e6
      cost += distance(prev, next)
      points.push(next)
    }
    cost += points.length * 16
    if (cost < score) { score = cost; best = points }
  }
  return best
}

function roundedPath(points: CanvasPoint[]) {
  const start = points[0]!, end = points.at(-1)!
  let path = `M ${start.x} ${start.y}`
  let middle = Math.floor((points.length - 1) / 2)
  if (points.length % 2 && distance(points[middle - 1]!, points[middle]!) > distance(points[middle]!, points[middle + 1]!)) middle--
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!, p = points[i]!, next = points[i + 1]!
    const r = Math.min(8, distance(prev, p) / 2, distance(p, next) / 2)
    const toward = (b: CanvasPoint) => ({ x: p.x + Math.sign(b.x - p.x) * r, y: p.y + Math.sign(b.y - p.y) * r })
    const a = toward(prev), b = toward(next)
    path += ` L ${a.x} ${a.y} Q ${p.x} ${p.y} ${b.x} ${b.y}`
  }
  return { path: path + ` L ${end.x} ${end.y}`, label: midpoint(points[middle]!, points[middle + 1]!) }
}

/** Geometry is shared by the live edge, selection toolbar and both export formats. */
export function computeSmartAnchorPath(source: CanvasRect, target: CanvasRect,
  sourceAnchor: CanvasAnchor = 'auto', targetAnchor: CanvasAnchor = 'auto', route: CanvasRoute = 'curve') {
  const a = rectCenter(source), b = rectCenter(target)
  const dx = b.x - a.x, dy = b.y - a.y
  const horizontal = Math.abs(dx) - (source.width + target.width) / 2 >=
    Math.abs(dy) - (source.height + target.height) / 2
  const from: Side = sourceAnchor !== 'auto' ? sourceAnchor : horizontal
    ? dx >= 0 ? 'right' : 'left' : dy >= 0 ? 'bottom' : 'top'
  const to: Side = targetAnchor !== 'auto' ? targetAnchor : horizontal
    ? dx >= 0 ? 'left' : 'right' : dy >= 0 ? 'top' : 'bottom'
  const start = anchorPoint(source, from), end = anchorPoint(target, to)
  if (route === 'straight') {
    const path = `M ${start.x} ${start.y} L ${end.x} ${end.y}`
    return { path, start, end, label: midpoint(start, end), from, to, controls: [] }
  }
  if (route === 'orthogonal') {
    const points = orthogonalPoints(source, target, start, end, from, to)
    return { ...roundedPath(points), start, end, from, to, controls: points.slice(1, -1) }
  }
  const bend = Math.max(22, Math.min(240, Math.hypot(end.x - start.x, end.y - start.y) * 0.46))
  const c1 = { x: start.x + directions[from].x * bend, y: start.y + directions[from].y * bend }
  const c2 = { x: end.x + directions[to].x * bend, y: end.y + directions[to].y * bend }
  const label = { x: (start.x + 3 * c1.x + 3 * c2.x + end.x) / 8,
    y: (start.y + 3 * c1.y + 3 * c2.y + end.y) / 8 }
  const path = `M ${start.x} ${start.y} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end.x} ${end.y}`
  return { path, start, end, label, from, to, controls: [c1, c2] }
}

function segmentDistanceSquared(p: CanvasPoint, a: CanvasPoint, b: CanvasPoint) {
  const dx = b.x - a.x, dy = b.y - a.y
  const denominator = dx * dx + dy * dy
  const fraction = denominator ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / denominator : 0
  const t = Math.min(1, Math.max(0, fraction))
  return (p.x - a.x - dx * t) ** 2 + (p.y - a.y - dy * t) ** 2
}

/** Iterative Ramer–Douglas–Peucker. Never recurse on a long pen stroke. */
export function simplifyStrokePoints(points: readonly CanvasPoint[], tolerance = 1): CanvasPoint[] {
  const last = points.length - 1
  if (last < 2) return points.slice()
  const keep = new Uint8Array(points.length)
  keep[0] = keep[last] = 1
  const stack = [0, last]
  while (stack.length) {
    const end = stack.pop()!, start = stack.pop()!
    let max = tolerance ** 2, pivot = start
    for (let i = start + 1; i < end; i++) {
      const distance = segmentDistanceSquared(points[i]!, points[start]!, points[end]!)
      if (distance > max) { max = distance; pivot = i }
    }
    if (pivot !== start) {
      keep[pivot] = 1
      stack.push(start, pivot, pivot, end)
    }
  }
  return points.filter((_, i) => keep[i])
}

export function smoothStrokePath(points: readonly CanvasPoint[]) {
  const start = points[0], end = points.at(-1)
  if (!start || !end) return ''
  let path = `M ${start.x} ${start.y}`
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!, next = points[i + 1]!
    path += ` Q ${p.x} ${p.y} ${(p.x + next.x) / 2} ${(p.y + next.y) / 2}`
  }
  return path + ` L ${end.x} ${end.y}`
}
