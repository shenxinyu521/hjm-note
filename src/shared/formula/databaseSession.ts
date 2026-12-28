import type {
  CellValue, CreatePropertyInput, CreateViewInput, DatabaseApi, DatabaseDetail, DatabaseProperty,
  DatabaseView, MoveRowInput, UpdateDatabaseInput, UpdatePropertyInput, UpdateRowInput, ViewConfig
} from '../contracts/database'
import { isChoice } from './calculation'
import { renamePropertyReferences } from './parser'
import { retainedOptions, withoutProperty } from './mutations'
import { BatchWriteError, planRows, type RestoreDocument, type RowHistory, type RowOperation, type RowRequest } from './rowCommands'
import { rankBetween, uuidv7 } from '../ids'

type Change = {
  apply: (detail: DatabaseDetail) => DatabaseDetail
  save: (detail: DatabaseDetail) => Promise<DatabaseDetail>
}
type Request = Change | RowRequest
type Pending = { request: Request; history: RowHistory; save: Change['save'] }
type RowSeed = { title?: string; icon?: string | null; values?: Record<string, CellValue> }
type State = { detail: DatabaseDetail | null; error: string | null; loading: boolean; saving: boolean }

// Standalone and inline instances share an API, but keep their own view, selection and drafts.
// Publish only after commit so another instance never reads an intermediate transaction.
const observers = new WeakMap<DatabaseApi, Set<(writer: DatabaseSession) => void>>()

function replace<T extends { id: string }>(items: T[], item: T) {
  return items.map(current => current.id === item.id ? item : current)
}
// Match the repository's two accepted title representations before computing
// optimistic values and inverses. Detach caller-owned arrays from queued edits.
function rowPatch(input: UpdateRowInput, titleId?: string): UpdateRowInput {
  if (!input.values) return { ...input }
  const values: Record<string, CellValue> = {}
  for (const [key, value] of Object.entries(input.values)) values[key] = Array.isArray(value) ? [...value] : value
  if (!titleId || typeof values[titleId] !== 'string') return { ...input, values }
  const title = input.title ?? values[titleId]
  delete values[titleId]
  return { ...input, title, values }
}

function entity(databaseId: string, items: { rank: string }[]) {
  const now = Date.now()
  return { id: uuidv7(), databaseId, rank: rankBetween(items.at(-1)?.rank ?? null),
    createdAt: now, updatedAt: now, deletedAt: null, revision: 1 }
}

/** Serialize writes and reapply outstanding edits to the last committed snapshot after every reply. */
export class DatabaseSession {
  private base: DatabaseDetail | null = null
  private state: State = { detail: null, error: null, loading: true, saving: false }
  private pending: Pending[] = []
  private committed: RowHistory = { undoStack: [], redoStack: [] }
  private listeners = new Set<() => void>()
  private stopObserving?: () => void
  private generation = 0
  private drain: Promise<void> = Promise.resolve()

  constructor(readonly api: DatabaseApi, readonly id: string, private readonly restoreDocument?: RestoreDocument) {}

  private get history() { return this.pending.at(-1)?.history ?? this.committed }
  get canUndo() { return this.history.undoStack.length > 0 }
  get canRedo() { return this.history.redoStack.length > 0 }

  undo() {
    const step = this.history.undoStack.at(-1)
    if (step) this.enqueue({ kind: 'undo', key: step.key })
  }
  redo() {
    const step = this.history.redoStack.at(-1)
    if (step) this.enqueue({ kind: 'redo', key: step.key })
  }

