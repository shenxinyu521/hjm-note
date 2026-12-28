import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import {
  computeBoundingBox, computeSnapGuides, rectCenter, screenToCanvas, smoothStrokePath, type CanvasGraph,
  type CanvasNode, type CanvasPoint, type CanvasRect, type CanvasViewport, type SnapGuide
} from '../../../shared/contracts/canvas'
import type { Camera } from './camera'
import type { CanvasSession } from './session'
import {
  between, intersects, magneticTarget, makeEdge, makeNode, makeStroke, minimumSize, movingIds, none, resizeBounds,
  translate, type Corner, type InsertTool, type Port, type Selection, type Tool
} from './model'

interface Props {
  stage: RefObject<HTMLDivElement | null>
  session: CanvasSession
  camera: Camera
  tool: Tool
  selection: Selection
  select: (value: Selection) => void
  activate: (tool: Tool) => void
  edit: (id: string) => void
}

export interface Wire { source: Port; target: Port | null; cursor: CanvasPoint }
interface Preview {
  nodes?: CanvasNode[]
  guides?: SnapGuide[]
  marquee?: CanvasRect
  selected?: string[]
  draft?: CanvasRect
  stroke?: string
  wire?: Wire
}
type Gesture =
  | { kind: 'pan' }
  | { kind: 'move'; ids: Set<string>; bounds: CanvasRect; others: CanvasNode[] }
  | { kind: 'resize'; node: CanvasNode; corner: Corner }
  | { kind: 'insert'; tool: InsertTool }
  | { kind: 'marquee'; base: string[] }
  | { kind: 'pen'; points: CanvasPoint[] }
  | { kind: 'connect'; source: Port; continuing: boolean }

interface Drag {
  pointerId: number
  capture: Element
  start: CanvasPoint
  view: CanvasViewport
  graph: CanvasGraph
  gesture: Gesture
}

function sample(drag: Drag, point: CanvasPoint, shift: boolean, alt: boolean): Preview {
  const { gesture, graph, start, view } = drag
  const delta = { x: point.x - start.x, y: point.y - start.y }
  switch (gesture.kind) {
    case 'move': {
      if (!alt && (delta.x || delta.y)) {
        const bounds = { ...gesture.bounds, x: gesture.bounds.x + delta.x, y: gesture.bounds.y + delta.y }
        const snap = computeSnapGuides(bounds, gesture.others, 5 / view.zoom)
        delta.x += snap.dx
        delta.y += snap.dy
        return { nodes: translate(graph.nodes, gesture.ids, delta), guides: snap.guides }
      }
      return { nodes: translate(graph.nodes, gesture.ids, delta) }
    }
    case 'resize': {
      const { node, corner } = gesture
      const bounds = resizeBounds(node, corner, delta, minimumSize(node.kind), shift || (node.kind === 'image' && !alt))
      return { nodes: graph.nodes.map(item => item.id === node.id ? { ...node, ...bounds } : item) }
    }
    case 'insert': {
      const draft = between(start, point)
      const min = minimumSize(gesture.tool)
      const width = Math.max(min.width, draft.width)
      const height = Math.max(min.height, shift ? width : draft.height)
      return { draft: { x: point.x < start.x ? start.x - width : start.x,
        y: point.y < start.y ? start.y - height : start.y, width, height } }
    }
    case 'marquee': {
      const marquee = between(start, point)
      const ids = new Set(gesture.base)
      for (const node of graph.nodes) {
        // A marquee within a frame should select its contents, not the parent.
        if (node.kind === 'frame' && (marquee.x > node.x || marquee.y > node.y ||
          marquee.x + marquee.width < node.x + node.width || marquee.y + marquee.height < node.y + node.height)) continue
        if (intersects(node, marquee)) ids.add(node.id)
      }
      return { marquee, selected: [...ids] }
    }
    case 'pen': return { stroke: smoothStrokePath(gesture.points) }
    case 'connect': return { wire: { source: gesture.source, cursor: point,
      target: magneticTarget(graph.nodes, point, gesture.source.id, 16 / view.zoom) } }
    case 'pan': return {}
  }
}

