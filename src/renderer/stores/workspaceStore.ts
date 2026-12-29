import { create } from 'zustand'
import type { Editor } from '@tiptap/react'
import { localDateKey, wordCount } from '../../shared/text'
import { uuidv7 } from '../../shared/ids'
import { defaultSettings, themes, type AppSettings, type CreateDocumentInput, type DocumentDetail,
  type DocumentSummary, type TagWithCount, type UpdateDocumentInput, type VaultStatus } from '../../shared/types'
import { findLeaf, listLeaves, type MoveDocumentInput, type PaneTab } from '../../shared/contracts/workbench'
import type { TasksOverview } from '../../shared/contracts/tasks'
import type { OutlineHeading, ProseMirrorNode, SaveRichDocumentInput } from '../../shared/contracts/editor'
import { defaultViewport, type CanvasSummary } from '../../shared/contracts/canvas'
import type { DatabaseSummary } from '../../shared/contracts/database'
import type { DatabaseSession } from '../../shared/formula/databaseSession'
import type { MenuCommand } from '../../shared/ipc'
import { CanvasSession } from '../features/canvas/session'
import type { CanvasCommand } from '../features/canvas'
import type { TaskCommand } from '../features/tasks'
import { openFind } from '../features/editor/extensions/FindReplaceExtension'
import { serializeDocToMarkdown } from '../features/editor/clipboard'
import type { DatabaseCommand } from '../features/database'
import { notifyKnowledgeChanged } from '../features/knowledge/client'
import { useHistoryStore, type NavigationEntry } from '../features/workbench/historyStore'
import { persistSplitLayout, useSplitStore } from '../features/workbench/splitStore'
import { useCloudAiStore } from './cloudAiStore'
import { branchIds, draft, placeholder, toSummary } from './documentState'
import { documentTab, isTreePage, reconcileLayout, selectedTab } from './workspaceLayout'
import { SaveQueue, type SaveState } from './saveQueue'

export type PaletteMode = 'palette' | 'switcher' | 'all' | 'favorites' | 'tag' | 'boards'
export type Modal = PaletteMode | 'cover' | 'search' | 'vault' | 'templates' | 'saveTemplate' | 'preferences'
  | 'history' | 'checkpoint' | 'import' | 'document' | 'backup' | 'tagManager'
export type Panel = 'outline' | 'links' | 'info' | 'history'

interface Workspace {
  status: VaultStatus | null
  isMac: boolean
  settings: AppSettings
  docs: DocumentSummary[]
  databases: DatabaseSummary[]
  canvases: CanvasSummary[]
  canvasCommands: CanvasCommand[]
  canvasSaving: boolean
  canvasError: string | null
  tags: TagWithCount[]
  pinnedTagIds: string[]
  details: Record<string, DocumentDetail>
  saves: Record<string, SaveState>
  /** Document IDs retained by the split layout, including background tabs. */
  tabs: string[]
  activeTab?: PaneTab
  activeId: string | null
  pendingTreeRenameId: string | null
  clearPendingTreeRename: () => void
  editing: boolean
  focus: boolean
  typewriterMode: boolean
  tasksOverview?: TasksOverview
  taskCommands: TaskCommand[]
  refreshTasks: () => Promise<void>
  registerTaskCommands: (commands: TaskCommand[]) => () => void
  panel: Panel
  headings: OutlineHeading[]
  activeHeading: string | null
  jump: { blockId: string | null } | null
  editor: Editor | null
  databaseCommands: DatabaseCommand[]
  modal: Modal | null
  target: string | null
  busy: boolean
  error: string | null
  initialize: () => Promise<void>
  open: (id: string, replace?: boolean, blockId?: string) => Promise<void>
  navigate: (id: string, blockId?: string) => void
  openInRightSplit: (id: string) => Promise<void>
  load: (id: string) => Promise<DocumentDetail | undefined>
  closeTab: (id: string) => void
  scrollPosition: (tabId: string) => number
  rememberScroll: (tabId: string, top: number) => void
  createDoc: (input?: CreateDocumentInput, options?: { open?: boolean }) => Promise<void>
  duplicateDoc: (id: string, recursive?: boolean) => Promise<void>
  renameCollection: (entityType: 'database' | 'canvas', id: string, title: string) => Promise<void>
  navigateHistory: (paneId: string, direction: 'back' | 'forward') => Promise<void>
  setTagsState: (tags: TagWithCount[], pinnedTagIds: string[]) => void
  togglePinTag: (tagId: string) => Promise<void>
  createLinkedPage: (title: string, id: string) => Promise<DocumentDetail>
  acceptPage: (doc: DocumentDetail, open?: boolean) => void
  selectDate: (key: string) => Promise<void>
  move: (input: MoveDocumentInput) => Promise<DocumentSummary[]>
  replaceTree: (docs: DocumentSummary[]) => void
  refreshLibrary: (capturedId?: string) => Promise<void>
  applyPulledSync: (changedDocIds: string[]) => Promise<void>
  createCanvas: (parentId?: string | null) => Promise<void>
  moveCanvas: (id: string, parentId: string | null) => Promise<void>
  deleteCanvas: (id: string) => Promise<void>
  openCanvas: (id: string) => void
  canvasSession: (id: string) => CanvasSession
  registerCanvas: (session: CanvasSession) => () => void
  registerCanvasCommands: (commands: CanvasCommand[]) => () => void
  createDatabase: (docId?: string | null, options?: { title?: string; open?: boolean }) => Promise<DatabaseSummary | undefined>
  moveDatabase: (id: string, docId: string | null) => Promise<void>
  deleteDatabase: (id: string) => Promise<void>
  openDatabase: (id: string) => void
  selectDatabaseView: (databaseId: string, viewId: string) => void
  registerDatabase: (session: DatabaseSession) => () => void
  registerCommands: (commands: DatabaseCommand[]) => () => void
  patch: (id: string, patch: UpdateDocumentInput, immediate?: boolean) => void
  saveRich: (input: SaveRichDocumentInput) => void
  savePage: (id: string) => void
  trash: (id: string) => Promise<void>
  updateSettings: (patch: Partial<AppSettings>) => void
  flush: () => Promise<boolean>
  showModal: (modal: Modal | null, target?: string) => void
  switchVault: (path: string, create: boolean, name?: string) => Promise<void>
  run: (command: MenuCommand) => void
}

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : '操作失败，请稍后重试'
}

