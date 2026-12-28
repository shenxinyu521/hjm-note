import { create } from 'zustand'

export interface NavigationEntry {
  kind: 'document' | 'database' | 'canvas' | 'graph' | 'tasks' | 'trash'
  refId: string
  blockId?: string | null
  title?: string
}

export interface PaneHistoryState {
  entries: NavigationEntry[]
  index: number
}

export type PaneHistoryMap = Record<string, PaneHistoryState>
type IsValid = (entry: NavigationEntry) => boolean
type OpenEntry = (entry: NavigationEntry) => void | Promise<void>

export const HISTORY_LIMIT = 50

export function createPaneHistory(): PaneHistoryState {
  return { entries: [], index: -1 }
}

export function pushNavigation(state: PaneHistoryState, entry: NavigationEntry): PaneHistoryState {
  const { index } = state
  const current = state.entries[index]
  if (current && current.kind === entry.kind && current.refId === entry.refId) {
    // Retitling or moving within a page must leave the Forward branch intact.
    const next = { ...current, ...entry }
    if (current.title === next.title && current.blockId === next.blockId) return state
    const entries = state.entries.slice()
    entries[index] = next
    return { entries, index }
  }
  const entries = [...state.entries.slice(0, index + 1), { ...entry }].slice(-HISTORY_LIMIT)
  return { entries, index: entries.length - 1 }
}

export function canGoBack(state: PaneHistoryState) { return state.index > 0 }
export function canGoForward(state: PaneHistoryState) {
  return state.index >= 0 && state.index < state.entries.length - 1
}

function step(state: PaneHistoryState, index: number) {
  const entry = state.entries[index]
  return entry ? { state: { ...state, index }, entry } : { state, entry: null }
}

export function goBack(state: PaneHistoryState) { return step(state, state.index - 1) }
export function goForward(state: PaneHistoryState) { return step(state, state.index + 1) }

export function pruneHistory(state: PaneHistoryState, isValid: IsValid): PaneHistoryState {
  let index = -1
  const entries = state.entries.filter((entry, i) => {
    if (!isValid(entry)) return false
    if (i <= state.index) index++
    return true
  })
  if (entries.length === state.entries.length) return state
  // Prefer the nearest surviving predecessor, then the first remaining successor.
  return { entries, index: entries.length ? Math.max(0, index) : -1 }
}

function paneAt(map: PaneHistoryMap, paneId: string) {
  return Object.hasOwn(map, paneId) ? map[paneId] : undefined
}

export function removePaneHistory(map: PaneHistoryMap, paneId: string): PaneHistoryMap {
  if (!Object.hasOwn(map, paneId)) return map
  const next = { ...map }
  delete next[paneId]
  return next
}

export function clonePaneHistory(map: PaneHistoryMap, fromPaneId: string, toPaneId: string): PaneHistoryMap {
  const source = paneAt(map, fromPaneId)
  if (!source || fromPaneId === toPaneId) return map
  return { ...map, [toPaneId]: { index: source.index, entries: source.entries.map(entry => ({ ...entry })) } }
}

export interface HistoryState {
  panes: PaneHistoryMap
  navigating: ReadonlyMap<string, NavigationEntry>
  push(paneId: string, entry: NavigationEntry): void
  goBack(paneId: string, open: OpenEntry): Promise<NavigationEntry | null>
  goForward(paneId: string, open: OpenEntry): Promise<NavigationEntry | null>
  prune(paneId: string, isValid: IsValid): void
  removePane(paneId: string): void
  clonePane(fromPaneId: string, toPaneId: string): void
  reset(): void
}

export function createHistoryStore() {
  return create<HistoryState>((set, get) => {
    // Suppress write-back until the destination opens, independently for each pane.
    async function navigate(paneId: string, move: typeof goBack, open: OpenEntry) {
      const { panes, navigating } = get()
      const previous = paneAt(panes, paneId)
      if (!previous || navigating.has(paneId)) return null
      const { state, entry } = move(previous)
      if (!entry) return null
      set({ panes: { ...panes, [paneId]: state }, navigating: new Map(navigating).set(paneId, entry) })
      try {
        await open(entry)
        return entry
      } catch (error) {
        const current = get().panes
        if (current[paneId] === state) set({ panes: { ...current, [paneId]: previous } })
        throw error
      } finally {
        // A vault change or split recreation can reuse this pane ID during the await.
        const active = get().navigating
        if (active.get(paneId) === entry) {
          const remaining = new Map(active)
          remaining.delete(paneId)
          set({ navigating: remaining })
        }
      }
    }

    return {
      panes: {}, navigating: new Map(),
      push(paneId, entry) {
        const { panes, navigating } = get()
        if (navigating.has(paneId)) return
        const next = pushNavigation(paneAt(panes, paneId) ?? createPaneHistory(), entry)
        if (next !== panes[paneId]) set({ panes: { ...panes, [paneId]: next } })
      },
      goBack: (paneId, open) => navigate(paneId, goBack, open),
      goForward: (paneId, open) => navigate(paneId, goForward, open),
      prune(paneId, isValid) {
        const { panes } = get()
        const state = paneAt(panes, paneId)
        if (!state) return
        const next = pruneHistory(state, isValid)
        if (next !== state) set({ panes: { ...panes, [paneId]: next } })
      },
      removePane(paneId) {
        const { panes, navigating } = get()
        const active = new Map(navigating)
        active.delete(paneId)
        set({ panes: removePaneHistory(panes, paneId), navigating: active })
      },
      clonePane(from, to) { set({ panes: clonePaneHistory(get().panes, from, to) }) },
      reset() { set({ panes: {}, navigating: new Map() }) }
    }
  })
}

export const useHistoryStore = createHistoryStore()