export function useGestures({ stage, session, camera, tool, selection, select, activate, edit }: Props) {
  const drag = useRef<Drag | null>(null)
  const frame = useRef(0)
  const [preview, setPreview] = useState<Preview>({})
  const [action, setAction] = useState<Gesture['kind']>()
  const [space, setSpace] = useState(false)
  const [source, setSource] = useState<Port | null>(null)

  function reset() {
    cancelAnimationFrame(frame.current)
    const active = drag.current
    drag.current = null
    if (active?.capture.hasPointerCapture(active.pointerId)) active.capture.releasePointerCapture(active.pointerId)
    setAction(undefined)
    setPreview({})
    setSource(null)
  }

  useEffect(() => {
    const keyUp = (e: KeyboardEvent) => { if (e.code === 'Space') setSpace(false) }
    const blur = () => { setSpace(false); reset() }
    window.addEventListener('keyup', keyUp)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keyup', keyUp)
      window.removeEventListener('blur', blur)
      cancelAnimationFrame(frame.current)
    }
  }, [])

  function at(event: { clientX: number; clientY: number }, view = camera.view) {
    const bounds = stage.current!.getBoundingClientRect()
    return screenToCanvas({ x: event.clientX - bounds.left, y: event.clientY - bounds.top }, view)
  }

  function down(event: PointerEvent<HTMLDivElement>) {
    if (drag.current || event.button > 1 || !(event.target instanceof Element)) return
    const target = event.target
    if (target.closest('[data-cv-input]')) return
    event.preventDefault()
    stage.current!.focus({ preventScroll: true })
    camera.stop()
    const start = at(event)
    const element = target.closest<HTMLElement>('[data-cv-node]')
    const edge = target.closest<HTMLElement>('[data-cv-edge]')?.dataset.cvEdge
    const corner = target.closest<HTMLElement>('[data-cv-corner]')?.dataset.cvCorner as Corner | undefined
    const port = target.closest<HTMLElement>('[data-cv-port]')?.dataset.cvPort as Port['side'] | undefined
    const graph = session.snapshot().detail!
    const node = graph.nodes.find(item => item.id === element?.dataset.cvNode)
    const capture = element ?? target.closest('[data-cv-edge]') ?? stage.current!
    const begin = (gesture: Gesture) => {
      capture.setPointerCapture(event.pointerId)
      drag.current = { pointerId: event.pointerId, capture, view: camera.view, gesture, start, graph }
      setAction(gesture.kind)
    }

    if (space || tool === 'hand' || event.button === 1) return begin({ kind: 'pan' })
    if (tool === 'pen') {
      select(none)
      return begin({ kind: 'pen', points: [start] })
    }
    if (tool === 'sticky' || tool === 'shape' || tool === 'frame' || tool === 'text') {
      select(none)
      return begin({ kind: 'insert', tool })
    }
    if (tool === 'connect' || port) {
      const from = source ?? (node ? { id: node.id, side: port ?? 'auto' } : null)
      if (!from) { reset(); return }
      select({ ids: [from.id] })
      begin({ kind: 'connect', source: from, continuing: !!source })
      setPreview({ wire: { source: from, cursor: start, target: null } })
      return
    }
    if (edge) { select({ ids: [], edge }); return }
    if (!node) {
      const base = event.shiftKey ? selection.ids : []
      select({ ids: base })
      return begin({ kind: 'marquee', base })
    }
    if (corner && !node.data.locked) return begin({ kind: 'resize', node, corner })
    const selected = selection.ids.includes(node.id)
    if (event.shiftKey && selected) {
      select({ ids: selection.ids.filter(id => id !== node.id) })
      return
    }
    const ids = selected ? selection.ids : event.shiftKey ? [...selection.ids, node.id] : [node.id]
    select({ ids })
    if (node.data.locked) return
    const members = movingIds(graph.nodes, ids)
    const bounds = computeBoundingBox(graph.nodes.filter(n => members.has(n.id)))!
    begin({ kind: 'move', ids: members, bounds, others: graph.nodes.filter(n => !members.has(n.id)) })
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active) {
      if (source) {
        const cursor = at(event)
        const target = magneticTarget(session.snapshot().detail!.nodes, cursor, source.id, 16 / camera.view.zoom)
        setPreview({ wire: { source, cursor, target } })
      }
      return
    }
    if (active.pointerId !== event.pointerId) return
    const { gesture, start, view } = active
    const point = at(event, view)
    if (gesture.kind === 'pan') {
      camera.set({ x: view.x + (point.x - start.x) * view.zoom, y: view.y + (point.y - start.y) * view.zoom, zoom: view.zoom })
      return
    }
    if (gesture.kind === 'pen') {
      const coalesced = event.nativeEvent.getCoalescedEvents?.()
      for (const e of coalesced?.length ? coalesced : [event]) {
        const p = at(e, view), last = gesture.points.at(-1)!
        if (Math.hypot(p.x - last.x, p.y - last.y) * view.zoom >= 1 && gesture.points.length < 49_999) {
          gesture.points.push(p)
        }
      }
    }
    const { shiftKey, altKey } = event
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => setPreview(sample(active, point, shiftKey, altKey)))
  }

  function up(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    const { gesture, start, view } = active
    const point = at(event, view)
    const moved = Math.hypot(point.x - start.x, point.y - start.y) * view.zoom > 2
    reset()
    if (gesture.kind === 'pan') return
    const next = sample(active, point, event.shiftKey, event.altKey)
    const { nodes, edges } = session.snapshot().detail!
    if (gesture.kind === 'insert' || gesture.kind === 'pen') {
      let node: CanvasNode
      if (gesture.kind === 'pen') {
        if (moved) gesture.points.push(point)
        node = makeStroke(session.id, nodes, gesture.points, view.zoom)
      } else {
        const bounds = moved ? next.draft : undefined
        node = makeNode(session.id, gesture.tool, bounds ? rectCenter(bounds) : start, nodes, { size: bounds })
      }
      session.commit({ nodes: [...nodes, node], edges })
      if (gesture.kind === 'insert') {
        activate('select')
        select({ ids: [node.id] })
        if (gesture.tool === 'sticky' || gesture.tool === 'text') edit(node.id)
      }
    } else if (gesture.kind === 'connect') {
      const to = next.wire?.target
      if (to) {
        const edge = makeEdge(session.id, gesture.source, to)
        session.commit({ nodes, edges: [...edges, edge] })
        activate('select')
        select({ ids: [], edge: edge.id })
      } else if (!moved && !gesture.continuing) {
        activate('connect')
        setSource(gesture.source)
        setPreview(next)
      }
    } else if (moved && next.selected) select({ ids: next.selected })
    else if (moved && next.nodes) {
      // A local asset upload may have finished during a drag. Preserve unrelated additions.
      const changed = new Map(next.nodes.filter((item, i) => item !== active.graph.nodes[i]).map(item => [item.id, item]))
      if (changed.size) session.commit({ nodes: nodes.map(item => item.data.locked ? item : changed.get(item.id) ?? item), edges })
    }
  }

  return {
    preview, action, source, space, setSpace, reset, arm: setSource,
    events: {
      onPointerDown: down, onPointerMove: move, onPointerUp: up,
      onPointerCancel: reset,
      onLostPointerCapture: (event: PointerEvent) => { if (drag.current?.pointerId === event.pointerId) reset() }
    }
  }
}
