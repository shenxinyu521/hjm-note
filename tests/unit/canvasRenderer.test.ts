import { afterEach, describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import {
  canvasToScreen, screenToCanvas, type CanvasApi, type CanvasDetail, type CanvasGraph, type CanvasNode,
  type CanvasPoint, type CanvasRect, type CanvasViewport, type SaveCanvasGraphInput
} from '../../src/shared/contracts/canvas'
import { uuidv7 } from '../../src/shared/ids'

// Exercise the web project's actual command stack without including DOM code in tsconfig.node.
interface History {
  current: CanvasGraph
  canUndo: boolean
  canRedo: boolean
  commit(graph: CanvasGraph): boolean
  undo(): boolean
  redo(): boolean
}
interface Session {
  rename(title: string): void
  draftText(id: string, text: string, immediate?: boolean): void
  finishText(id: string, text?: string): void
  snapshot(): { detail: CanvasDetail; saving: boolean; error?: string; canUndo: boolean; canRedo: boolean }
  subscribe(handler: () => void): () => void
  load(): Promise<void>
  commit(graph: CanvasGraph): void
  undo(): void
  redo(): void
  setViewport(view: CanvasViewport): void
  flush(): Promise<boolean>
}
const { CanvasHistory, CanvasSession } = await vi.importActual<{
  CanvasHistory: new (initial: CanvasGraph, limit?: number) => History
  CanvasSession: new (api: Pick<CanvasApi, 'get' | 'saveGraph'> & Partial<Pick<CanvasApi, 'update'>>, id: string) => Session
}>('../../src/renderer/features/canvas/session')

type Size = Pick<CanvasRect, 'width' | 'height'>
interface Port { id: string; side: string }
const model = await vi.importActual<{
  makeNode(canvasId: string, kind: CanvasNode['kind'], center: CanvasPoint, nodes: CanvasNode[]): CanvasNode
  placeInView(node: CanvasNode, graph: CanvasGraph, view: CanvasViewport, size: Size): CanvasNode
  makeEdge(canvasId: string, a: Port, b: Port): CanvasGraph['edges'][number]
  makeStroke(canvasId: string, nodes: CanvasNode[], points: CanvasPoint[], zoom: number): CanvasNode
  resizeBounds(bounds: CanvasRect, corner: string, delta: CanvasPoint, min: Size, lock: boolean): CanvasRect
  between(a: CanvasPoint, b: CanvasPoint): CanvasRect
  minimumSize(kind: CanvasNode['kind']): Size
  movingIds(nodes: CanvasNode[], ids: string[]): Set<string>
  translate(nodes: CanvasNode[], ids: Set<string>, delta: CanvasPoint): CanvasNode[]
  duplicate(graph: CanvasGraph, ids: string[], offset: number): { ids: string[]; graph: CanvasGraph }
  removeSelection(graph: CanvasGraph, selection: { ids: string[]; edge?: string }): CanvasGraph
  reorder(nodes: CanvasNode[], ids: string[], front: boolean): CanvasNode[]
  magneticTarget(nodes: CanvasNode[], point: CanvasPoint, exclude: string, radius: number): Port | null
  fitViewport(nodes: CanvasNode[], size: Size): CanvasViewport
  overview(nodes: CanvasNode[], view: CanvasViewport, size: Size, mini: Size): { visible: CanvasRect; transform: CanvasViewport }
}>('../../src/renderer/features/canvas/model')

const origin = { x: 0, y: 0 }
const view = { ...origin, zoom: 1 }
function example(): CanvasDetail {
  const id = uuidv7()
  const frame = model.makeNode(id, 'frame', origin, [])
  const note = model.makeNode(id, 'sticky', { x: -32, y: 40 }, [frame])
  const shape = model.makeNode(id, 'shape', { x: 650, y: 0 }, [frame, note])
  const link = model.makeEdge(id, { id: note.id, side: 'auto' }, { id: shape.id, side: 'left' })
  return {
    canvas: { id, revision: 1, createdAt: 1, updatedAt: 1, deletedAt: null, parentId: null,
      icon: null, title: '白板', viewport: view, nodeCount: 3 },
    nodes: [frame, note, shape], edges: [link]
  }
}

describe('canvas command stack', () => {
  const empty: CanvasGraph = { nodes: [], edges: [] }

  it('undoes and redoes a complete graph as one command, including dependent edges', () => {
    const detail = example()
    const history = new CanvasHistory(detail)
    expect(history.undo()).toBe(false)
    expect(history.commit(detail)).toBe(false)
    const removed = model.removeSelection(detail, { ids: [detail.nodes[1]!.id] })
    expect(history.commit(removed)).toBe(true)
    expect(history.current.edges).toHaveLength(0)
    expect(history.canUndo).toBe(true)
    expect(history.undo()).toBe(true)
    expect(history.current).toBe(detail)
    expect(history.canRedo).toBe(true)
    expect(history.redo()).toBe(true)
    expect(history.current).toBe(removed)
    expect(history.redo()).toBe(false)
  })

  it('bounds memory, drops the redo branch after a new edit and never clones stroke data', () => {
    const history = new CanvasHistory(empty, 2)
    const first = example(), second = example()
    history.commit(first)
    history.commit(second)
    history.commit(empty)
    history.undo()
    history.undo()
    expect(history.current.nodes).toBe(first.nodes)
    expect(history.canUndo).toBe(false)
    history.commit(empty)
    expect(history.canRedo).toBe(false)
  })
})

function saved(detail: CanvasDetail, input: SaveCanvasGraphInput): CanvasDetail {
  return { nodes: input.nodes, edges: input.edges, canvas: { ...detail.canvas, nodeCount: input.nodes.length,
    viewport: input.viewport ?? view, revision: input.expectedRevision! + 1 } }
}

describe('optimistic canvas persistence', () => {
  afterEach(() => { vi.useRealTimers() })

  it('never lets a late load replace a newer board and reports unavailable sources', async () => {
    const detail = example()
    const stale = Promise.withResolvers<CanvasDetail | null>()
    const get = vi.fn<CanvasApi['get']>().mockReturnValueOnce(stale.promise).mockResolvedValueOnce(detail)
      .mockResolvedValueOnce(null)
    const session = new CanvasSession({ get, saveGraph: vi.fn() }, detail.canvas.id)
    const older = session.load()
    await session.load()
    stale.resolve(null)
    await older
    expect(session.snapshot().detail).toBe(detail)
    expect(session.snapshot().error).toBeUndefined()
    const missing = new CanvasSession({ get, saveGraph: vi.fn() }, detail.canvas.id)
    await missing.load()
    expect(missing.snapshot().error).toMatch(/不存在/)
  })

  it('coalesces wheel gestures and persists camera changes without undoing them with a graph edit', async () => {
    vi.useFakeTimers()
    const detail = example()
    const saveGraph = vi.fn(async (input: SaveCanvasGraphInput) => saved(detail, input))
    const session = new CanvasSession({ get: async () => detail, saveGraph }, detail.canvas.id)
    await session.load()
    const observe = vi.fn(), stop = session.subscribe(observe)
    for (let x = 1; x <= 50; x++) session.setViewport({ x, y: -5, zoom: 1.25 })
    expect(session.snapshot().canUndo).toBe(false)
    await vi.advanceTimersByTimeAsync(259)
    expect(saveGraph).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(saveGraph).toHaveBeenCalledTimes(1)
    expect(saveGraph.mock.calls[0]?.[0].viewport).toEqual({ x: 50, y: -5, zoom: 1.25 })
    session.commit({ nodes: [], edges: [] })
    expect(session.snapshot().detail.nodes).toHaveLength(0)
    session.undo()
    expect(session.snapshot().detail.nodes).toEqual(detail.nodes)
    expect(session.snapshot().detail.canvas.viewport).toEqual({ x: 50, y: -5, zoom: 1.25 })
    session.redo()
    await session.flush()
    expect(saveGraph).toHaveBeenCalledTimes(2)
    expect(saveGraph.mock.calls[1]?.[0]).toMatchObject({ nodes: [], edges: [], expectedRevision: 2 })
    expect(session.snapshot().saving).toBe(false)
    expect(observe).toHaveBeenCalled()
    stop()
    observe.mockClear()
    session.undo()
    await session.flush()
    expect(observe).not.toHaveBeenCalled()
  })

  it('serializes saves, keeps the newest edits visible while IPC is in flight, and flushes before close', async () => {
    const detail = example()
    const first = Promise.withResolvers<CanvasDetail>()
    const saveGraph = vi.fn<CanvasApi['saveGraph']>().mockReturnValueOnce(first.promise)
      .mockImplementation(async input => saved(detail, input))
    const session = new CanvasSession({ get: async () => detail, saveGraph }, detail.canvas.id)
    await session.load()
    session.commit({ nodes: [], edges: [] })
    const pending = session.flush()
    session.undo()
    session.setViewport({ x: -88, y: 4, zoom: 0.5 })
    expect(session.flush()).toBe(pending)
    expect(saveGraph).toHaveBeenCalledTimes(1)
    expect(session.snapshot().detail.nodes).toEqual(detail.nodes)
    first.resolve(saved(detail, saveGraph.mock.calls[0]![0]))
    expect(await pending).toBe(true)
    expect(saveGraph).toHaveBeenCalledTimes(2)
    expect(saveGraph.mock.calls[1]![0]).toMatchObject({
      nodes: detail.nodes, edges: detail.edges, viewport: { x: -88, y: 4, zoom: 0.5 }, expectedRevision: 2
    })
    expect(session.snapshot().detail.canvas.revision).toBe(3)
  })

  it('serializes optimistic renames and graph edits against the last acknowledged revision', async () => {
    const detail = example()
    const pending = Promise.withResolvers<CanvasDetail>()
    const renamed = (title: string, revision: number) => ({ ...detail, canvas: { ...detail.canvas, title, revision } })
    const update = vi.fn<CanvasApi['update']>().mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(renamed('终稿', 3))
    const saveGraph = vi.fn<CanvasApi['saveGraph']>().mockImplementation(async input => saved(renamed('终稿', 3), input))
    const session = new CanvasSession({ get: async () => detail, saveGraph, update }, detail.canvas.id)
    await session.load()
    session.rename('第一版')
    const writing = session.flush()
    session.rename('第二版')
    session.commit({ nodes: [], edges: [] })
    session.rename('终稿')
    session.setViewport({ x: 23, y: 60, zoom: 1.25 })
    expect(session.snapshot().detail.canvas.title).toBe('终稿')
    expect(session.flush()).toBe(writing)
    expect(saveGraph).not.toHaveBeenCalled()
    pending.resolve(renamed('第一版', 2))
    expect(await writing).toBe(true)
    expect(update.mock.calls.map(([, patch]) => patch.title)).toEqual(['第一版', '终稿'])
    expect(saveGraph).toHaveBeenCalledExactlyOnceWith({
      canvasId: detail.canvas.id, expectedRevision: 3, nodes: [], edges: [], viewport: { x: 23, y: 60, zoom: 1.25 }
    })
    expect(session.snapshot().detail.canvas).toMatchObject({ title: '终稿', revision: 4, nodeCount: 0 })
    expect(session.snapshot().saving).toBe(false)
  })

  it('retains the latest title on failed IPC and retries without rewriting the graph or undo stack', async () => {
    const detail = example()
    const pending = Promise.withResolvers<CanvasDetail>()
    const update = vi.fn<CanvasApi['update']>().mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...detail, canvas: { ...detail.canvas, title: '', revision: 2 } })
    const saveGraph = vi.fn<CanvasApi['saveGraph']>()
    const session = new CanvasSession({ get: async () => detail, saveGraph, update }, detail.canvas.id)
    await session.load()
    session.rename('草稿')
    const writing = session.flush()
    session.rename('')
    pending.reject(new Error('磁盘已满'))
    expect(await writing).toBe(false)
    expect(session.snapshot()).toMatchObject({ saving: false, error: '磁盘已满', detail: { canvas: { title: '' } } })
    expect(await session.flush()).toBe(true)
    expect(update).toHaveBeenLastCalledWith(detail.canvas.id, { title: '' })
    expect(session.snapshot()).toMatchObject({ saving: false, error: undefined, canUndo: false })
    expect(saveGraph).not.toHaveBeenCalled()
  })

  it('flushes typing before an unmount with no blur, keeping the whole edit in one undo step', async () => {
    const detail = example(), id = detail.nodes[1]!.id
    const saveGraph = vi.fn(async (input: SaveCanvasGraphInput) => saved(detail, input))
    const session = new CanvasSession({ get: async () => detail, saveGraph }, detail.canvas.id)
    await session.load()
    session.draftText(id, '输入')
    session.draftText(id, '输入中的便签')
    await session.flush()
    expect(saveGraph.mock.calls[0]?.[0].nodes[1]?.data.text).toBe('输入中的便签')
    expect(session.snapshot().canUndo).toBe(false)
    session.finishText(id, '输入中的便签')
    session.undo()
    expect(session.snapshot().detail.nodes[1]?.data.text).toBe('')
    expect(session.snapshot().canUndo).toBe(false)
    await session.flush()
    expect(saveGraph.mock.calls.at(-1)?.[0].nodes[1]?.data.text).toBe('')
  })

  it('restores the old connector label after cancelling an autosaved edit', async () => {
    const detail = example(), id = detail.edges[0]!.id
    const saveGraph = vi.fn(async (input: SaveCanvasGraphInput) => saved(detail, input))
    const session = new CanvasSession({ get: async () => detail, saveGraph }, detail.canvas.id)
    await session.load()
    session.draftText(id, '临时标签', true)
    await session.flush()
    expect(saveGraph.mock.calls[0]?.[0].edges[0]?.label).toBe('临时标签')
    session.finishText(id)
    await session.flush()
    expect(saveGraph.mock.calls[1]?.[0].edges[0]?.label).toBeNull()
    expect(session.snapshot().canUndo).toBe(false)
  })

  it('keeps an unsaved draft on a failed write and retries the latest snapshot', async () => {
    const detail = example()
    const saveGraph = vi.fn<CanvasApi['saveGraph']>().mockRejectedValueOnce(new Error('磁盘空间不足'))
      .mockImplementation(async input => saved(detail, input))
    const get = vi.fn(async () => detail)
    const session = new CanvasSession({ get, saveGraph }, detail.canvas.id)
    await session.load()
    session.commit({ nodes: [], edges: [] })
    expect(await session.flush()).toBe(false)
    expect(session.snapshot()).toMatchObject({ saving: false, error: '磁盘空间不足', detail: { nodes: [] } })
    await session.load()
    expect(get).toHaveBeenCalledTimes(1)
    session.undo()
    expect(await session.flush()).toBe(true)
    expect(saveGraph.mock.calls[1]![0].edges).toEqual(detail.edges)
    expect(session.snapshot().error).toBeUndefined()
  })
})
describe('whiteboard editing operations', () => {
  it('moves each child once, freezes membership during the drag, and leaves unrelated nodes untouched', () => {
    const { nodes } = example()
    const [frame, note, other] = nodes
    const ids = model.movingIds(nodes, [frame!.id, note!.id])
    const moved = model.translate(nodes, ids, { x: 650, y: -120 })
    expect(moved[0]!.x - frame!.x).toBe(650)
    expect(moved[1]!.x - note!.x).toBe(650)
    expect(moved[1]!.y - note!.y).toBe(-120)
    expect(moved[2]).toBe(other)
    expect(model.translate(moved, ids, { x: 50, y: 0 })[2]).toBe(other)
  })

  it('duplicates a group with fresh stable IDs, rewires internal edges only and preserves the original', () => {
    const graph = example()
    const [frame, note, other] = graph.nodes
    const within = model.makeEdge(graph.canvas.id, { id: frame!.id, side: 'top' }, { id: note!.id, side: 'auto' })
    graph.edges.push(within)
    const { graph: next, ids } = model.duplicate(graph, [frame!.id], 20)
    expect(next.nodes).toHaveLength(5)
    expect(ids).toEqual([next.nodes[3]!.id])
    expect(new Set(next.nodes.map(node => node.id)).size).toBe(5)
    expect(next.nodes[4]?.x).toBe(note!.x + 20)
    expect(next.edges).toHaveLength(3)
    expect(next.edges[2]?.id).not.toBe(within.id)
    expect(next.edges[2]).toMatchObject({ sourceNodeId: next.nodes[3]?.id, targetNodeId: next.nodes[4]?.id })
    const reordered = model.reorder(next.nodes, [note!.id, frame!.id], true)
    expect(reordered.slice(-2).map(n => n.id)).toEqual([frame!.id, note!.id])
    expect(model.reorder(reordered, [other!.id], false)[0]?.id).toBe(other!.id)
    expect(model.removeSelection(next, { ids: [], edge: within.id }).edges).toHaveLength(2)
    expect(graph.nodes).toHaveLength(3)
  })

  it('resizes about the opposite corner, enforces minimums and locks proportions', () => {
    const bounds = { x: 30, y: 20, width: 100, height: 50 }
    const min = model.minimumSize('shape')
    expect(model.resizeBounds(bounds, 'nw', { x: -50, y: 0 }, min, true))
      .toEqual({ x: -20, y: -5, width: 150, height: 75 })
    expect(model.resizeBounds(bounds, 'se', { x: -200, y: -80 }, min, false)).toEqual({ x: 30, y: 20, ...min })
    expect(model.resizeBounds(bounds, 'ne', { x: 10, y: -15 }, min, false))
      .toEqual({ x: 30, y: 5, width: 110, height: 65 })
    expect(model.between({ x: 40, y: -80 }, { x: 32, y: 10 })).toEqual({ x: 32, y: -80, width: 8, height: 90 })
  })

  it('snaps to nearby ports, prefers a child over the containing frame, and ignores the source', () => {
    const { nodes } = example()
    const [frame, note, other] = nodes
    expect(model.magneticTarget(nodes, { x: note!.x + note!.width + 3, y: 40 }, other!.id, 8))
      .toEqual({ id: note!.id, side: 'right' })
    expect(model.magneticTarget(nodes, origin, other!.id, 8)).toEqual({ id: note!.id, side: 'auto' })
    expect(model.magneticTarget(nodes, origin, note!.id, 8)).toEqual({ id: frame!.id, side: 'auto' })
    expect(model.magneticTarget(nodes, { x: 650, y: 0 }, other!.id, 8)).toBeNull()
  })

  it('places new references near the centre without covering an existing node at non-unit zoom', () => {
    const id = uuidv7()
    const camera = { x: 300, y: 100, zoom: 0.8 }
    const center = screenToCanvas({ x: 500, y: 400 }, camera)
    const shape = model.makeNode(id, 'shape', center, [])
    const card = model.makeNode(id, 'document_card', center, [shape])
    const size = { width: 1000, height: 800 }
    expect(model.placeInView(card, { nodes: [], edges: [] }, camera, size)).toEqual(card)
    const placed = model.placeInView(card, { nodes: [shape], edges: [] }, camera, size)
    expect(placed.x + placed.width < shape.x || placed.x > shape.x + shape.width ||
      placed.y + placed.height < shape.y || placed.y > shape.y + shape.height).toBe(true)
    expect(placed.id).toBe(card.id)
  })

  it('stores normalized stroke coordinates including degenerate single-point taps', () => {
    const line = model.makeStroke(uuidv7(), [], [origin, { x: 7, y: 10 }, { x: 10, y: 0 }], 1)
    expect(line).toMatchObject({ width: 10, height: 10, data: {
      points: [origin, { x: 0.7, y: 1 }, { x: 1, y: 0 }]
    } })
    const tap = model.makeStroke(uuidv7(), [], [origin], 0.2)
    expect(tap.data.points).toEqual([{ x: 0.5, y: 0.5 }])
    expect(tap.width).toBeGreaterThan(0)
  })

  it('keeps the overview invertible and fits all content above the dock at split-pane width', () => {
    const size = { width: 820, height: 600 }, map = { width: 164, height: 96 }
    const { nodes } = example()
    const viewport = model.fitViewport(nodes, size)
    expect(model.fitViewport([], size)).toEqual(view)
    for (const node of nodes) {
      expect(canvasToScreen(node, viewport).x).toBeGreaterThan(0)
      expect(canvasToScreen({ x: node.x + node.width, y: node.y + node.height }, viewport).y).toBeLessThan(size.height - 220)
    }
    const shifted = { x: 550, y: 700, zoom: 2 }
    const { visible, transform } = model.overview(nodes, shifted, size, map)
    expect(visible).toEqual({ x: -275, y: -350, width: 410, height: 300 })
    for (const item of [...nodes, visible]) {
      const point = canvasToScreen(item, transform)
      expect(point.x).toBeGreaterThanOrEqual(7.99)
      expect(point.y).toBeGreaterThanOrEqual(7.99)
      expect(screenToCanvas(point, transform).x).toBeCloseTo(item.x)
    }
  })
})

// The shared shell is frozen for this track, so build its real public entry explicitly.
it('bundles the canvas renderer, editor integration and theme styles without an app entry', async () => {
  const result = await build({
    configFile: false, plugins: [react()], logLevel: 'silent',
    build: {
      write: false, minify: false, lib: {
        entry: 'src/renderer/features/canvas/index.ts', formats: ['es'], fileName: 'canvas'
      }
    }
  })
  const files = (Array.isArray(result) ? result : [result]).flatMap(item => 'output' in item ? item.output : [])
  const entry = files.find(item => item.type === 'chunk' && item.isEntry)
  expect(entry?.type === 'chunk' && entry.exports).toEqual(expect.arrayContaining(['CanvasWorkspace', 'CanvasHistory', 'CanvasSession']))
  const css = files.find(item => item.type === 'asset' && item.fileName.endsWith('.css'))
  expect(css?.type === 'asset' && css.source).toContain('.cv-board')
}, 30_000)
