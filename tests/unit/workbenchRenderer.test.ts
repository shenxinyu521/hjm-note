import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  findLeaf, listLeaves, type MoveDocumentInput, type PaneLeaf, type PaneSplit, type PaneTab, type WorkbenchApi,
  type WorkbenchLayout, type WorkbenchPreferences
} from '../../src/shared/contracts/workbench'
import { uuidv7 } from '../../src/shared/ids'
import type { DocumentSummary } from '../../src/shared/types'
import { Connection } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'

// This test is in the Node composite project. Load the real web project modules at the Vitest boundary.
const { calendarRows, dayLabel, dayOffset, monthOffset } = await vi.importActual<{
  calendarRows(month: string): string[][]
  dayLabel(key: string): string
  dayOffset(key: string, amount: number): string
  monthOffset(key: string, amount: number): string
}>('../../src/renderer/features/workbench/calendar')

interface TestStore {
  getState(): WorkbenchLayout & {
    openTab(tab: PaneTab): void
    closeTab(id: string, paneId?: string): void
    closeGroup(paneId: string, id: string, group: 'others' | 'right'): void
    moveTab(from: string, to: string, id: string, index: number): void
    setRatio(id: string, value: number): void
    split(direction: PaneSplit['direction']): string
    focusPane(id: string): void
    stepTab(offset: number): void
    hydrate(input: unknown): boolean
    serialize(): string
  }
}
const { createSplitStore, persistSplitLayout, adjacentPane } = await vi.importActual<{
  createSplitStore(tab?: PaneTab): TestStore
  adjacentPane(state: WorkbenchLayout, offset: number): PaneLeaf
  persistSplitLayout(store: TestStore, vaultId: string, api: Pick<WorkbenchApi, 'getPreferences' | 'updatePreferences'>,
    report: (error: unknown, retry?: () => void) => void, onSaved?: () => void): () => void
}>('../../src/renderer/features/workbench/splitStore')

interface Tree { byId: Map<string, DocumentSummary> }
const { dropInput, indexTree, keyboardMove, visibleRows } = await vi.importActual<{
  indexTree(docs: DocumentSummary[], move?: MoveDocumentInput): Tree
  visibleRows(tree: Tree, collapsed: ReadonlySet<string>): { doc: DocumentSummary; depth: number }[]
  dropInput(tree: Tree, id: string, target: string, zone: 'before' | 'after' | 'inside'): MoveDocumentInput | null
  keyboardMove(tree: Tree, doc: DocumentSummary, key: string): MoveDocumentInput | null
}>('../../src/renderer/features/workbench/treeModel')

afterEach(() => { vi.useRealTimers() })

function tab(name: string): PaneTab { return { id: name, kind: 'document', refId: name } }