  snapshot = () => this.state
  observeWrites(listener: (writer: DatabaseSession) => void) {
    const set = observers.get(this.api) ?? new Set()
    observers.set(this.api, set)
    set.add(listener)
    return () => { set.delete(listener) }
  }
  subscribe = (listener: () => void) => {
    if (!this.listeners.size) {
      this.stopObserving = this.observeWrites(writer => {
        if (writer !== this && writer.id === this.id) void this.flush().then(() => this.load())
      })
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.stopObserving?.()
    }
  }
  private emit(patch: Partial<State>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
  report = (error: unknown) => this.emit({ error: error instanceof Error ? error.message : '无法保存修改，请重试' })
  dismiss = () => this.emit({ error: null })
  isPersisted(id: string) { return this.base?.rows.some(row => row.id === id) ?? false }
  async flush() { await this.drain }

  async load() {
    if (this.pending.length) return
    const generation = ++this.generation
    try {
      const detail = await this.api.get(this.id)
      if (generation !== this.generation) return
      this.base = detail
      // Background refreshes must not silently dismiss a failed write.
      const error = this.state.detail ? this.state.error : null
      this.emit({ detail, loading: false, error: detail ? error : '数据库不存在或已移入回收站' })
    } catch (error) {
      if (generation === this.generation) {
        this.emit({ loading: false })
        this.report(error)
      }
    }
  }

  private stage(request: Request, detail: DatabaseDetail) {
    const plan = 'kind' in request
      ? planRows(request, detail, this.history, this.api, this.restoreDocument)
      : { detail: request.apply(detail), history: this.history, save: request.save }
    if (!plan) return detail
    this.pending.push({ request, history: plan.history, save: plan.save })
    return plan.detail
  }

  private enqueue(request: Request) {
    if (!this.state.detail) return
    let detail: DatabaseDetail
    try { detail = this.stage(request, this.state.detail) }
    catch (error) { this.report(error); return }
    this.generation++
    this.emit({ detail, saving: true })
    if (this.pending.length === 1) this.drain = this.commit()
  }

  private async commit() {
    let changed = false
    while (this.pending.length) {
      const change = this.pending[0]!
      try {
        this.base = await change.save(this.base!)
        this.committed = change.history
        changed = true
      } catch (error) {
        if (error instanceof BatchWriteError) {
          // Compensating writes also advance revisions. Rebase against the
          // authoritative rows, even when every original value was restored.
          if (error.rollbackFailed) this.committed = { undoStack: [], redoStack: [] }
          this.base = await this.api.get(this.id).catch(() => null) ?? this.base
          changed = true
        }
        this.report(error)
      }
      this.pending.shift()
      let detail = this.base!
      // Recompute inverse patches too: a rejected write cannot enter history or
      // become the "previous value" of an unrelated, successfully rebased edit.
      for (const { request } of this.pending.splice(0)) {
        try { detail = this.stage(request, detail) }
        catch (error) { this.report(error) }
      }
      this.emit({ detail, saving: this.pending.length > 0 })
    }
    if (changed) observers.get(this.api)?.forEach(listener => listener(this))
  }

  update(patch: UpdateDatabaseInput) {
    this.enqueue({
      apply: d => ({ ...d, database: { ...d.database, ...patch } }),
      save: () => this.api.update(this.id, patch)
    })
  }

  private edit(operations: RowOperation[]) {
    if (operations.length) this.enqueue({ kind: 'edit', key: Symbol(), operations })
  }

  createRow(values: Record<string, CellValue> = {}) {
    return this.createRows([{ values }])[0]!
  }

  createRows(inputs: readonly RowSeed[]) {
    const { properties, rows: current } = this.state.detail!
    const rows = [...current]
    const titleId = properties.find(field => field.type === 'title')?.id
    const added = inputs.map(input => {
      const { title = '', icon = null, values = {} } = rowPatch(input, titleId)
      const row = { ...entity(this.id, rows), title, icon, values, docId: uuidv7() }
      rows.push(row)
      return row
    })
    this.edit(added.map(row => ({ kind: 'create', row })))
    return added.map(row => row.id)
  }

  duplicateRows(ids: readonly string[]) {
    const rows = new Map(this.state.detail?.rows.map(row => [row.id, row]))
    return this.createRows([...new Set(ids)].flatMap(id => {
      const row = rows.get(id)
      if (!row) return []
      return [{ title: row.title, icon: row.icon, values: row.values }]
    }))
  }

  updateRow(id: string, patch: UpdateRowInput) { this.updateRows([id], patch) }
  updateRows(ids: readonly string[], input: UpdateRowInput) {
    const patch = rowPatch(input, this.state.detail?.properties.find(field => field.type === 'title')?.id)
    this.edit([...new Set(ids)].map(id => ({ kind: 'update', id, patch })))
  }

  moveRow(id: string, move: MoveRowInput) { this.edit([{ kind: 'move', id, move }]) }
  deleteRow(id: string) { this.deleteRows([id]) }
  deleteRows(ids: readonly string[]) {
    this.edit([...new Set(ids)].map(id => ({ kind: 'delete', id })))
  }

  addView(input: CreateViewInput) {
    const view: DatabaseView = { ...entity(this.id, this.state.detail!.views), ...input, config: input.config ?? {} }
    this.enqueue({
      apply: d => ({ ...d, views: [...d.views, view] }),
      save: async d => ({ ...d, views: [...d.views, await this.api.addView(this.id, { ...input, id: view.id })] })
    })
    return view.id
  }

  updateView(id: string, patch: ViewConfig, name?: string) {
    function changes(d: DatabaseDetail) {
      const view = d.views.find(item => item.id === id)
      if (!view) throw new Error('视图不存在')
      return { ...view, name: name ?? view.name, config: { ...view.config, ...patch } }
    }
    this.enqueue({
      apply: d => ({ ...d, views: replace(d.views, changes(d)) }),
      save: async d => {
        const { name, config } = changes(d)
        return { ...d, views: replace(d.views, await this.api.updateView(id, { name, config })) }
      }
    })
  }

  deleteView(id: string) {
    const apply = (d: DatabaseDetail) => {
      const views = d.views.filter(view => view.id !== id)
      if (!views.length) throw new Error('请至少保留一个视图')
      return { ...d, views }
    }
    this.enqueue({ apply, save: async d => { await this.api.deleteView(id); return apply(d) } })
  }

  addProperty(input: CreatePropertyInput) {
    const property: DatabaseProperty = { ...entity(this.id, this.state.detail!.properties), ...input, config: input.config ?? {} }
    this.enqueue({
      apply: d => ({ ...d, properties: [...d.properties, property] }),
      save: async d => ({ ...d, properties: [...d.properties, await this.api.addProperty(this.id, { ...input, id: property.id })] })
    })
    return property.id
  }

  updateProperty(id: string, patch: UpdatePropertyInput) {
    const apply = (d: DatabaseDetail) => {
      const field = d.properties.find(p => p.id === id)
      if (!field) throw new Error('属性不存在')
      const next = { ...field, ...patch }
      const properties = d.properties.map(p => {
        if (p.id === id) return next
        if (p.type !== 'formula' || next.name === field.name) return p
        const expression = renamePropertyReferences(p.config.expression!, field.name, next.name)
        return { ...p, config: { ...p.config, expression } }
      })
      const rows = !isChoice(field) || !patch.config ? d.rows : d.rows.map(row => {
        if (row.values[id] == null) return row
        return { ...row, values: { ...row.values, [id]: retainedOptions(next, row.values[id]) } }
      })
      return { ...d, properties, rows }
    }
    this.enqueue({
      apply,
      save: async d => {
        const detail = apply(d)
        return { ...detail, properties: replace(detail.properties, await this.api.updateProperty(id, patch)) }
      }
    })
  }

  deleteProperty(id: string) {
    const apply = (d: DatabaseDetail) => ({
      ...d,
      properties: d.properties.filter(p => p.id !== id),
      views: d.views.map(v => ({ ...v, config: withoutProperty(v.config, id) })),
      rows: d.rows.map(row => {
        const values = { ...row.values }
        delete values[id]
        return { ...row, values }
      })
    })
    this.enqueue({ apply, save: async d => { await this.api.deleteProperty(id); return apply(d) } })
  }
}
