import { create } from 'zustand'
import { dailyNote } from '../../shared/text'
import { defaultSettings, themes, type AppSettings, type CreateDocumentInput, type DocumentDetail,
  type DocumentSummary, type TagWithCount, type UpdateDocumentInput, type VaultStatus } from '../../shared/types'
import type { MenuCommand } from '../../shared/ipc'
import { activate, branchIds, closeTabs, draft, placeholder, toSummary } from './documentState'
import { SaveQueue, type SaveState } from './saveQueue'

export type Modal = 'palette' | 'switcher' | 'search' | 'vault' | 'all' | 'favorites' | 'trash' | 'tag' | 'purge'
export type Panel = 'outline' | 'links' | 'info'
type TrashAction = 'softDelete' | 'permanentDelete' | 'restore'

interface Workspace {
  status: VaultStatus | null
  isMac: boolean
  settings: AppSettings
  docs: DocumentSummary[]
  tags: TagWithCount[]
  details: Record<string, DocumentDetail>
  saves: Record<string, SaveState>
  tabs: string[]
  activeId: string | null
  editing: boolean
  focus: boolean
  collapsed: string[]
  panel: Panel
  activeHeading: number | null
  jump: { index: number } | null
  modal: Modal | null
  target: string | null
  busy: boolean
  error: string | null
  initialize: () => Promise<void>
  open: (id: string, replace?: boolean) => Promise<void>
  closeTab: (id: string) => void
  createDoc: (input?: CreateDocumentInput) => Promise<void>
  patch: (id: string, patch: UpdateDocumentInput, immediate?: boolean) => void
  trash: (id: string, action: TrashAction) => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => void
  flush: () => Promise<boolean>
  showModal: (modal: Modal | null, target?: string) => void
  toggleBranch: (id: string) => void
  switchVault: (path: string, create: boolean, name?: string) => Promise<void>
  run: (command: MenuCommand) => void
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : '操作失败，请稍后重试'
}

const initial = {
  status: null, isMac: true, settings: defaultSettings, docs: [], tags: [], details: {}, saves: {},
  tabs: [], activeId: null, editing: false, focus: false, collapsed: [], panel: 'outline' as Panel,
  activeHeading: null, jump: null, modal: null, target: null, busy: false, error: null
}