describe('workbench interaction state', () => {
  it('duplicates a view on split, navigates each pane, and safely round-trips the active layout', () => {
    const { getState } = createSplitStore(tab('a'))
    const { openTab, split, focusPane, stepTab, hydrate, serialize, closeGroup, closeTab, moveTab } = getState()
    const original = getState().activePaneId
    openTab(tab('b'))
    openTab(tab('c'))
    stepTab(1)
    expect(findLeaf(getState().layout, original)?.activeTabId).toBe('a')
    stepTab(-1)
    const second = split('horizontal')
    const duplicate = findLeaf(getState().layout, second)!.tabs[0]!
    expect(duplicate.refId).toBe('c')
    expect(duplicate.id).not.toBe('c')
    expect(adjacentPane(getState(), 1).id).toBe(original)
    const snapshot = serialize()
    expect(hydrate('not json')).toBe(false)
    expect(hydrate({ layout: getState().layout, activePaneId: 'missing' })).toBe(false)
    expect(serialize()).toBe(snapshot)
    focusPane(original)
    closeGroup(original, 'b', 'right')
    expect(findLeaf(getState().layout, original)?.tabs).toEqual([tab('a'), tab('b')])
    closeGroup(original, 'b', 'others')
    moveTab(original, second, 'b', 0)
    expect(listLeaves(getState().layout)).toHaveLength(1)
    expect(getState().activePaneId).toBe(second)
    expect(hydrate(snapshot)).toBe(true)
    closeTab('a', original)
    expect(getState().activePaneId).toBe(second)
    closeTab(duplicate.id)
    expect(getState().activePaneId).toBe(original)
    expect(listLeaves(getState().layout)).toHaveLength(1)
  })

  it('coalesces layout writes, flushes on disposal, and ignores a late load after an edit', async () => {
    vi.useFakeTimers()
    const store = createSplitStore(tab('new'))
    const remote = createSplitStore(tab('old')).getState()
    const vaultId = uuidv7()
    const data: WorkbenchPreferences = {
      vaultId, dailyTemplateId: null, layout: { layout: remote.layout, activePaneId: remote.activePaneId }
    }
    const pending = Promise.withResolvers<WorkbenchPreferences>()
    const updatePreferences = vi.fn(async () => data)
    const report = vi.fn()
    const dispose = persistSplitLayout(store, vaultId,
      { getPreferences: () => pending.promise, updatePreferences }, report)
    store.getState().openTab(tab('newer'))
    store.getState().split('vertical')
    pending.resolve(data)
    await vi.advanceTimersByTimeAsync(179)
    expect(updatePreferences).not.toHaveBeenCalled()
    expect(store.getState().layout.type).toBe('split')
    await vi.advanceTimersByTimeAsync(1)
    expect(updatePreferences).toHaveBeenCalledExactlyOnceWith({
      vaultId, layout: JSON.parse(store.getState().serialize())
    })
    store.getState().setRatio(store.getState().layout.id, .25)
    dispose()
    store.getState().openTab(tab('after'))
    await vi.runAllTimersAsync()
    expect(updatePreferences).toHaveBeenCalledTimes(2)
    expect(report).not.toHaveBeenCalled()
  })

  it('retries a failed write with the current layout and discards errors from a closed vault', async () => {
    vi.useFakeTimers()
    const vaultId = uuidv7()
    const store = createSplitStore()
    const data: WorkbenchPreferences = { vaultId, layout: null, dailyTemplateId: null }
    const late = Promise.withResolvers<WorkbenchPreferences>()
    const updatePreferences = vi.fn(async () => data)
      .mockRejectedValueOnce(new Error('write failed'))
      .mockResolvedValueOnce(data)
      .mockImplementationOnce(() => late.promise)
    const report = vi.fn()
    const saved = vi.fn()
    const dispose = persistSplitLayout(store, vaultId, { getPreferences: async () => data, updatePreferences },
      report, saved)
    store.getState().openTab(tab('one'))
    await vi.advanceTimersByTimeAsync(180)
    expect(report).toHaveBeenCalledOnce()
    const retry: unknown = report.mock.calls[0]![1]
    if (typeof retry !== 'function') throw new Error('missing retry')
    store.getState().openTab(tab('two'))
    retry()
    await vi.advanceTimersByTimeAsync(200)
    expect(saved).toHaveBeenCalledOnce()
    expect(updatePreferences).toHaveBeenLastCalledWith({ vaultId, layout: JSON.parse(store.getState().serialize()) })
    store.getState().openTab(tab('three'))
    dispose()
    late.reject(new Error('old vault'))
    await vi.runAllTimersAsync()
    expect(report).toHaveBeenCalledOnce()
  })

  it('restores a saved layout without persisting it again', async () => {
    const saved = createSplitStore(tab('saved')).getState()
    const store = createSplitStore()
    const vaultId = uuidv7()
    const updatePreferences = vi.fn()
    const dispose = persistSplitLayout(store, vaultId, {
      getPreferences: async () => ({
        vaultId, dailyTemplateId: null, layout: { layout: saved.layout, activePaneId: saved.activePaneId }
      }), updatePreferences
    }, vi.fn())
    await Promise.resolve()
    expect(store.getState().serialize()).toBe(saved.serialize())
    dispose()
    expect(updatePreferences).not.toHaveBeenCalled()
  })

  it('maps each drop zone to ordered neighbors and mirrors the resulting subtree without touching source data', () => {
    const db = new Connection(':memory:')
    try {
      migrate(db)
      const docs = new DocumentRepo(db)
      const a = docs.create({ title: 'A' }), b = docs.create({ title: 'B' }), c = docs.create({ title: 'C' })
      const d = docs.create({ title: 'D', parentId: b.id })
      const e = docs.create({ title: 'E', parentId: d.id })
      const discarded = docs.create({ title: '已删除' })
      docs.softDelete(discarded.id)
      const source = docs.listTree(true).reverse()
      const tree = indexTree(source)
      const rows = (move?: Parameters<typeof indexTree>[1]) =>
        visibleRows(indexTree(source, move), new Set()).map(row => row.doc.title + row.depth)
      const before = dropInput(tree, c.id, b.id, 'before')!
      expect(before).toEqual({ id: c.id, parentId: null, beforeId: a.id, afterId: b.id })
      expect(rows(before)).toEqual(['A0', 'C0', 'B0', 'D1', 'E2'])
      expect(rows(dropInput(tree, a.id, b.id, 'after')!)).toEqual(['B0', 'D1', 'E2', 'A0', 'C0'])
      expect(rows(dropInput(tree, b.id, a.id, 'inside')!)).toEqual(['A0', 'B1', 'D2', 'E3', 'C0'])
      expect(rows()).toEqual(['A0', 'B0', 'D1', 'E2', 'C0'])
      expect(visibleRows(tree, new Set([b.id])).map(row => row.doc.title)).toEqual(['A', 'B', 'C'])
      expect(dropInput(tree, b.id, e.id, 'after')).toBeNull()
      expect(dropInput(tree, b.id, b.id, 'inside')).toBeNull()
      expect(dropInput(tree, b.id, a.id, 'after')).toBeNull()
      expect(dropInput(tree, c.id, discarded.id, 'before')).toBeNull()
      expect(keyboardMove(tree, tree.byId.get(c.id)!, 'ArrowUp')).toEqual(before)
      expect(keyboardMove(tree, tree.byId.get(e.id)!, 'ArrowLeft')?.parentId).toBe(b.id)
      expect(keyboardMove(tree, tree.byId.get(b.id)!, 'ArrowRight')?.parentId).toBe(a.id)
      expect(keyboardMove(tree, tree.byId.get(c.id)!, 'ArrowDown')).toBeNull()
    } finally { db.close() }
  })
})

describe('civil calendar', () => {
  it('lays out whole Monday-first weeks including adjacent years and leap days', () => {
    expect(calendarRows('2026-12')[0]).toEqual([
      '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'
    ])
    expect(calendarRows('2026-12').at(-1)?.at(-1)).toBe('2027-01-03')
    expect(calendarRows('2021-02')).toHaveLength(4)
    expect(calendarRows('2026-03')).toHaveLength(6)
    expect(calendarRows('2028-02').flat()).toContain('2028-02-29')
    expect(dayLabel('2026-12-24')).toBe('2026年12月24日 周四')
  })

  it('clamps shorter months and traverses DST, leap and year boundaries without time drift', () => {
    expect(monthOffset('2028-01-31', 1)).toBe('2028-02-29')
    expect(monthOffset('2028-02-29', -12)).toBe('2027-02-28')
    expect(monthOffset('2027-01-31', -1)).toBe('2026-12-31')
    expect(dayOffset('2027-01-01', -1)).toBe('2026-12-31')
    expect(dayOffset('2026-03-08', 1)).toBe('2026-03-09')
    expect(dayOffset('2026-11-01', 1)).toBe('2026-11-02')
  })
})
