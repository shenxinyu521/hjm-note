import type { GraphNode } from '../../../shared/contracts/knowledge'
import type { Point } from './layout'
import { shortText } from './client'

export interface Vertex extends Point {
  info: GraphNode
  slot: number
  nearby: Set<Vertex>
  px: number
  py: number
  size: number
  alpha: number
  emphasis: number
  glow: number
  tone: number
  pinned: boolean
}

export interface Line { a: Vertex; b: Vertex }
export interface Camera { x: number; y: number; zoom: number }
export interface Scene {
  width: number
  height: number
  camera: Camera
  nodes: Vertex[]
  lines: Line[]
  focus?: Vertex
  active?: Vertex
  local: boolean
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function fade(value: number, start: number, end: number) {
  const t = clamp((value - start) / (end - start), 0, 1)
  return t * t * (3 - 2 * t)
}

export function approach(current: number, target: number, fraction: number) {
  return Math.abs(current - target) < .001 ? target : current + (target - current) * fraction
}

function palette(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas)
  const token = (name: string) => style.getPropertyValue('--' + name).trim()
  const accent = token('accent')
  const secondary = token('text-secondary')
  const mix = (ink: string, weight: number) => `color-mix(in oklab, ${ink} ${weight}%, ${secondary})`
  return {
    background: token('bg-canvas'), primary: token('text-primary'), secondary, accent,
    border: token('border-strong'), font: token('font-ui'),
    tones: [mix(accent, 60), secondary, mix(token('success'), 62), mix(accent, 25),
      mix(token('success'), 36), mix(token('text-primary'), 42)]
  }
}

// A compact occupancy grid in CSS pixels bounds label work even in dense clusters.
class Occupancy {
  private columns = 0
  private cells = new Uint8Array(0)

  reset(width: number, height: number) {
    this.columns = Math.ceil(width / 4)
    const size = this.columns * Math.ceil(height / 4)
    if (this.cells.length !== size) this.cells = new Uint8Array(size)
    else this.cells.fill(0)
  }

  reserve(x: number, y: number, w: number, h: number, force = false) {
    const left = Math.max(0, Math.floor(x / 4))
    const right = Math.min(this.columns, Math.ceil((x + w) / 4))
    const top = Math.max(0, Math.floor(y / 4)) * this.columns
    const bottom = Math.min(this.cells.length, Math.ceil((y + h) / 4) * this.columns)
    if (right <= left || top >= bottom) return false
    if (!force) {
      for (let row = top; row < bottom; row += this.columns) {
        for (let col = left; col < right; col++) if (this.cells[row + col]) return false
      }
    }
    for (let row = top; row < bottom; row += this.columns) this.cells.fill(1, row + left, row + right)
    return true
  }
}

const tau = Math.PI * 2
function disk(context: CanvasRenderingContext2D, node: Vertex, radius: number) {
  context.beginPath()
  context.arc(node.px, node.py, radius, 0, tau)
  context.fill()
}

export class GraphPainter {
  private colors: ReturnType<typeof palette>
  private readonly occupied = new Occupancy()
  private readonly metrics = new WeakMap<Vertex, { label: string; width: number; font: string }>()
  private dim = 1

  constructor(private readonly context: CanvasRenderingContext2D) {
    this.colors = palette(context.canvas)
  }

  themeChanged() {
    this.colors = palette(this.context.canvas)
  }

  private label(node: Vertex, scene: Scene, font: string, prominent: boolean) {
    const { local, width, height, camera, focus } = scene
    const { px, py, size, info } = node
    if (px < 0 || px > width || py < 0 || py > height) return
    const threshold = (local ? .68 : 1.02) - Math.min(.54, Math.log2(1 + info.degree) * .12)
    const opacity = Math.max(node.emphasis, fade(camera.zoom, threshold - .42, threshold + .12))
    if (opacity * node.alpha < .025) return
    const ctx = this.context
    const colors = this.colors
    ctx.font = font
    let metric = this.metrics.get(node)
    if (metric?.font !== font) {
      const label = (info.kind === 'tag' ? '# ' : '') + shortText(info.label, local ? 10 : 20)
      metric = { label, width: ctx.measureText(label).width, font }
      this.metrics.set(node, metric)
    }
    const w = metric.width + 10
    const x = clamp(px, w / 2 + 2, width - w / 2 - 2)
    const gap = size + (local ? 12 : 15)
    let y = py + gap
    if (y > height - 10) y = py - gap
    if (!this.occupied.reserve(x - w / 2, y - 9, w, 18, node === (focus ?? scene.active))) {
      if (y < py || py - gap < 10 || !this.occupied.reserve(x - w / 2, py - gap - 9, w, 18)) return
      y = py - gap
    }
    ctx.globalAlpha = opacity * node.alpha
    ctx.fillStyle = prominent ? colors.primary : colors.secondary
    ctx.strokeStyle = colors.background
    ctx.lineWidth = 3
    ctx.strokeText(metric.label, x, y)
    ctx.fillText(metric.label, x, y)
  }

