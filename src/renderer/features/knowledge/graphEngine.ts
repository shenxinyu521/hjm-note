import type { GraphData, GraphNode } from '../../../shared/contracts/knowledge'
import { GraphPainter, approach, clamp, type Camera, type Scene, type Vertex } from './graphPainter'
import { startLayout } from './graphLayout'
import { defaultForces, type Forces, type Layout } from './layout'

interface Callbacks {
  open: (node: GraphNode) => void
  focus: (node?: GraphNode) => void
  zoom: (percent: number) => void
}
interface Drag {
  pointerId: number
  x: number
  y: number
  originX: number
  originY: number
  node?: Vertex
  moved: boolean
}

function tone(group: string | null) {
  let hash = 0
  for (const char of group ?? '') hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return hash
}

function vertex(info: GraphNode, slot: number, local: boolean, active: boolean): Vertex {
  const r = 34 * Math.sqrt(slot + .5)
  const angle = Math.PI * (3 - Math.sqrt(5)) * slot
  const radius = (local ? 4.6 : 5.2) + Math.min(6, Math.sqrt(info.degree) * 1.45) + (active ? 1.6 : 0)
  return {
    info, id: info.id, slot, radius, tone: tone(info.group), pinned: false,
    x: r * Math.cos(angle), y: r * Math.sin(angle), px: 0, py: 0, size: radius,
    nearby: new Set(), alpha: 1, emphasis: 0, glow: 0
  }
}

function sameGraph(before: GraphData, after: GraphData) {
  if (before === after) return true
  if (before.nodes.length !== after.nodes.length || before.edges.length !== after.edges.length) return false
  return before.nodes.every((old, i) => {
    const node = after.nodes[i]!
    return node.id === old.id && node.label === old.label && node.group === old.group &&
      node.kind === old.kind && node.degree === old.degree
  }) && before.edges.every((old, i) => {
    const edge = after.edges[i]!
    return edge.source === old.source && edge.target === old.target
  })
}

export class GraphEngine {
  private readonly scene: Scene
  private readonly painter: GraphPainter
  private readonly resize: ResizeObserver
  private readonly theme: MutationObserver
  private readonly controller = new AbortController()
  private pixelRatio?: MediaQueryList
  private dpr = 0
  private readonly densityCheck: number
  private frame = 0
  private lastPaint = 0
  private lastZoom = 0
  private autoFit = true
  private target: Camera = { x: 0, y: 0, zoom: 1 }
  private layout?: Layout
  private drag?: Drag
  private forces = defaultForces
  private pointer?: { x: number; y: number }
  private slots: Vertex[] = []
  private source?: GraphData
  private activeId?: string

  constructor(private readonly canvas: HTMLCanvasElement, local: boolean, private readonly reduced: boolean,
    private readonly callbacks: Callbacks) {
    this.scene = { width: 0, height: 0, camera: { ...this.target }, nodes: [], lines: [], local }
    this.painter = new GraphPainter(canvas.getContext('2d', { alpha: false })!)
    this.resize = new ResizeObserver(this.resizeCanvas)
    this.resize.observe(canvas)
    this.theme = new MutationObserver(() => {
      this.painter.themeChanged()
      this.invalidate()
    })
    this.theme.observe(document.documentElement, { attributeFilter: ['data-theme', 'style', 'class'] })
    this.resizeCanvas()
    const { signal } = this.controller
    window.addEventListener('resize', this.syncDensity, { signal })
    document.addEventListener('visibilitychange', this.syncDensity, { signal })
    // Chromium may change a WebContents scale without sending a resolution
    // or resize event. Check idle canvases too, without a perpetual RAF loop.
    this.densityCheck = window.setInterval(this.syncDensity, 750)
    canvas.addEventListener('pointerdown', this.down, { signal })
    canvas.addEventListener('pointermove', this.move, { signal })
    canvas.addEventListener('pointerup', this.up, { signal })
    canvas.addEventListener('pointercancel', this.up, { signal })
    canvas.addEventListener('lostpointercapture', this.up, { signal })
    canvas.addEventListener('pointerleave', () => {
      if (this.drag) return
      this.pointer = undefined
      this.highlight()
    }, { signal })
    canvas.addEventListener('wheel', this.wheel, { passive: false, signal })
    canvas.addEventListener('keydown', this.key, { signal })
    canvas.addEventListener('blur', () => { if (!this.pointer) this.highlight() }, { signal })
  }

  private syncDensity = () => {
    if (!document.hidden && this.dpr !== (window.devicePixelRatio || 1)) this.resizeCanvas()
  }

