import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { animate } from 'motion/react'
import { zoomAtPoint, type CanvasPoint, type CanvasViewport } from '../../../shared/contracts/canvas'
import { SPRING_PANEL } from '../../motion'
import { fitViewport, type Size } from './model'
import type { CanvasSession } from './session'

/** Pointer deltas accumulate immediately. Subscribers (the compositor and HUD) update once per frame. */
export class Camera {
  private readonly listeners = new Set<() => void>()
  private frame = 0
  private transition?: { stop(): void }

  constructor(public view: CanvasViewport, private readonly onChange: (v: CanvasViewport) => void) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  snapshot = () => this.view

  // Inheriting a changing CSS variable from the world invalidates every descendant at
  // every pinch sample. Only selected elements need screen-sized handles and outlines.
  trackScale = (element: HTMLDivElement | null) => {
    if (!element) return
    const update = () => element.style.setProperty('--cv-inverse', String(1 / this.view.zoom))
    update()
    const unsubscribe = this.subscribe(update)
    return () => {
      unsubscribe()
      element.style.removeProperty('--cv-inverse')
    }
  }

  private paint = () => {
    this.frame = 0
    for (const listener of this.listeners) listener()
  }

  private move(view: CanvasViewport) {
    this.view = view
    this.onChange(view)
    if (!this.frame) this.frame = requestAnimationFrame(this.paint)
  }

  stop() {
    this.transition?.stop()
    this.transition = undefined
  }

  set(view: CanvasViewport, smooth = false) {
    this.stop()
    if (!smooth || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.move(view)
      return
    }
    const start = this.view
    this.transition = animate(0, 1, {
      ...SPRING_PANEL, onUpdate: t => {
        const mix = (a: number, b: number) => a + (b - a) * Math.min(1, t)
        this.move({ x: mix(start.x, view.x), y: mix(start.y, view.y), zoom: mix(start.zoom, view.zoom) })
      }, onComplete: () => this.move(view)
    })
  }

  zoom(cursor: CanvasPoint, zoom: number, smooth = false) {
    this.set(zoomAtPoint(this.view, cursor, zoom), smooth)
  }

  dispose() {
    this.stop()
    cancelAnimationFrame(this.frame)
    this.frame = 0
  }
}

function paintGrid(grid: HTMLElement, view: CanvasViewport) {
  // Cross-fade each octave of dots. The coarse lattice becomes the fine one at the next scale.
  const octave = Math.log2(view.zoom * 1.5)
  const spacing = 16 * 2 ** (octave - Math.floor(octave))
  const period = spacing * 2
  const x = view.x % period, y = view.y % period
  grid.style.transform = `translate3d(${x}px,${y}px,0)`
  grid.style.setProperty('--cv-step', `${spacing}px`)
  grid.style.setProperty('--cv-fine', String((spacing - 16) / 16))
}

export function useCamera(session: CanvasSession, stage: RefObject<HTMLDivElement | null>) {
  const grid = useRef<HTMLDivElement>(null)
  const world = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [camera] = useState(() => new Camera(session.snapshot().detail!.canvas.viewport, session.setViewport))
  const initialized = useRef(false)

  useLayoutEffect(() => {
    const host = stage.current!
    let idle: number | undefined
    const paint = () => {
      const { x, y, zoom } = camera.view
      const layer = world.current!
      // Let Chromium rasterise type and SVG at the settled zoom instead of stretching the old texture.
      layer.style.willChange = 'transform'
      window.clearTimeout(idle)
      idle = window.setTimeout(() => { layer.style.willChange = 'auto' }, 130)
      layer.style.transform = `translate3d(${x}px,${y}px,0) scale(${zoom})`
      paintGrid(grid.current!, camera.view)
    }
    const measure = () => {
      const next = { width: host.clientWidth, height: host.clientHeight }
      if (!next.width || !next.height) return
      setSize(next)
      const { nodes, canvas } = session.snapshot().detail!
      // A fresh showcase has no screen size in SQLite. Frame it once, then honour saved cameras.
      if (!initialized.current && nodes.length && canvas.fitOnOpen) {
        camera.set(fitViewport(nodes, next))
      }
      initialized.current = true
      paint()
    }
    const resize = new ResizeObserver(measure)
    resize.observe(host)
    const stop = camera.subscribe(paint)
    measure()
    const wheel = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-cv-input]')) return
      event.preventDefault()
      if (host.hasAttribute('data-action')) return
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientHeight : 1
      const dx = event.deltaX * factor, dy = event.deltaY * factor
      const { x, y, zoom } = camera.view
      if (event.ctrlKey || event.metaKey) {
        const bounds = host.getBoundingClientRect()
        camera.zoom({ x: event.clientX - bounds.left, y: event.clientY - bounds.top }, zoom * Math.exp(-dy * 0.008))
      } else {
        camera.set({ x: x - (event.shiftKey && !dx ? dy : dx), y: y - (event.shiftKey && !dx ? 0 : dy), zoom })
      }
    }
    host.addEventListener('wheel', wheel, { passive: false })
    return () => {
      window.clearTimeout(idle)
      resize.disconnect()
      stop()
      camera.dispose()
      host.removeEventListener('wheel', wheel)
    }
  }, [camera, session, stage])

  return { grid, world, camera, size }
}