// A list request can race with a write in this window. Preserve pending changes
// and newer local summaries, but still honour removals from other windows.
function mergeCollections<T extends CanvasSummary | DatabaseSummary>(
  incoming: T[], previous: T[], current: T[], pending: ReadonlySet<string>
) {
  const before = new Map(previous.map(item => [item.id, item]))
  const rows = new Map(incoming.filter(item => !pending.has(item.id)).map(item => [item.id, item]))
  for (const item of current) {
    const remote = rows.get(item.id)
    if (pending.has(item.id) || (remote && item.revision > remote.revision) ||
        (item !== before.get(item.id) && (!remote || item.revision === remote.revision))) {
      rows.set(item.id, item)
    }
  }
  return [...rows.values()]
}

const initial = {
  status: null, isMac: true, settings: defaultSettings, docs: [], databases: [], tags: [], pinnedTagIds: [] as string[], details: {}, saves: {},
  canvases: [], canvasCommands: [], canvasSaving: false, canvasError: null,
  tabs: [], activeTab: undefined, activeId: null, pendingTreeRenameId: null, editing: false, focus: false, panel: 'outline' as Panel,
  typewriterMode: false, tasksOverview: undefined, taskCommands: [],
  headings: [], activeHeading: null, jump: null, editor: null, databaseCommands: [],
  modal: null, target: null, busy: false, error: null
}