  private resizeCanvas = () => {
    const { canvas, scene } = this
    const dpr = window.devicePixelRatio || 1
    const w = canvas.clientWidth
    const h = canvas.clientHeight
    if (!w || !h || (this.dpr === dpr && scene.width === w && scene.height === h)) return
    this.dpr = dpr
    this.pixelRatio?.removeEventListener('change', this.resizeCanvas)
    this.pixelRatio = matchMedia('(resolution: ' + dpr + 'dppx)')
    this.pixelRatio.addEventListener('change', this.resizeCanvas, { once: true })
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    canvas.getContext('2d')!.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0)
    this.target.x += (w - scene.width) / 2
    this.target.y += (h - scene.height) / 2
    scene.width = w
    scene.height = h
    if (this.autoFit) this.fit()
    Object.assign(scene.camera, this.target)
    this.invalidate()
  }

  data(data: GraphData, activeId?: string) {
    // Saving text or refocusing the window must not reheat a stable graph or reset a user's pan.
    if (this.activeId === activeId && this.source && sameGraph(this.source, data)) return
    const { scene } = this
    this.source = data
    this.activeId = activeId
    this.layout?.stop()
    this.drag = undefined
    this.highlight()
    const previous = new Map(this.slots.map(node => [node.id, node]))
    this.slots = data.nodes.map((info, slot) => {
      const node = vertex(info, slot, scene.local, info.id === activeId)
      const old = previous.get(info.id)
      if (old) Object.assign(node, { x: old.x, y: old.y, pinned: old.pinned })
      return node
    })
    const byId = new Map(this.slots.map(node => [node.id, node]))
    scene.nodes = this.slots.slice().sort((a, b) => b.info.degree - a.info.degree)
    scene.active = activeId ? byId.get(activeId) : undefined
    scene.lines = []
    for (const edge of data.edges) {
      const a = byId.get(edge.source)
      const b = byId.get(edge.target)
      if (!a || !b || a === b || a.nearby.has(b)) continue
      a.nearby.add(b)
      b.nearby.add(a)
      scene.lines.push({ a, b })
    }
    this.autoFit = true
    if (!scene.nodes.length) {
      this.invalidate()
      return
    }
    let first = true
    this.layout = startLayout({
      nodes: this.slots.map(({ id, x, y, radius, pinned }) => {
        const fixed = scene.local && id === activeId
        return { id, x, y, radius, fx: pinned ? x : fixed ? 0 : null, fy: pinned ? y : fixed ? 0 : null }
      }),
      links: scene.lines.map(({ a, b }) => ({ source: a.id, target: b.id })),
      forces: this.forces, reduced: this.reduced
    }, positions => {
      for (let i = 0; i < this.slots.length; i++) {
        const node = this.slots[i]!
        if (node.pinned) continue
        node.x = positions[i * 2]!
        node.y = positions[i * 2 + 1]!
      }
      if (this.autoFit) this.fit()
      if (first) Object.assign(scene.camera, this.target)
      first = false
      this.invalidate()
    })
    this.fit()
  }

  configure(forces: Forces) {
    if (this.forces === forces) return
    this.forces = forces
    this.layout?.change({ type: 'forces', forces })
  }

  fit() {
    this.autoFit = true
    const { width, height, nodes, local } = this.scene
    if (!nodes.length || !width || !height) return
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const { x, y, radius } of nodes) {
      minX = Math.min(minX, x - radius)
      maxX = Math.max(maxX, x + radius)
      minY = Math.min(minY, y - radius)
      maxY = Math.max(maxY, y + radius)
    }
    const spanX = Math.max(width * .46, width - (local ? 54 : 160))
    const spanY = Math.max(height * .42, height - (local ? 58 : 180))
    const zoom = Math.min(spanX / (maxX - minX), spanY / (maxY - minY), local ? .97 : 1.65)
    this.target = { zoom, x: (width - zoom * (minX + maxX)) / 2,
      y: (height - zoom * (minY + maxY)) / 2 - (local ? 6 : 4) }
    this.invalidate()
  }

  zoom(factor: number, x = this.scene.width / 2, y = this.scene.height / 2) {
    this.autoFit = false
    const current = this.target
    const zoom = clamp(current.zoom * factor, Math.min(current.zoom, .04), 7)
    const ratio = zoom / current.zoom
    this.target = { zoom, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio }
    this.invalidate()
  }

  private invalidate() {
    if (!this.frame) this.frame = requestAnimationFrame(this.paint)
  }

  private paint = (now: number) => {
    this.syncDensity()
    this.frame = 0
    const dt = Math.min(34, Math.max(1, now - this.lastPaint))
    this.lastPaint = now
    const fraction = this.reduced ? 1 : 1 - Math.exp(-dt / 66)
    const { scene, target } = this
    const camera = scene.camera
    camera.zoom = approach(camera.zoom, target.zoom, fraction)
    camera.x = approach(camera.x, target.x, fraction)
    camera.y = approach(camera.y, target.y, fraction)
    const percent = Math.round(camera.zoom * 100)
    if (this.lastZoom !== percent) {
      this.lastZoom = percent
      this.callbacks.zoom(percent)
    }
    const moving = this.painter.paint(scene, fraction)
    if (this.pointer && !this.drag) this.highlight(this.at(this.pointer.x, this.pointer.y))
    if (moving || camera.zoom !== target.zoom || camera.x !== target.x || camera.y !== target.y) this.invalidate()
  }

  private at(x: number, y: number) {
    let nearest: Vertex | undefined
    let distance = Infinity
    for (const node of this.slots) {
      const d = (x - node.px) ** 2 + (y - node.py) ** 2
      if (d < distance && d <= (node.size + 6) ** 2) {
        distance = d
        nearest = node
      }
    }
    return nearest
  }

  private highlight(node?: Vertex) {
    if (this.scene.focus === node) return
    this.scene.focus = node
    this.callbacks.focus(node?.info)
    this.canvas.style.cursor = node ? 'pointer' : 'grab'
    this.invalidate()
  }

  private wheel = (event: WheelEvent) => {
    event.preventDefault()
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1)
    this.zoom(Math.exp(-clamp(delta, -200, 200) * (event.ctrlKey ? .009 : .002)), event.offsetX, event.offsetY)
  }

  private down = (event: PointerEvent) => {
    if (event.button !== 0 || this.drag) return
    const { offsetX: x, offsetY: y, pointerId } = event
    const node = this.at(x, y)
    this.canvas.setPointerCapture(pointerId)
    this.highlight(node)
    this.drag = { x, y, pointerId, node, originX: node?.x ?? this.scene.camera.x,
      originY: node?.y ?? this.scene.camera.y, moved: false }
  }

  private move = (event: PointerEvent) => {
    const { offsetX: x, offsetY: y } = event
    this.pointer = { x, y }
    const drag = this.drag
    if (!drag) {
      this.highlight(this.at(x, y))
      return
    }
    if (event.pointerId !== drag.pointerId) return
    const dx = x - drag.x
    const dy = y - drag.y
    if (!drag.moved && dx * dx + dy * dy < 16) return
    this.autoFit = false
    drag.moved = true
    this.canvas.style.cursor = 'grabbing'
    const camera = this.scene.camera
    if (drag.node) {
      const node = drag.node
      node.x = drag.originX + dx / camera.zoom
      node.y = drag.originY + dy / camera.zoom
      this.pin(node, true)
    } else {
      camera.x = drag.originX + dx
      camera.y = drag.originY + dy
    }
    this.target = { ...camera }
    this.invalidate()
  }

  private up = (event: PointerEvent) => {
    const drag = this.drag
    if (!drag || drag.pointerId !== event.pointerId) return
    this.drag = undefined
    this.canvas.style.cursor = drag.node ? 'pointer' : 'grab'
    if (event.type === 'pointerup' && !drag.moved && drag.node) {
      if (event.altKey) this.pin(drag.node, false)
      else this.callbacks.open(drag.node.info)
    }
    this.invalidate()
  }

  private pin(node: Vertex, fixed: boolean) {
    node.pinned = fixed
    this.layout?.change({ type: 'pin', index: node.slot, x: fixed ? node.x : null, y: fixed ? node.y : null })
    this.invalidate()
  }

  private key = (event: KeyboardEvent) => {
    if (event.isComposing || event.metaKey || event.ctrlKey) return
    const { nodes, active, focus, width, height } = this.scene
    const key = event.key
    if (key === '+' || key === '=') this.zoom(1.25)
    else if (key === '-') this.zoom(.8)
    else if (key === '0' || key === 'Home') this.fit()
    else if (key === 'Escape') this.highlight()
    else if (key === 'Enter' && (focus || active)) this.callbacks.open((focus ?? active)!.info)
    else if (key === ' ' && focus) this.pin(focus, !focus.pinned)
    else if (key.startsWith('Arrow') && nodes.length) {
      const dx = key === 'ArrowLeft' ? -1 : Number(key === 'ArrowRight')
      const dy = key === 'ArrowUp' ? -1 : Number(key === 'ArrowDown')
      let next = focus ? undefined : active ?? nodes[0]
      let best = Infinity
      if (focus) for (const node of nodes) {
        const x = node.px - focus.px
        const y = node.py - focus.py
        if (dx * x + dy * y <= 0) continue
        const distance = Math.hypot(x, y) + Math.abs(dx * y - dy * x)
        if (distance < best) {
          next = node
          best = distance
        }
      }
      if (next) {
        this.highlight(next)
        if (next.px < 40 || next.px > width - 40 || next.py < 60 || next.py > height - 60) {
          this.autoFit = false
          this.target.x = width / 2 - next.x * this.target.zoom
          this.target.y = height / 2 - next.y * this.target.zoom
        }
      }
    } else return
    this.pointer = undefined
    event.preventDefault()
    event.stopPropagation()
  }

  destroy() {
    this.controller.abort()
    window.clearInterval(this.densityCheck)
    this.resize.disconnect()
    this.theme.disconnect()
    this.pixelRatio?.removeEventListener('change', this.resizeCanvas)
    this.layout?.stop()
    cancelAnimationFrame(this.frame)
  }
}