export const useWorkspace = create<Workspace>((set, get) => {
  const api = window.hjmnote
  const newPages = new Map<string, CreateDocumentInput>()
  const operations = new Set<Promise<unknown>>()
  let metadataRequest = 0
  const report = (reason: unknown) => set({ error: message(reason) })

  async function refreshMetadata() {
    const version = ++metadataRequest
    try {
      const [status, tags] = await Promise.all([api.vault.getStatus(), api.tags.list()])
      if (version === metadataRequest) set({ status, tags })
    } catch (error) { report(error) }
  }

  const queue = new SaveQueue(async (id, patch) => {
    const input = newPages.get(id)
    if (!input) return api.documents.update(id, patch)
    // Treat creation as the first save. A disk error keeps both the draft and its retry path.
    const doc = await api.documents.create({ ...input, ...patch, id })
    newPages.delete(id)
    return doc
  }, ({ id, state, document, error }) => {
    set(current => {
      const saves = { ...current.saves, [id]: state }
      if (!document) {
        if (state === 'failed') return { saves, error: message(error) }
        return current.saves[id] === 'failed' ? { saves, error: null } : { saves }
      }
      delete saves[id]
      const details = { ...current.details }
      delete details[id]
      // A daily note can already exist on disk. Replace its provisional ID without duplicating a tab.
      const sameId = id === document.id
      const tabs = sameId ? current.tabs : [...new Set(current.tabs.map(tab => tab === id ? document.id : tab))]
      if (tabs.includes(document.id)) details[document.id] = document
      const existing = sameId ? current.docs : current.docs.filter(item => item.id !== document.id)
      const docs = existing.map(item => item.id === id ? toSummary(document) : item)
      return {
        saves, details, docs, tabs,
        activeId: current.activeId === id ? document.id : current.activeId
      }
    })
    if (document) void refreshMetadata()
  })

  async function initialize() {
    set({ ...initial, busy: true })
    metadataRequest++
    try {
      const [status, docs, tags, settings, platform] = await Promise.all([
        api.vault.getStatus(), api.documents.listTree(true), api.tags.list(), api.settings.get(), api.window.getPlatform()
      ])
      const active = docs.find(doc => doc.deletedAt === null)
      const page = active ? await api.documents.get(active.id) : null
      set({
        ...initial, status, docs, tags, settings, isMac: platform.isMac,
        tabs: page ? [page.id] : [], activeId: page?.id ?? null, details: page ? { [page.id]: page } : {}
      })
    } catch (error) {
      set({ busy: false })
      report(error)
    }
  }

  function reveal(id: string | null) {
    if (!id) return
    const { docs, collapsed } = get()
    const expanded = new Set<string>()
    let parent = docs.find(item => item.id === id)?.parentId
    while (parent) {
      expanded.add(parent)
      parent = docs.find(item => item.id === parent)?.parentId
    }
    if (expanded.size) set({ collapsed: collapsed.filter(key => !expanded.has(key)) })
  }

  async function open(id: string, replace = false) {
    const { activeId, tabs, details, busy, docs, editing } = get()
    if (busy || !docs.some(doc => doc.id === id && doc.deletedAt === null)) return
    if (activeId && id !== activeId) void queue.flush(activeId)
    reveal(id)
    const nextTabs = activate(tabs, activeId, id, replace)
    const retained = { ...details }
    if (activeId && !nextTabs.includes(activeId) && !queue.hasChanges(activeId)) delete retained[activeId]
    set({ tabs: nextTabs, details: retained, activeId: id, editing: false, modal: null,
      target: null, activeHeading: null, jump: null, error: null })
    if (details[id] && queue.hasChanges(id)) return
    const vault = get().status?.activeVault.id
    try {
      const doc = await api.documents.get(id)
      if (vault !== get().status?.activeVault.id || queue.hasChanges(id) || !get().tabs.includes(id)) return
      if (!doc || doc.deletedAt !== null) throw new Error('文档不存在或已移入回收站')
      if ((get().details[id]?.revision ?? 0) <= doc.revision) {
        set(state => ({ details: { ...state.details, [id]: doc } }))
      }
    } catch (error) {
      const current = get()
      if (vault !== current.status?.activeVault.id || queue.hasChanges(id) || !current.tabs.includes(id)) return
      if (!current.details[id]) {
        // Undo a failed search replacement without disturbing tabs opened while the read was pending.
        const previous = activeId && details[activeId]
        if (previous && current.tabs === nextTabs && current.activeId === id) {
          set({ tabs, activeId, editing, details: {
            ...current.details, [previous.id]: current.details[previous.id] ?? previous
          } })
        } else {
          set(closeTabs(current.tabs, current.activeId, new Set([id])))
        }
      }
      report(error)
    }
  }

  function closeTab(id: string) {
    if (get().busy) return
    void queue.flush(id)
    const { tabs, activeId } = get()
    const next = closeTabs(tabs, activeId, new Set([id]))
    const details = { ...get().details }
    if (!queue.hasChanges(id)) delete details[id]
    set({ ...next, details })
    if (activeId === id) {
      set({ editing: false, activeHeading: null, jump: null })
      if (next.activeId) void open(next.activeId)
    }
  }

  async function createDoc(input: CreateDocumentInput = {}) {
    const { docs, tags, tabs, activeId, busy } = get()
    if (busy) return
    if (activeId) void queue.flush(activeId)
    const page = placeholder(input, docs, tags)
    const id = page.id
    newPages.set(id, input)
    set(state => ({
      docs: [...docs, toSummary(page)], tabs: [...tabs, id], activeId: id, editing: true,
      details: { ...state.details, [id]: page },
      modal: null, target: null, activeHeading: null, jump: null
    }))
    reveal(id)
    queue.enqueue(id, {})
    await queue.flush(id)
  }

  function patch(id: string, patch: UpdateDocumentInput, immediate = false) {
    if (get().busy) return
    set(state => {
      const current = state.details[id]
      const next = current && draft(current, patch, state.tags)
      // The tree never needs the body. Publish its new word count with the save response.
      const bodyOnly = next && patch.plainText !== undefined && Object.keys(patch).length === 1
      const docs = bodyOnly ? state.docs : state.docs.map(item => {
        if (item.id !== id) return item
        return next ? toSummary(next) : draft(item, patch, state.tags)
      })
      return { docs, details: next ? { ...state.details, [id]: next } : state.details }
    })
    queue.enqueue(id, patch, immediate)
  }

  function updateSettings(patch: Partial<AppSettings>) {
    if (get().busy) return
    const previous = get().settings
    const next = { ...previous, ...patch }
    set({ settings: next })
    const task = api.settings.update(patch).catch(error => {
      if (get().settings === next) set({ settings: previous })
      report(error)
    })
    operations.add(task)
    void task.finally(() => operations.delete(task))
  }

  async function flush() {
    try {
      await Promise.all(operations)
      return await queue.flushAll()
    } catch (error) {
      report(error)
      return false
    }
  }

  async function trash(id: string, action: TrashAction) {
    if (get().busy) return
    set({ busy: true })
    if (!await flush()) { set({ busy: false }); return }
    const { tabs, activeId, docs, editing } = get()
    const affected = branchIds(docs, id)
    if (action === 'softDelete') {
      set({
        ...closeTabs(tabs, activeId, affected), editing: editing && !affected.has(activeId ?? ''), modal: null,
        docs: docs.map(doc => affected.has(doc.id) ? { ...doc, deletedAt: Date.now() } : doc)
      })
    } else if (action === 'restore') {
      set({ docs: docs.map(doc => doc.id === id ? { ...doc, deletedAt: null } : doc) })
    } else {
      set({ docs: docs.filter(doc => !affected.has(doc.id)), modal: 'trash' })
    }
    try {
      await api.documents[action](id)
      const updated = await api.documents.listTree(true)
      const details = { ...get().details }
      for (const key of affected) delete details[key]
      set({ docs: updated, details, busy: false })
      void refreshMetadata()
      if (action === 'restore') await open(id)
      else if (get().activeId && affected.has(activeId ?? '')) await open(get().activeId!)
    } catch (error) {
      set({ tabs, activeId, docs, editing, busy: false })
      report(error)
    }
  }

  async function switchVault(path: string, create: boolean, name?: string) {
    if (get().busy) return
    set({ busy: true, error: null })
    if (!await flush()) { set({ busy: false }); return }
    try {
      if (create) await api.vault.createVault(path, name)
      else await api.vault.switchVault(path)
      await initialize()
    } catch (error) {
      set({ busy: false })
      report(error)
    }
  }

  function showModal(modal: Modal | null, target?: string) {
    set({ modal, target: target ?? null, error: null })
  }

  function run(command: MenuCommand) {
    const { tabs, activeId, docs, settings, focus, busy } = get()
    if (busy) return
    const active = docs.find(doc => doc.id === activeId)
    showModal(null)
    switch (command) {
      case 'palette': case 'search': case 'switcher': case 'vault': return showModal(command)
      case 'new': void createDoc(); break
      case 'child': if (activeId) void createDoc({ parentId: activeId }); break
      case 'edit': if (activeId) set(state => ({ editing: !state.editing })); break
      case 'closeTab': if (activeId) closeTab(activeId); break
      case 'nextTab': case 'previousTab': {
        if (!activeId) break
        const direction = command === 'nextTab' ? 1 : -1
        void open(tabs[(tabs.indexOf(activeId) + direction + tabs.length) % tabs.length]!)
        break
      }
      case 'favorite': if (active) patch(active.id, { isFavorite: !active.isFavorite }, true); break
      case 'save': void flush(); break
      case 'daily': {
        const today = dailyNote()
        const existing = docs.find(doc => doc.dailyKey === today.dailyKey && doc.deletedAt === null)
        if (existing) void open(existing.id)
        else void createDoc(today)
        break
      }
      case 'sidebar':
        set({ focus: false })
        updateSettings({ sidebarOpen: focus || !settings.sidebarOpen })
        break
      case 'inspector':
        set({ focus: false })
        updateSettings({ inspectorOpen: focus || !settings.inspectorOpen })
        break
      case 'theme':
        updateSettings({ theme: themes[(themes.indexOf(settings.theme) + 1) % themes.length]! })
        break
      case 'focus': set({ focus: !focus }); break
    }
  }

  return {
    ...initial, initialize, open, closeTab, createDoc, patch, trash, updateSettings, flush, switchVault, showModal, run,
    toggleBranch: id => set(({ collapsed }) => ({
      collapsed: collapsed.includes(id) ? collapsed.filter(key => key !== id) : [...collapsed, id]
    }))
  }
})

export function usePage() {
  return useWorkspace(state => state.activeId ? state.details[state.activeId] : undefined)
}
