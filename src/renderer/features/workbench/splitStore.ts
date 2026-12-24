import { create } from 'zustand'
import {
  closePane, closeTabInPane, createInitialLayout, findLeaf, listLeaves, moveTabBetweenPanes,
  openTabInPane, splitPane, updateSplitRatio, workbenchLayoutSchema,
  type PaneSplit, type PaneTab, type WorkbenchApi, type WorkbenchLayout
} from '../../../shared/contracts/workbench'
import { uuidv7 } from '../../../shared/ids'

export interface SplitState extends WorkbenchLayout {
  openTab: (tab: PaneTab, paneId?: string, replace?: boolean) => void
  closeTab: (tabId: string, paneId?: string) => void
  closeGroup: (paneId: string, tabId: string, mode: 'others' | 'right') => void
  closePane: (paneId: string) => void
  split: (direction: PaneSplit['direction'], paneId?: string, tab?: PaneTab) => string
  moveTab: (fromPaneId: string, toPaneId: string, tabId: string, targetIndex?: number) => void
  setRatio: (splitId: string, ratio: number) => void
  focusPane: (paneId: string) => void
  stepTab: (offset: number) => void
  serialize: () => string
  hydrate: (input: unknown) => boolean
}

export function createSplitStore(initialTab?: PaneTab) {
  const initial = createInitialLayout(initialTab)
  return create<SplitState>((set, get) => {
    function close(result: ReturnType<typeof closePane>) {
      const { layout, activePaneId } = get()
      if (result.root !== layout) set({
        layout: result.root,
        activePaneId: findLeaf(result.root, activePaneId) ? activePaneId : result.nextActivePaneId
      })
    }
    return {
      layout: initial, activePaneId: initial.id,
      openTab(tab, paneId = get().activePaneId, replace = false) {
        const { layout, activePaneId } = get()
        if (!findLeaf(layout, paneId)) return
        const next = openTabInPane(layout, paneId, tab, replace)
        if (next !== layout || paneId !== activePaneId) set({ layout: next, activePaneId: paneId })
      },
      closeTab(tabId, paneId = get().activePaneId) {
        close(closeTabInPane(get().layout, paneId, tabId))
      },
      closeGroup(paneId, tabId, mode) {
        let { layout } = get()
        const pane = findLeaf(layout, paneId)
        if (!pane) return
        const index = pane.tabs.findIndex(tab => tab.id === tabId)
        if (index < 0) return
        const remove = mode === 'others' ? pane.tabs.filter(tab => tab.id !== tabId) : pane.tabs.slice(index + 1)
        for (const tab of remove) layout = closeTabInPane(layout, paneId, tab.id).root
        set({ layout, activePaneId: paneId })
      },
      closePane(paneId) { close(closePane(get().layout, paneId)) },
      split(direction, paneId = get().activePaneId, tab) {
        const { layout, activePaneId } = get()
        const pane = findLeaf(layout, paneId)
        if (!pane) return activePaneId
        const source = tab ?? pane.tabs.find(item => item.id === pane.activeTabId)
        const next = splitPane(layout, paneId, direction, source && { ...source, id: uuidv7() })
        set({ layout: next.root, activePaneId: next.newPaneId })
        return next.newPaneId
      },
      moveTab(fromPaneId, toPaneId, tabId, targetIndex) {
        const { layout } = get()
        const next = moveTabBetweenPanes(layout, fromPaneId, toPaneId, tabId, targetIndex)
        if (next !== layout) set({ layout: next, activePaneId: toPaneId })
      },
      setRatio(splitId, ratio) {
        const { layout } = get()
        const next = updateSplitRatio(layout, splitId, ratio)
        if (next !== layout) set({ layout: next })
      },
      focusPane(paneId) {
        const { layout, activePaneId } = get()
        if (activePaneId !== paneId && findLeaf(layout, paneId)) set({ activePaneId: paneId })
      },
      stepTab(offset) {
        const { layout, activePaneId, openTab } = get()
        const pane = findLeaf(layout, activePaneId)
        if (!pane?.tabs.length) return
        const index = pane.tabs.findIndex(tab => tab.id === pane.activeTabId)
        const size = pane.tabs.length
        openTab(pane.tabs[(index + offset % size + size) % size]!)
      },
      serialize() {
        const { layout, activePaneId } = get()
        return JSON.stringify({ layout, activePaneId })
      },
      hydrate(input) {
        try {
          const snapshot = workbenchLayoutSchema.parse(typeof input === 'string' ? JSON.parse(input) : input)
          set(snapshot)
          return true
        } catch { return false }
      }
    }
  })
}

export const useSplitStore = createSplitStore()
export type SplitStore = ReturnType<typeof createSplitStore>

export function adjacentPane(state: WorkbenchLayout, offset: number) {
  const leaves = listLeaves(state.layout)
  const index = leaves.findIndex(leaf => leaf.id === state.activePaneId)
  return leaves[(index + offset + leaves.length) % leaves.length]!
}

/** Bind once per vault. A pending read never overwrites an interaction that happened after mount. */
export function persistSplitLayout(store: SplitStore, vaultId: string,
  api: Pick<WorkbenchApi, 'getPreferences' | 'updatePreferences'>,
  report: (error: unknown, retry?: () => void) => void, onSaved?: () => void, hydrated = false) {
  const initial = store.getState()
  let disposed = false
  let hydrating = false
  let version = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastWrite = Promise.resolve(true)
  function save() {
    clearTimeout(timer)
    timer = undefined
    const submitted = ++version
    const { layout, activePaneId } = store.getState()
    lastWrite = api.updatePreferences({ vaultId, layout: { layout, activePaneId } }).then(
      () => {
        if (!disposed && submitted === version) onSaved?.()
        return true
      },
      reason => {
        if (!disposed && submitted === version) report(reason, save)
        return false
      }
    )
  }
  if (!hydrated) void api.getPreferences(vaultId).then(result => {
    if (disposed || result.vaultId !== vaultId || !result.layout || store.getState() !== initial) return
    hydrating = true
    initial.hydrate(result.layout)
    hydrating = false
  }).catch(error => { if (!disposed && store.getState() === initial) report(error) })
  const unsubscribe = store.subscribe(() => {
    if (hydrating) return
    clearTimeout(timer)
    timer = setTimeout(save, 180)
  })
  function dispose() {
    disposed = true
    unsubscribe()
    if (timer !== undefined) save()
  }
  return Object.assign(dispose, {
    async flush() {
      if (timer !== undefined || !await lastWrite) save()
      return lastWrite
    }
  })
}
