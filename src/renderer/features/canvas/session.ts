import './lockShortcut'
import type { CanvasApi, CanvasDetail, CanvasGraph, CanvasSummary, CanvasViewport } from '../../../shared/contracts/canvas'

/** Snapshots share unchanged nodes, edges and stroke arrays. The camera is not an edit. */
export class CanvasHistory {
  private readonly past: CanvasGraph[] = []
  private readonly future: CanvasGraph[] = []
  private group?: { key: string; time: number }

  constructor(public current: CanvasGraph, private readonly limit = 100) {}

  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }

  commit(next: CanvasGraph, group?: string) {
    if (next.nodes === this.current.nodes && next.edges === this.current.edges) return false
    const time = Date.now()
    if (!group || this.group?.key !== group || time - this.group.time > 350) {
      this.past.push(this.current)
      if (this.past.length > this.limit) this.past.shift()
    }
    this.group = group ? { key: group, time } : undefined
    this.future.length = 0
    this.current = next
    return true
  }

  undo() {
    this.group = undefined
    const before = this.past.pop()
    if (!before) return false
    this.future.push(this.current)
    this.current = before
    return true
  }

  redo() {
    this.group = undefined
    const after = this.future.pop()
    if (!after) return false
    this.past.push(this.current)
    this.current = after
    return true
  }
}

interface SessionState {
  detail: CanvasDetail | null
  canUndo: boolean
  canRedo: boolean
  saving: boolean
  error?: string
}

function message(error: unknown) {
  return error instanceof Error ? error.message : '画布暂时无法保存'
}

interface Draft { id: string; text: string }
export type DraftChange = (id: string, text: string, immediate?: boolean) => void

function withText(graph: CanvasGraph, { id, text }: Draft): CanvasGraph {
  const { nodes, edges } = graph
  const node = nodes.find(item => item.id === id)
  if (node && text !== (node.data.text ?? '')) {
    return { nodes: nodes.map(n => n.id === id ? { ...n, data: { ...n.data, text } } : n), edges }
  }
  const edge = edges.find(item => item.id === id)
  if (edge && text !== (edge.label ?? '')) {
    return { nodes, edges: edges.map(e => e.id === id ? { ...e, label: text || null } : e) }
  }
  return graph
}

/** One writer, one coalesced pending snapshot. A late IPC reply never replaces local edits. */
export class CanvasSession {
  private readonly listeners = new Set<() => void>()
  private state: SessionState = { detail: null, canUndo: false, canRedo: false, saving: false }
  private history?: CanvasHistory
  private draft?: Draft
  private canvas?: CanvasSummary
  private pending = false
  private title?: string
  private writing?: Promise<boolean>
  private timer?: ReturnType<typeof setTimeout>
  private request = 0

  constructor(readonly api: CanvasApi, readonly id: string) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  snapshot = () => this.state

  private publish(patch: Partial<SessionState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  async load() {
    if (this.writing || this.pending || this.draft || this.title !== undefined) return
    const request = ++this.request
    this.publish({ error: undefined })
    try {
      const detail = await this.api.get(this.id)
      if (request !== this.request) return
      if (!detail) throw new Error('画布不存在或已删除')
      this.history = new CanvasHistory({ nodes: detail.nodes, edges: detail.edges })
      this.canvas = detail.canvas
      this.publish({ detail, canUndo: false, canRedo: false, error: undefined })
    } catch (error) {
      if (request === this.request) this.publish({ error: message(error) })
    }
  }

  // Editors can unmount without a blur event when a tab closes. Save their live
  // drafts through the same close barrier, but give the entire edit just one undo step.
  draftText: DraftChange = (id, text, immediate = false) => {
    this.draft = { id, text }
    this.schedule(immediate ? 0 : 320)
  }

  finishText(id: string, text?: string) {
    if (!this.history) return
    const dirty = this.draft?.id === id
    if (dirty) this.draft = undefined
    const graph = this.history.current
    const next = text === undefined ? graph : withText(graph, { id, text })
    if (next !== graph) this.commit(next)
    else if (dirty) this.schedule(0) // Escape may need to restore an autosaved draft.
  }

  commit(graph: CanvasGraph, group?: string) {
    if (this.history?.commit(graph, group)) this.changed(group ? 350 : 100)
  }

  undo = () => { if (this.history?.undo()) this.changed() }
  redo = () => { if (this.history?.redo()) this.changed() }

  private changed(delay = 100) {
    const history = this.history!
    this.publish({
      detail: { canvas: this.canvas!, ...history.current }, canUndo: history.canUndo, canRedo: history.canRedo
    })
    this.schedule(delay)
  }

  rename(title: string) {
    if (!this.canvas || !this.state.detail || title === this.canvas.title) return
    this.title = title
    this.canvas = { ...this.canvas, title }
    this.publish({ detail: { ...this.state.detail, canvas: this.canvas } })
    this.schedule(280, false)
  }

  setViewport = (viewport: CanvasViewport) => {
    if (!this.canvas) return
    const { x, y, zoom } = this.canvas.viewport
    if (viewport.x === x && viewport.y === y && viewport.zoom === zoom) return
    this.canvas = { ...this.canvas, viewport }
    this.schedule(260)
  }

  private schedule(delay: number, graph = true) {
    if (graph) this.pending = true
    if (!this.state.saving && !this.state.error) this.publish({ saving: true })
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), delay)
  }

  private async drain() {
    while ((this.pending || this.title !== undefined) && this.canvas && this.history) {
      if (this.title !== undefined) {
        const title = this.title
        this.title = undefined
        try {
          const saved = await this.api.update(this.id, { title })
          this.canvas = { ...saved.canvas, viewport: this.canvas.viewport, title: this.canvas.title }
        } catch (error) {
          this.title ??= title
          this.publish({ error: message(error), saving: false })
          return false
        }
        continue
      }
      const { viewport, revision } = this.canvas
      const graph = this.draft ? withText(this.history.current, this.draft) : this.history.current
      this.pending = false
      try {
        const saved = await this.api.saveGraph({
          canvasId: this.id, nodes: graph.nodes, edges: graph.edges, viewport, expectedRevision: revision
        })
        this.canvas = { ...saved.canvas, viewport: this.canvas.viewport, title: this.canvas.title }
      } catch (error) {
        this.pending = true
        this.publish({ error: message(error), saving: false })
        return false
      }
    }
    if (this.canvas && this.history) this.publish({
      detail: { canvas: this.canvas, ...this.history.current }, saving: false, error: undefined
    })
    return true
  }

  flush = (): Promise<boolean> => {
    clearTimeout(this.timer)
    if (this.writing) return this.writing
    if (!this.pending && this.title === undefined) return Promise.resolve(true)
    this.publish({ saving: true })
    this.writing = this.drain().finally(() => { this.writing = undefined })
    return this.writing
  }
}