export const useWorkspace = create<Workspace>((set, get) => {
  const api = window.hjmnote
  const newPages = new Map<string, CreateDocumentInput>()
  const operations = new Set<Promise<unknown>>()
  const sessions = new Set<DatabaseSession>()
  const boards = new Map<string, ReturnType<typeof boardEntry>>()
  const pendingEntries = new Set<string>()
  const moving = new Map<string, { target: string | null; confirmed: string | null; done: Promise<void> }>()
  // Reading positions follow their tabs, without writing to SQLite on every scroll event.
  const positions = new Map<string, number>()
  const split = useSplitStore.getState
  let persistence: ReturnType<typeof persistSplitLayout> | undefined
  let metadataRequest = 0
  let libraryRequest = 0
  let tasksRequest = 0
  let navigation = 0
  let generation = 0
  const report = (reason: unknown) => set({ error: message(reason) })

  function track<T>(task: Promise<T>) {
    operations.add(task)
    const done = () => { operations.delete(task) }
    void task.then(done, done)
    return task
  }

  async function refreshTasks() {
    if (!get().status) return
    const owner = generation
    const request = ++tasksRequest
    try {
      const tasksOverview = await api.tasks.list()
      if (owner === generation && request === tasksRequest) set({ tasksOverview })
    } catch (error) {
      if (owner === generation && request === tasksRequest) report(error)
    }
  }

  function registerTaskCommands(taskCommands: TaskCommand[]) {
    set({ taskCommands })
    return () => { if (get().taskCommands === taskCommands) set({ taskCommands: [] }) }
  }

  function refreshTaskSource(doc: DocumentDetail) {
    // Plain typing on a non-task page must not rescan the whole vault.
    function hasTasks(node: ProseMirrorNode): boolean {
      return node.type === 'taskItem' || !!node.content?.some(hasTasks)
    }
    if (doc.content.content.some(hasTasks) || /\[[ xX]\]/.test(doc.plainText) ||
        get().tasksOverview?.items.some(item => item.docId === doc.id)) void refreshTasks()
  }

  async function refreshMetadata() {
    const version = ++metadataRequest
    try {
      const [status, tags, pinnedTagIds] = await Promise.all([
        api.vault.getStatus(), api.tags.list(),
        api.organization ? api.organization.getPinnedTagIds() : Promise.resolve(get().pinnedTagIds)
      ])
      if (version === metadataRequest) set({ status, tags, pinnedTagIds })
    } catch (error) { report(error) }
  }

  const queue = new SaveQueue(async (id, { rich, ...patch }) => {
    const input = newPages.get(id)
    let document: DocumentDetail | undefined
    if (input) {
      document = await api.documents.create({ ...input, ...patch, id })
      newPages.delete(id)
    } else if (Object.keys(patch).length) {
      document = await api.documents.update(id, patch)
    }
    if (rich) return api.editor.saveRichContent(rich)
    return document ?? api.documents.update(id, patch)
  }, ({ id, state, document, error }) => {
    set(current => {
      const saves = { ...current.saves, [id]: state }
      if (!document) {
        if (state === 'failed') return { saves, error: message(error) }
        return current.saves[id] === 'failed' ? { saves, error: null } : { saves }
      }
      delete saves[id]
      const details = { ...current.details }
      if (details[id] || current.tabs.includes(id)) details[id] = document
      const docs = current.docs.map(item => item.id === id ? toSummary(document) : item)
      return { saves, details, docs }
    })
    if (document) {
      void refreshMetadata()
      notifyKnowledgeChanged()
      refreshTaskSource(document)
      if (document.kind === 'database_row') refreshRows()
    }
  })

  function historyEntry(tab: PaneTab): NavigationEntry | null {
    if (tab.kind === 'templates') return null
    return { kind: tab.kind, refId: tab.refId, title: tab.title }
  }

  // Only the split store owns tabs. Publish a projection for the inspector and shell commands.
  useSplitStore.subscribe((layout, previous) => {
    const prevLeaves = listLeaves(previous.layout)
    const nextLeaves = listLeaves(layout.layout)
    const prevById = new Map(prevLeaves.map(leaf => [leaf.id, leaf]))
    const nextIds = new Set(nextLeaves.map(leaf => leaf.id))
    const history = useHistoryStore.getState()
    for (const prev of prevLeaves) if (!nextIds.has(prev.id)) history.removePane(prev.id)
    for (const leaf of nextLeaves) {
      if (!prevById.has(leaf.id) && previous.activePaneId && leaf.id !== previous.activePaneId) {
        history.clonePane(previous.activePaneId, leaf.id)
      }
      const tab = leaf.tabs.find(item => item.id === leaf.activeTabId)
      const prevTab = prevById.get(leaf.id)?.tabs.find(item => item.id === prevById.get(leaf.id)?.activeTabId)
      if (tab && (!prevTab || prevTab.id !== tab.id || prevTab.refId !== tab.refId || prevTab.title !== tab.title)) {
        const entry = historyEntry(tab)
        if (entry) history.push(leaf.id, entry)
      }
    }
    const activeTab = selectedTab(layout)
    const activeId = activeTab?.kind === 'document' ? activeTab.refId : null
    const current = get()
    const changed = activeTab?.id !== current.activeTab?.id || layout.activePaneId !== previous.activePaneId
    if (changed) {
      navigation++
      if (current.activeId) void queue.flush(current.activeId)
    }
    const documents = nextLeaves.flatMap(pane => pane.tabs.filter(tab => tab.kind === 'document'))
    const tabIds = new Set(documents.map(tab => tab.id))
    for (const id of positions.keys()) if (!tabIds.has(id)) positions.delete(id)
    const tabs = [...new Set(documents.map(tab => tab.refId))]
    const details = { ...current.details }
    for (const id of current.tabs) {
      if (!tabs.includes(id) && !queue.hasChanges(id)) delete details[id]
    }
    set({ activeTab, activeId, tabs, details, ...(changed && {
      editing: false, jump: null, activeHeading: null, headings: [], editor: null, databaseCommands: [], canvasCommands: [], taskCommands: [],
      ...(activeTab?.kind === 'graph' && { panel: 'links' as const })
    }) })
  })

  async function initialize() {
    persistence?.()
    persistence = undefined
    positions.clear()
    boards.clear()
    useHistoryStore.getState().reset()
    generation++
    navigation++
    metadataRequest++
    set({ ...initial, busy: true })
    try {
      const [status, docs, databases, canvases, tags, pinnedTagIds, settings, platform] = await Promise.all([
        api.vault.getStatus(), api.documents.listTree(true), api.databases.list(), api.canvases.list(), api.tags.list(),
        api.organization ? api.organization.getPinnedTagIds() : Promise.resolve([]),
        api.settings.get(), api.window.getPlatform()
      ])
      const vaultId = status.activeVault.id
      const preferences = await api.workbench.getPreferences(vaultId)
      const layout = reconcileLayout(preferences.layout, docs, databases, canvases)
      useSplitStore.setState(layout)
      persistence = persistSplitLayout(useSplitStore, vaultId, api.workbench, report, undefined, true)
      set({ status, docs, databases, canvases, tags, pinnedTagIds, settings, isMac: platform.isMac, busy: false })
      void refreshTasks()
    } catch (error) {
      set({ busy: false })
      report(error)
    }
  }

  function remember(doc: DocumentDetail) {
    set(state => {
      const existing = state.docs.find(item => item.id === doc.id)
      if (queue.hasChanges(doc.id) || (existing && existing.revision > doc.revision)) return state
      const docs = existing ? state.docs.map(item => item.id === doc.id ? toSummary(doc) : item) :
        [...state.docs, toSummary(doc)]
      return { docs, details: { ...state.details, [doc.id]: doc } }
    })
  }

  async function load(id: string) {
    if (queue.hasChanges(id)) return get().details[id]
    const owner = generation
    try {
      const doc = await api.documents.get(id)
      if (owner !== generation) return
      if (!doc || doc.deletedAt !== null) throw new Error('文档不存在或已移入回收站')
      remember(doc)
      return get().details[id]
    } catch (error) {
      if (owner === generation) report(error)
    }
  }

  function select(tab: PaneTab, replace = false) {
    const state = split()
    const pane = findLeaf(state.layout, state.activePaneId)!
    const existing = pane.tabs.find(item => item.kind === tab.kind &&
      (tab.kind === 'graph' || tab.refId === item.refId))
    const duplicate = !existing && listLeaves(state.layout).some(leaf => leaf.tabs.some(item => item.id === tab.id))
    const id = existing?.id ?? (duplicate ? uuidv7() : tab.id)
    state.openTab({ ...existing, ...tab, id }, pane.id, replace)
    showModal(null)
  }

  async function open(id: string, replace = false, blockId?: string) {
    if (get().busy) return
    const request = ++navigation
    const page = get().details[id] ?? await load(id)
    if (!page || request !== navigation || get().busy || page.deletedAt !== null) return
    select(documentTab(page), replace)
    if (blockId) set({ jump: { blockId } })
  }

  async function openInRightSplit(id: string) {
    if (get().busy) return
    const request = ++navigation
    const page = get().details[id] ?? await load(id)
    if (!page || request !== navigation || get().busy || page.deletedAt !== null) return
    const state = split()
    state.split('horizontal', state.activePaneId, documentTab(page))
  }

  function closeTab(id: string) {
    if (get().busy) return
    const state = split()
    const pane = findLeaf(state.layout, state.activePaneId)!
    const tab = pane.tabs.find(item => item.id === id) ?? pane.tabs.find(item => item.refId === id)
    if (tab) state.closeTab(tab.id)
  }

  async function createDoc(input: CreateDocumentInput = {}, options?: { open?: boolean }) {
    const { docs, tags, busy, focus, settings } = get()
    if (busy) return
    const page = placeholder(input, docs, tags)
    const id = page.id
    const shouldOpen = options?.open ?? (page.kind !== 'folder')
    newPages.set(id, input)
    set(state => ({ docs: [...docs, toSummary(page)], details: { ...state.details, [id]: page } }))
    if (shouldOpen) {
      select(documentTab(page))
      set({ editing: page.kind !== 'folder' })
    } else {
      if (focus || !settings.sidebarOpen) {
        set({ focus: false })
        updateSettings({ sidebarOpen: true })
      }
      set({ pendingTreeRenameId: id })
    }
    queue.enqueue(id, {})
    await queue.flush(id)
  }

  async function duplicateDoc(id: string, recursive = true) {
    if (get().busy || !api.organization) return
    if (!await queue.flush(id)) return
    try {
      const copy = await track(api.organization.duplicateDocument({ docId: id, recursive }))
      const rows = await track(api.documents.listTree(true))
      replaceTree(rows)
      acceptPage(copy, true)
    } catch (error) { report(error) }
  }

  async function renameCollection(entityType: 'database' | 'canvas', id: string, title: string) {
    const trimmed = title.trim()
    if (get().busy || !trimmed) return
    if (entityType === 'database') {
      const previous = get().databases
      set({ databases: previous.map(db => db.id === id ? { ...db, title: trimmed } : db) })
      try {
        const updated = await track(api.databases.update(id, { title: trimmed }))
        set(state => ({ databases: state.databases.map(db => db.id === id ? updated.database : db) }))
      } catch (error) {
        set({ databases: previous })
        report(error)
      }
      return
    }
    const previous = get().canvases
    set({ canvases: previous.map(board => board.id === id ? { ...board, title: trimmed } : board) })
    try {
      const updated = await track(api.canvases.update(id, { title: trimmed }))
      set(state => ({ canvases: state.canvases.map(board => board.id === id ? updated.canvas : board) }))
    } catch (error) {
      set({ canvases: previous })
      report(error)
    }
  }

  async function openHistoryEntry(paneId: string, entry: NavigationEntry) {
    split().focusPane(paneId)
    if (entry.kind === 'document') {
      await open(entry.refId, false, entry.blockId ?? undefined)
    } else if (entry.kind === 'database') {
      openDatabase(entry.refId)
    } else if (entry.kind === 'canvas') {
      openCanvas(entry.refId)
    } else if (entry.kind === 'graph') {
      select({ kind: 'graph', id: 'graph', refId: entry.refId, title: '知识图谱' })
    } else if (entry.kind === 'tasks') {
      select({ kind: 'tasks', id: 'tasks', refId: 'tasks', title: '今日与待办' })
    } else if (entry.kind === 'trash') {
      select({ kind: 'trash', id: 'trash', refId: 'trash', title: '回收站' })
    }
  }

  async function navigateHistory(paneId: string, direction: 'back' | 'forward') {
    if (get().busy) return
    const history = useHistoryStore.getState()
    const move = direction === 'back' ? history.goBack : history.goForward
    try {
      await move(paneId, entry => openHistoryEntry(paneId, entry))
    } catch (error) { report(error) }
  }

  function setTagsState(tags: TagWithCount[], pinnedTagIds: string[]) {
    const used = tags.filter(tag => tag.count > 0)
    set({ tags: used, pinnedTagIds })
    void refreshLibrary()
  }

  async function togglePinTag(tagId: string) {
    if (!api.organization) return
    const current = get().pinnedTagIds
    const next = current.includes(tagId) ? current.filter(id => id !== tagId) : [...current, tagId]
    set({ pinnedTagIds: next })
    try {
      const saved = await track(api.organization.setPinnedTagIds(next))
      set({ pinnedTagIds: saved })
    } catch (error) {
      set({ pinnedTagIds: current })
      report(error)
    }
  }

  function refreshRows() {
    for (const session of sessions) void session.flush().then(() => {
      if (sessions.has(session)) return session.load()
    })
  }

  function acceptPage(doc: DocumentDetail, openPage = false) {
    remember(doc)
    refreshTaskSource(doc)
    if (doc.kind === 'database_row') refreshRows()
    if (openPage) {
      select(documentTab(doc))
      set({ editing: doc.kind !== 'folder' })
    }
    void refreshMetadata()
    notifyKnowledgeChanged()
  }

  async function createLinkedPage(title: string, id: string) {
    const doc = await track(api.documents.create({ title, id }))
    acceptPage(doc)
    return doc
  }

  async function selectDate(key: string) {
    if (get().busy) return
    const request = ++navigation
    const owner = generation
    try {
      const doc = await track(api.workbench.openOrCreateDaily(key))
      if (generation !== owner) return
      acceptPage(doc, request === navigation && !get().busy)
    } catch (error) { report(error) }
  }

  // Tree and row operations return fresh server summaries. Never overwrite uncommitted local titles.
  function replaceTree(rows: DocumentSummary[], pulledIds?: ReadonlySet<string>) {
    set(state => {
      const local = new Map(state.docs.map(doc => [doc.id, doc]))
      const details = { ...state.details }
      const docs = rows.map(row => {
        const draft = local.get(row.id)
        local.delete(row.id)
        const pulled = pulledIds?.has(row.id) ?? false
        if (draft && (queue.hasChanges(row.id) || (!pulled && draft.revision > row.revision))) return draft
        if (row.deletedAt !== null) delete details[row.id]
        else if (details[row.id]) details[row.id] = { ...details[row.id]!, ...row }
        return row
      })
      for (const doc of local.values()) {
        if (queue.hasChanges(doc.id)) docs.push(doc)
        else delete details[doc.id]
      }
      return { docs, details }
    })
    void refreshMetadata()
    notifyKnowledgeChanged()
    return refreshTasks()
  }

  // Refresh summaries without resetting tabs or scroll positions. For an already
  // open capture target, replace the actual TipTap content as well as metadata.
  async function refreshLibrary(capturedId?: string) {
    const owner = generation
    const request = ++libraryRequest
    const previous = get()
    const [rows, databases, canvases, captured] = await Promise.all([
      api.documents.listTree(true), api.databases.list(), api.canvases.list(),
      capturedId ? api.documents.get(capturedId) : undefined
    ])
    if (owner !== generation) return
    let tasks: Promise<void> | undefined
    if (request === libraryRequest) {
      const pending = new Set([...pendingEntries, ...moving.keys()])
      for (const session of sessions) if (session.snapshot().saving) pending.add(session.id)
      for (const { session } of boards.values()) if (session.snapshot().saving) pending.add(session.id)
      set(current => ({
        databases: mergeCollections(databases, previous.databases, current.databases, pending),
        canvases: mergeCollections(canvases, previous.canvases, current.canvases, pending)
      }))
      tasks = replaceTree(rows)
    }
    if (captured && captured.deletedAt === null) {
      remember(captured)
      if (captured.kind === 'database_row') refreshRows()
    }
    await tasks
  }

  async function applyPulledSync(changedDocIds: string[]) {
    const owner = generation
    const request = ++libraryRequest
    const previous = get()
    const pulledSet = new Set(changedDocIds)
    const openChanged = changedDocIds.filter(id =>
      !queue.hasChanges(id) && (!!previous.details[id] || previous.tabs.includes(id) || previous.activeId === id)
    )
    const [rows, databases, canvases, reloaded] = await Promise.all([
      api.documents.listTree(true),
      api.databases.list(),
      api.canvases.list(),
      Promise.all(openChanged.map(id => api.documents.get(id)))
    ])
    if (owner !== generation) return
    let tasks: Promise<void> | undefined
    if (request === libraryRequest) {
      const pending = new Set([...pendingEntries, ...moving.keys()])
      for (const session of sessions) if (session.snapshot().saving) pending.add(session.id)
      for (const { session } of boards.values()) if (session.snapshot().saving) pending.add(session.id)
      set(current => ({
        databases: mergeCollections(databases, previous.databases, current.databases, pending),
        canvases: mergeCollections(canvases, previous.canvases, current.canvases, pending)
      }))
      tasks = replaceTree(rows, pulledSet)
    }
    let hasRowChange = false
    for (const doc of reloaded) {
      if (!doc || doc.deletedAt !== null || queue.hasChanges(doc.id)) continue
      remember(doc)
      if (doc.kind === 'database_row') hasRowChange = true
    }
    if (hasRowChange) refreshRows()
    await tasks
  }

  async function move(input: MoveDocumentInput) {
    if (!await queue.flush(input.id)) throw new Error('请先保存文档再移动')
    const rows = await track(api.workbench.moveDocument(input))
    replaceTree(rows)
    return rows.filter(isTreePage)
  }

  function openCanvas(id: string) {
    const board = get().canvases.find(item => item.id === id)
    if (board) select({ kind: 'canvas', refId: id, id, title: board.title.trim() || '未命名白板' })
  }

  async function createCanvas(parentId?: string | null) {
    if (get().busy) return
    const id = uuidv7()
    const now = Date.now()
    const board: CanvasSummary = {
      id, title: '', parentId: parentId ?? null, icon: 'layers', nodeCount: 0, viewport: defaultViewport,
      createdAt: now, updatedAt: now, deletedAt: null, revision: 1
    }
    pendingEntries.add(id)
    set(state => ({ canvases: [board, ...state.canvases] }))
    try {
      const result = await track(api.canvases.create({ id, title: '', icon: board.icon, parentId: board.parentId }))
      set(state => ({ canvases: state.canvases.map(item => item.id === id ? result.canvas : item) }))
      if (!get().busy) openCanvas(id)
    } catch (error) {
      set(state => ({ canvases: state.canvases.filter(item => item.id !== id) }))
      report(error)
    } finally { pendingEntries.delete(id) }
  }

  // Serialize moves of one item, while keeping the latest destination visible. If a
  // write fails, restore just its parent, never a stale copy of the whole library.
  function moveCollection(id: string, from: string | null, to: string | null,
    project: (parentId: string | null) => void, save: () => Promise<void>) {
    const move = moving.get(id) ?? { target: from, confirmed: from, done: Promise.resolve() }
    if (get().busy || move.target === to) return move.done
    move.target = to
    moving.set(id, move)
    project(to)
    const task = move.done.then(async () => {
      try {
        await save()
        move.confirmed = to
      } catch (error) {
        report(error)
      } finally {
        if (move.done === task) {
          moving.delete(id)
          project(move.confirmed)
        }
      }
    })
    move.done = track(task)
    return task
  }

  async function moveDatabase(id: string, docId: string | null) {
    const current = get().databases.find(item => item.id === id)
    if (!current) return
    return moveCollection(id, current.docId, docId, parent =>
      set(state => ({ databases: state.databases.map(item => item.id === id ? { ...item, docId: parent } : item) })),
      async () => {
        const editors = [...sessions].filter(session => session.id === id)
        await Promise.all(editors.map(session => session.flush()))
        const { database } = await api.databases.update(id, { docId })
        set(state => ({ databases: state.databases.map(item => item.id === id
          ? { ...database, docId: item.docId } : item) }))
        await Promise.all(editors.filter(session => sessions.has(session)).map(session => session.load()))
      })
  }

  async function moveCanvas(id: string, parentId: string | null) {
    const current = get().canvases.find(item => item.id === id)
    if (!current) return
    return moveCollection(id, current.parentId, parentId, parent =>
      set(state => ({ canvases: state.canvases.map(item => item.id === id ? { ...item, parentId: parent } : item) })),
      async () => {
        const session = boards.get(id)?.session
        if (session && !await session.flush()) throw new Error('请先保存白板再移动')
        const { canvas } = await api.canvases.update(id, { parentId })
        set(state => ({ canvases: state.canvases.map(item => item.id === id
          ? { ...canvas, parentId: item.parentId } : item) }))
        await boards.get(id)?.acceptMove(canvas)
      })
  }

  async function deleteCollection(kind: 'database' | 'canvas', id: string) {
    if (get().busy) return
    set({ busy: true, error: null })
    if (!await flush()) { set({ busy: false }); return }
    const { databases, canvases } = get()
    const { layout, activePaneId } = split()
    const database = kind === 'database'
    pendingEntries.add(id)
    set(database ? { databases: databases.filter(item => item.id !== id) }
      : { canvases: canvases.filter(item => item.id !== id) })
    try {
      if (database) await api.databases.delete(id)
      else await api.canvases.delete(id)
    } catch (error) {
      set(database ? { databases } : { canvases })
      useSplitStore.setState({ layout, activePaneId })
      set({ busy: false })
      report(error)
      return
    } finally { pendingEntries.delete(id) }
    // A failed read after a committed deletion must not revive the item.
    try { await refreshLibrary() }
    catch (error) { report(error) }
    finally { set({ busy: false }) }
  }

  const deleteDatabase = (id: string) => deleteCollection('database', id)
  const deleteCanvas = (id: string) => deleteCollection('canvas', id)

  // A parent-only write advances the SQLite revision without changing the graph.
  // Carry only consecutive local moves into the next save so that reparenting
  // keeps undo/redo intact. Any other writer still triggers the revision check.
  function boardEntry(id: string) {
    let moved: { from: number; to: number } | undefined
    const revisionAfterMove = (revision: number) => moved?.from === revision ? moved.to : revision
    const session = new CanvasSession({
      ...api.canvases,
      saveGraph: input => api.canvases.saveGraph(input.expectedRevision === undefined ? input :
        { ...input, expectedRevision: revisionAfterMove(input.expectedRevision) })
    }, id)
    async function acceptMove(canvas: CanvasSummary) {
      const revision = session.snapshot().detail?.canvas.revision
      if (revision !== undefined) {
        const current = revisionAfterMove(revision)
        if (current >= canvas.revision) return
        if (current + 1 === canvas.revision) {
          moved = { from: revision, to: canvas.revision }
          return
        }
      }
      // A different graph revision intervened, or the board was still loading.
      await session.load()
    }
    return { session, users: 0, acceptMove, revisionAfterMove }
  }

  // Split copies share one revision, graph and undo stack. Only the camera's
  // on-screen transform is local to each pane.
  function canvasSession(id: string) {
    let entry = boards.get(id)
    if (!entry) {
      entry = boardEntry(id)
      boards.set(id, entry)
    }
    return entry.session
  }

  function boardStatus() {
    const states = [...boards.values()].map(({ session }) => session.snapshot())
    const canvasSaving = states.some(state => state.saving)
    // The canvas surface owns load failures. Only failed edits can be retried from the footer.
    const canvasError = states.find(state => state.detail && state.error)?.error ?? null
    if (get().canvasSaving !== canvasSaving || get().canvasError !== canvasError) set({ canvasSaving, canvasError })
  }

  function registerCanvas(session: CanvasSession) {
    const entry = boards.get(session.id)!
    entry.users++
    function update() {
      if (boards.get(session.id) !== entry) return
      const board = session.snapshot().detail?.canvas
      const current = get().canvases.find(item => item.id === session.id)
      if (board && current && current !== board && entry.revisionAfterMove(board.revision) >= current.revision) {
        const next = board.revision < current.revision ? { ...current, title: board.title }
          : moving.has(board.id) ? { ...board, parentId: current.parentId } : board
        set(state => ({ canvases: state.canvases.map(item => item.id === board.id ? next : item) }))
      }
      boardStatus()
    }
    const stop = session.subscribe(update)
    update()
    return () => {
      stop()
      entry.users--
      if (entry.users || boards.get(session.id) !== entry) return
      void track(session.flush().then(saved => {
        if (boards.get(session.id) !== entry || entry.users) return
        update()
        // A failed final write remains retryable through the shell close barrier.
        if (saved) boards.delete(session.id)
      }))
    }
  }

  // Keep the active workspace's own view/tool commands and add the same
  // collection actions available from the tree, even with the sidebar hidden.
  function registerCollectionCommands(kind: 'database' | 'canvas', commands: (DatabaseCommand | CanvasCommand)[]) {
    const tab = get().activeTab
    const database = kind === 'database'
    const key = database ? 'databaseCommands' : 'canvasCommands'
    const name = database ? '数据库' : '白板'
    const id = tab?.kind === kind ? tab.refId : undefined
    const nested = (state: Workspace) => {
      const parent = database ? state.databases.find(item => item.id === id)?.docId
        : state.canvases.find(item => item.id === id)?.parentId
      return !!parent && state.docs.some(doc => doc.id === parent && isTreePage(doc))
    }
    let entries = commands
    function publish(inFolder: boolean) {
      entries = [...commands]
      if (id && inFolder) entries.push({ id: kind + '.root', label: '将' + name + '移出到根目录',
        run: () => void (database ? moveDatabase : moveCanvas)(id, null) })
      if (id) entries.push({ id: kind + '.delete', label: '删除' + name,
        run: () => void (database ? deleteDatabase : deleteCanvas)(id) })
      set({ [key]: entries })
    }
    publish(nested(get()))
    const stop = useWorkspace.subscribe((state, before) => {
      if (state[key] !== entries || (state.docs === before.docs && state.databases === before.databases &&
          state.canvases === before.canvases)) return
      if (nested(state) !== nested(before)) publish(nested(state))
    })
    return () => {
      stop()
      if (get()[key] === entries) set({ [key]: [] })
    }
  }

  const registerCanvasCommands = (commands: CanvasCommand[]) => registerCollectionCommands('canvas', commands)

  function openDatabase(id: string) {
    const db = get().databases.find(item => item.id === id)
    if (db) select({ kind: 'database', refId: id, id, title: db.title || '未命名数据库' })
  }

  function selectDatabaseView(databaseId: string, viewId: string) {
    const { activeTab } = get()
    if (activeTab?.kind !== 'database' || activeTab.refId !== databaseId || activeTab.viewId === viewId) return
    split().openTab({ ...activeTab, viewId })
  }

  async function createDatabase(docId?: string | null, options?: { title?: string; open?: boolean }) {
    if (get().busy) return
    const now = Date.now()
    const id = uuidv7()
    const title = options?.title?.trim() ?? ''
    const database: DatabaseSummary = {
      id, title, icon: 'table', description: null, docId: docId ?? null, rowCount: 0,
      createdAt: now, updatedAt: now, deletedAt: null, revision: 1
    }
    pendingEntries.add(id)
    set(state => ({ databases: [database, ...state.databases] }))
    const rollback = () => set(state => ({ databases: state.databases.filter(db => db.id !== id) }))
    try {
      const result = await track(api.databases.create({ id, title, icon: database.icon, docId: database.docId }))
      if (get().busy) {
        rollback()
        return
      }
      set(state => ({ databases: state.databases.map(db => db.id === id ? result.database : db) }))
      if (options?.open ?? true) openDatabase(id)
      return result.database
    } catch (error) {
      rollback()
      report(error)
    } finally { pendingEntries.delete(id) }
  }

  function registerDatabase(session: DatabaseSession) {
    sessions.add(session)
    const owner = generation
    const update = () => {
      const db = session.snapshot().detail?.database
      if (!db || generation !== owner) return
      const current = get().databases.find(item => item.id === db.id)
      if (!current || db.revision < current.revision) return
      const next = moving.has(db.id) ? { ...db, docId: current.docId } : db
      if (current.title === next.title && current.icon === next.icon && current.rowCount === next.rowCount &&
        current.revision === next.revision && current.docId === next.docId) return
      set(state => ({ databases: state.databases.map(item => item.id === db.id ? next : item) }))
    }
    const stop = session.subscribe(update)
    const committed = session.observeWrites(writer => {
      if (writer !== session || generation !== owner) return
      void api.documents.listTree(true).then(rows => {
        if (owner === generation) replaceTree(rows)
      }, report)
    })
    update()
    return () => {
      stop()
      sessions.delete(session)
      if (session.snapshot().saving) void track(session.flush().finally(committed))
      else committed()
    }
  }

  const registerCommands = (commands: DatabaseCommand[]) => registerCollectionCommands('database', commands)

  function patch(id: string, patch: UpdateDocumentInput, immediate = false) {
    if (get().busy) return
    set(state => {
      const current = state.details[id]
      const next = current && draft(current, patch, state.tags)
      const docs = state.docs.map(item => item.id !== id ? item :
        next ? toSummary(next) : draft(item, patch, state.tags))
      return { docs, details: next ? { ...state.details, [id]: next } : state.details }
    })
    queue.enqueue(id, patch, immediate)
  }

  function saveRich(input: SaveRichDocumentInput) {
    const id = input.docId
    const page = get().details[id]
    if (!page || page.deletedAt !== null) return
    const next = { ...page, content: { ...input.content, content: input.content.content ?? [] },
      plainText: input.plainText, updatedAt: Date.now(), wordCount: wordCount(input.plainText) }
    set(state => ({ details: { ...state.details, [id]: next } }))
    queue.enqueue(id, { rich: input })
  }

  function updateSettings(patch: Partial<AppSettings>) {
    if (get().busy) return
    const previous = get().settings
    const next = { ...previous, ...patch }
    set({ settings: next })
    void track(api.settings.update(patch).catch(error => {
      if (get().settings === next) set({ settings: previous })
      report(error)
    }))
  }

  async function flush() {
    try {
      await Promise.all([...operations, ...[...sessions].map(session => session.flush())])
      const results = await Promise.all([...boards.values()].map(({ session }) => session.flush()))
      boardStatus()
      if (!await queue.flushAll() || results.includes(false)) return false
      for (const [id, entry] of boards) if (!entry.users) boards.delete(id)
      return persistence ? await persistence.flush() : true
    } catch (error) {
      report(error)
      return false
    }
  }

  async function trash(id: string) {
    if (get().busy) return
    set({ busy: true })
    if (!await flush()) { set({ busy: false }); return }
    const { docs, editing, details } = get()
    const { layout, activePaneId } = split()
    const affected = branchIds(docs, id)
    set({ modal: null, docs: docs.map(doc => affected.has(doc.id) ? { ...doc, deletedAt: Date.now() } : doc) })
    try {
      await api.documents.softDelete(id)
    } catch (error) {
      set({ docs, details, busy: false })
      useSplitStore.setState({ layout, activePaneId })
      set({ editing })
      report(error)
      return
    }
    try {
      replaceTree(await api.documents.listTree(true))
      refreshRows()
    } catch (error) { report(error) }
    finally { set({ busy: false }) }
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
    const { activeTab, activeId, docs, settings, focus, busy } = get()
    if (busy) return
    const active = docs.find(doc => doc.id === activeId)
    const state = split()
    showModal(null)
    switch (command) {
      case 'palette': case 'search': case 'switcher': case 'vault': case 'templates': return showModal(command)
      case 'saveTemplate': if (activeId && active?.kind !== 'folder') showModal('saveTemplate', activeId); break
      case 'new': void createDoc(); break
      case 'newFolder': void createDoc({ kind: 'folder' }); break
      case 'tasks': select({ kind: 'tasks', id: 'tasks', refId: 'tasks', title: '今日与待办' }); break
      case 'find': {
        const { editor } = get()
        if (editor) openFind(editor)
        break
      }
      case 'typewriter': {
        if (!active || active.kind === 'folder') break
        const enabled = !get().typewriterMode || !get().editing
        set({ editing: true, typewriterMode: enabled })
        requestAnimationFrame(() => {
          const { editor, activeId: current } = get()
          if (current === activeId && editor && !editor.isDestroyed && editor.isEditable) editor.view.focus()
        })
        break
      }
      case 'child': if (active && isTreePage(active)) void createDoc({ parentId: active.id }); break
      case 'edit': {
        if (!activeId || active?.kind === 'folder') break
        const editing = !get().editing
        set({ editing })
        if (editing) queueMicrotask(() => {
          const state = get()
          const editor = state.editor
          if (state.activeId === activeId && editor && !editor.isDestroyed && editor.isEditable) editor.view.focus()
        })
        break
      }
      case 'closeTab': {
        if (activeTab) closeTab(activeTab.id)
        else if (state.layout.type === 'split') state.closePane(state.activePaneId)
        break
      }
      case 'nextTab': case 'previousTab': state.stepTab(command === 'nextTab' ? 1 : -1); break
      case 'splitRight': case 'splitDown': state.split(command === 'splitRight' ? 'horizontal' : 'vertical'); break
      case 'graph': {
        const origin = activeId ?? (activeTab?.kind === 'graph' ? activeTab.refId :
          docs.find(isTreePage)?.id ?? 'graph')
        select({ kind: 'graph', id: 'graph', refId: origin, title: '知识图谱' })
        set({ panel: 'links' })
        break
      }
      case 'trashView': select({ kind: 'trash', id: 'trash', refId: 'trash', title: '回收站' }); break
      case 'newDatabase': void createDatabase(); break
      case 'newCanvas': void createCanvas(); break
      case 'history':
        if (activeId) showModal('history', activeId)
        else set({ error: '请先打开一篇文档，再查看版本历史' })
        break
      case 'transfer': showModal('import', activeId ?? undefined); break
      case 'preferences': showModal('preferences'); break
      case 'quickCapture': void api.window.openQuickCapture().catch(report); break
      case 'favorite': if (active) patch(active.id, { isFavorite: !active.isFavorite }, true); break
      case 'save': void flush(); break
      case 'daily': void selectDate(localDateKey()); break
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
      case 'navigateBack': void navigateHistory(state.activePaneId, 'back'); break
      case 'navigateForward': void navigateHistory(state.activePaneId, 'forward'); break
      case 'duplicateDoc': if (active && isTreePage(active)) void duplicateDoc(active.id); break
      case 'manageTags': showModal('tagManager'); break
      case 'aiAssistant': {
        const ai = useCloudAiStore.getState()
        if (ai.aiSettings.enabled) ai.toggleAssistant()
        else showModal('preferences')
        break
      }
      case 'cloudSync': useCloudAiStore.getState().openAccount(); break
      case 'feedback': useCloudAiStore.getState().openFeedback({ tab: 'submit' }); break
      case 'copyMarkdown': {
        if (!activeId) break
        const detail = get().details[activeId]
        const editor = get().editor
        const doc = editor && !editor.isDestroyed
          ? (editor.getJSON() as { type: 'doc'; content?: ProseMirrorNode[] })
          : detail?.content
        if (doc) {
          const md = serializeDocToMarkdown(doc)
          void navigator.clipboard.writeText(md).catch(() => report(new Error('复制 Markdown 失败')))
        }
        break
      }
    }
  }

  return {
    ...initial, initialize, open, openInRightSplit, load, navigate: (id, blockId) => { void open(id, false, blockId) },
    scrollPosition: id => positions.get(id) ?? 0,
    rememberScroll: (id, top) => { positions.set(id, top) },
    clearPendingTreeRename: () => set({ pendingTreeRenameId: null }),
    closeTab, createDoc, duplicateDoc, renameCollection, navigateHistory, setTagsState, togglePinTag,
    acceptPage, createLinkedPage, selectDate, move, replaceTree, openDatabase, selectDatabaseView,
    createDatabase, moveDatabase, deleteDatabase, createCanvas, moveCanvas, deleteCanvas,
    refreshLibrary, applyPulledSync, refreshTasks, registerTaskCommands, openCanvas, canvasSession, registerCanvas, registerCanvasCommands,
    registerCommands, registerDatabase, patch, saveRich, savePage: id => { void queue.flush(id) },
    trash, updateSettings, flush, switchVault, showModal, run
  }
})

useWorkspace.subscribe((current, previous) => {
  if (!current.status || current.status.activeVault.id !== previous.status?.activeVault.id ||
    (current.docs === previous.docs && current.databases === previous.databases && current.canvases === previous.canvases)) return
  const before = useSplitStore.getState()
  const snapshot = reconcileLayout(before, current.docs, current.databases, current.canvases)
  if (snapshot.layout !== before.layout) useSplitStore.setState(snapshot)
  const activeDocs = new Set(current.docs.filter(d => d.deletedAt === null).map(d => d.id))
  const activeDbs = new Set(current.databases.filter(d => d.deletedAt === null).map(d => d.id))
  const activeBoards = new Set(current.canvases.filter(c => c.deletedAt === null).map(c => c.id))
  const history = useHistoryStore.getState()
  for (const pane of listLeaves(snapshot.layout)) {
    history.prune(pane.id, entry =>
      entry.kind === 'document' ? activeDocs.has(entry.refId)
        : entry.kind === 'database' ? activeDbs.has(entry.refId)
          : entry.kind === 'canvas' ? activeBoards.has(entry.refId)
            : true
    )
  }
})

export function usePage() {
  return useWorkspace(state => state.activeId ? state.details[state.activeId] : undefined)
}
