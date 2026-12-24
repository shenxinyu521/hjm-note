import type {
  CellValue, CreatePropertyInput, CreateViewInput, DatabaseApi, DatabaseDetail, DatabaseProperty,
  DatabaseRowRecord, DatabaseView, MoveRowInput, UpdateDatabaseInput, UpdatePropertyInput, UpdateRowInput, ViewConfig
} from '../contracts/database'
import { isChoice } from './calculation'
import { renamePropertyReferences } from './parser'
import { rankForMove, retainedOptions, withoutProperty } from './mutations'
import { rankBetween, uuidv7 } from '../ids'

type Change = {
  apply: (detail: DatabaseDetail) => DatabaseDetail
  save: (detail: DatabaseDetail) => Promise<DatabaseDetail>
}
type State = { detail: DatabaseDetail | null; error: string | null; loading: boolean; saving: boolean }

// Standalone and inline instances share an API, but keep their own view, selection and drafts.
// Publish only after commit so another instance never reads an intermediate transaction.
const observers = new WeakMap<DatabaseApi, Set<(writer: DatabaseSession) => void>>()

function replace<T extends { id: string }>(items: T[], item: T) {
  return items.map(current => current.id === item.id ? item : current)
}
function entity(databaseId: string, items: { rank: string }[]) {
  const now = Date.now()
  return { id: uuidv7(), databaseId, rank: rankBetween(items.at(-1)?.rank ?? null),
    createdAt: now, updatedAt: now, deletedAt: null, revision: 1 }
}
function withRows(detail: DatabaseDetail, rows: DatabaseRowRecord[]): DatabaseDetail {
  return { ...detail, rows, database: { ...detail.database, rowCount: rows.length } }
}
function reordered(rows: DatabaseRowRecord[]) {
  return rows.sort((a, b) => a.rank === b.rank ? 0 : a.rank < b.rank ? -1 : 1)
}

/** Serialize writes and reapply outstanding edits to the last committed snapshot after every reply. */
export class DatabaseSession {
  private base: DatabaseDetail | null = null
  private state: State = { detail: null, error: null, loading: true, saving: false }
  private pending: Change[] = []
  private listeners = new Set<() => void>()
  private stopObserving?: () => void
  private generation = 0
  private drain: Promise<void> = Promise.resolve()

  constructor(readonly api: DatabaseApi, readonly id: string) {}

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

  private enqueue(change: Change) {
    if (!this.state.detail) return
    let detail: DatabaseDetail
    try { detail = change.apply(this.state.detail) }
    catch (error) { this.report(error); return }
    this.generation++
    this.pending.push(change)
    this.emit({ detail, saving: true })
    if (this.pending.length === 1) this.drain = this.commit()
  }

  private async commit() {
    let changed = false
    while (this.pending.length) {
      const change = this.pending[0]!
      try {
        this.base = await change.save(this.base!)
        changed = true
      } catch (error) { this.report(error) }
      this.pending.shift()
      let detail = this.base!
      // A rejected creation can invalidate a queued edit. Never send an invalid dependent change.
      this.pending = this.pending.filter(next => {
        try { detail = next.apply(detail); return true }
        catch (error) { this.report(error); return false }
      })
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

  createRow(values: Record<string, CellValue> = {}) {
    const row: DatabaseRowRecord = { ...entity(this.id, this.state.detail!.rows),
      title: '', icon: null, values, docId: uuidv7() }
    this.enqueue({
      apply: d => withRows(d, [...d.rows, row]),
      save: async d => withRows(d, [...d.rows, await this.api.createRow(this.id, { id: row.id, docId: row.docId, values })])
    })
    return row.id
  }

  updateRow(id: string, patch: UpdateRowInput) {
    this.enqueue({
      apply: d => {
        const row = d.rows.find(item => item.id === id)
        if (!row) throw new Error('记录已不存在')
        return { ...d, rows: replace(d.rows, { ...row, ...patch, values: { ...row.values, ...patch.values } }) }
      },
      save: async d => ({ ...d, rows: replace(d.rows, await this.api.updateRow(id, patch)) })
    })
  }

  moveRow(id: string, move: MoveRowInput) {
    this.enqueue({
      apply: d => {
        const rank = rankForMove(d.rows, id, move)
        const row = d.rows.find(item => item.id === id)
        if (!row) throw new Error('记录已不存在')
        const values = move.groupPropertyId
          ? { ...row.values, [move.groupPropertyId]: move.groupValue ?? null } : row.values
        return { ...d, rows: reordered(replace(d.rows, { ...row, rank, values })) }
      },
      save: async d => ({ ...d, rows: reordered(replace(d.rows, await this.api.moveRow(id, move))) })
    })
  }

  deleteRow(id: string) {
    const apply = (d: DatabaseDetail) => withRows(d, d.rows.filter(row => row.id !== id))
    this.enqueue({ apply, save: async d => { await this.api.deleteRow(id); return apply(d) } })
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