  paint(scene: Scene, fraction: number) {
    const { width, height, camera, nodes, lines, focus, active, local } = scene
    if (!width || !height) return false
    const ctx = this.context
    const colors = this.colors
    ctx.globalAlpha = 1
    ctx.fillStyle = colors.background
    ctx.fillRect(0, 0, width, height)
    const scale = Math.sqrt(camera.zoom)
    const spotlight = focus ? .12 : 1
    this.dim = approach(this.dim, spotlight, fraction)
    let moving = this.dim !== spotlight
    for (const node of nodes) {
      node.px = node.x * camera.zoom + camera.x
      node.py = node.y * camera.zoom + camera.y
      node.size = clamp(node.radius * scale, local ? 2.3 : 1.75, local ? 11 : 19)
      const neighbor = node === focus || focus?.nearby.has(node)
      const alpha = !focus || neighbor ? 1 : .12
      const emphasis = neighbor || (!focus && node === active) ? 1 : 0
      const glow = node === focus ? 1 : !focus && node === active ? .48 : 0
      node.glow = approach(node.glow, glow, fraction)
      node.alpha = approach(node.alpha, alpha, fraction)
      node.emphasis = approach(node.emphasis, emphasis, fraction)
      if (node.alpha !== alpha || node.emphasis !== emphasis || node.glow !== glow) moving = true
    }
    // Batch the quiet network into a single path. Only incident edges need a second stroke.
    ctx.lineWidth = clamp(.9 * scale, .55, 1.6)
    ctx.strokeStyle = colors.border
    ctx.globalAlpha = this.dim * .88
    ctx.beginPath()
    for (const { a, b } of lines) {
      if ((a.px < 0 && b.px < 0) || (a.py < 0 && b.py < 0) ||
        (a.px > width && b.px > width) || (a.py > height && b.py > height)) continue
      ctx.moveTo(a.px, a.py)
      ctx.lineTo(b.px, b.py)
    }
    ctx.stroke()
    const center = focus ?? active
    // Keep the previous node's incident path alive during a rapid focus change.
    ctx.strokeStyle = colors.accent
    ctx.lineWidth = clamp(1.2 * scale, .95, 2)
    for (const node of nodes) {
      if (node.glow < .01) continue
      ctx.globalAlpha = node.glow * .72
      ctx.beginPath()
      for (const other of node.nearby) {
        ctx.moveTo(node.px, node.py)
        ctx.lineTo(other.px, other.py)
      }
      ctx.stroke()
    }
    this.occupied.reset(width, height)
    for (const node of nodes) {
      const { px, py, size, info, alpha, emphasis } = node
      if (px < -size || px > width + size || py < -size || py > height + size) continue
      this.occupied.reserve(px - size, py - size, size * 2, size * 2, true)
      if (node.glow > .01 || node === active) {
        const outer = size * 3.8 + 6
        const glow = ctx.createRadialGradient(px, py, 0, px, py, outer)
        glow.addColorStop(0, colors.accent)
        // Keep the same hue at zero alpha; fading to transparent black muddies light themes.
        glow.addColorStop(.42, 'oklch(from ' + colors.accent + ' l c h / .42)')
        glow.addColorStop(1, 'oklch(from ' + colors.accent + ' l c h / 0)')
        ctx.fillStyle = glow
        ctx.globalAlpha = .34 * alpha * (node === active ? 1 : node.glow)
        disk(ctx, node, outer)
      } else if (emphasis > .01) {
        ctx.fillStyle = colors.accent
        ctx.globalAlpha = .13 * emphasis
        disk(ctx, node, size + 4)
      }
      const ink = node === active ? colors.accent : colors.tones[node.tone % colors.tones.length]!
      ctx.globalAlpha = alpha
      ctx.fillStyle = ink
      disk(ctx, node, size)
      if (node.glow > .01 && node !== active) {
        ctx.globalAlpha = node.glow * alpha
        ctx.fillStyle = colors.accent
        ctx.fill()
        ctx.globalAlpha = alpha
      }
      if (node === center || node.pinned || info.kind === 'tag') {
        ctx.lineWidth = 1.25
        ctx.strokeStyle = node.pinned ? colors.primary : colors.background
        ctx.stroke()
        if (info.kind === 'tag') {
          ctx.fillStyle = colors.background
          disk(ctx, node, size * .48)
        }
      }
    }
    const fontSize = local ? 11 : Math.round(clamp(11.5 * Math.pow(camera.zoom, .18), 10, 16) * 2) / 2
    const base = fontSize + 'px ' + colors.font
    const regular = '460 ' + base
    const strong = '610 ' + base
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    if (center) this.label(center, scene, strong, true)
    if (focus) for (const other of focus.nearby) this.label(other, scene, regular, true)
    for (const node of nodes) {
      if (node !== center && !focus?.nearby.has(node)) this.label(node, scene, regular, false)
    }
    ctx.globalAlpha = 1
    return moving
  }
}
