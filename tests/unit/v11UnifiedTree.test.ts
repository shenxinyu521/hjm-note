import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Connection } from '../../src/main/db/connection'
import { migrate } from '../../src/main/db/migrations'
import { DocumentRepo } from '../../src/main/db/repositories/documentRepo'
import { CanvasRepo } from '../../src/main/features/canvas/canvasRepo'
import { DatabaseRepo } from '../../src/main/features/database/databaseRepo'
import type { CanvasGraph, CanvasSummary } from '../../src/shared/contracts/canvas'
import type { DatabaseSummary } from '../../src/shared/contracts/database'
import type { MoveDocumentInput, PaneTab } from '../../src/shared/contracts/workbench'
import { uuidv7 } from '../../src/shared/ids'
import type { AppSettings, CreateDocumentInput, DocumentSummary } from '../../src/shared/types'

// The Node composite loads the renderer through Vitest, without importing DOM types.
type Item = { id: string; parentId: string | null; title: string; entityType: 'document' | 'database' | 'canvas' }
type Tree = { byId: Map<string, Item>; groups: Map<string | null, Item[]> }
type Row = { item: Item; depth: number; position: number; count: number; childCount: number; hasChildren: boolean }
const {
  filterKnowledgeTreeDocs, indexUnifiedTree, listRecentDailyDocs, visibleUnifiedRows, folderItemCounts,
  unifiedCollectionParentForDrop
} =
  await vi.importActual<{
    filterKnowledgeTreeDocs(docs: DocumentSummary[], dbs?: DatabaseSummary[], boards?: CanvasSummary[]): DocumentSummary[]
    listRecentDailyDocs(docs: DocumentSummary[]): DocumentSummary[]
    indexUnifiedTree(docs: DocumentSummary[], dbs?: DatabaseSummary[], boards?: CanvasSummary[], move?: MoveDocumentInput): Tree
    visibleUnifiedRows(tree: Tree, collapsed?: Set<string>): Row[]
    folderItemCounts(docs: DocumentSummary[], dbs: DatabaseSummary[], boards: CanvasSummary[]): Map<string, number>
    unifiedCollectionParentForDrop(tree: Tree, target: Item, zone: 'inside' | 'before' | 'after',
      source?: Item): { parentId: string | null } | null
  }>('../../src/renderer/features/workbench/treeModel')
const { shortDayTag } = await vi.importActual<{
  shortDayTag(key: string, today: string): string
}>('../../src/renderer/features/workbench/calendar')

let db: Connection
let docs: DocumentRepo
let databases: DatabaseRepo
let canvases: CanvasRepo

beforeEach(() => {
  db = new Connection(':memory:')
  migrate(db)
  docs = new DocumentRepo(db)
  databases = new DatabaseRepo({ db, documents: docs })
  canvases = new CanvasRepo({ db })
})
afterEach(() => {
  db.close()
  vi.unstubAllGlobals()
})

function catalog() {
  return indexUnifiedTree(docs.listTree(true), databases.list(), canvases.list())
}

describe('collection parents in a v2 vault', () => {
  it('creates in place and moves through folders, pages, daily notes and the root', () => {
    expect(db.all('SELECT version FROM schema_migrations ORDER BY version')).toEqual([{ version: 1 }, { version: 2 }])
    const folder = docs.create({ kind: 'folder' })
    const nested = docs.create({ kind: 'folder', parentId: folder.id })
    const page = docs.create({ parentId: folder.id })
    const daily = docs.create({ kind: 'daily' })
    const { database } = databases.create({ title: '书单', docId: folder.id })
    const { canvas } = canvases.create({ title: '导图', parentId: folder.id })
    expect(database.docId).toBe(folder.id)
    expect(canvas.parentId).toBe(folder.id)
    for (const parentId of [nested.id, null, page.id, daily.id, folder.id, null]) {
      expect(databases.update(database.id, { docId: parentId }).database.docId).toBe(parentId)
      expect(canvases.update(canvas.id, { parentId }).canvas.parentId).toBe(parentId)
      expect(databases.list()[0]?.docId).toBe(parentId)
      expect(canvases.list()[0]?.parentId).toBe(parentId)
    }
    expect(db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('rejects missing, trashed, template and database-row parents atomically on creation and update', () => {
    const folder = docs.create({ kind: 'folder' })
    const { database } = databases.create({ title: '书单', docId: folder.id })
    const { canvas } = canvases.create({ title: '导图', parentId: folder.id })
    const row = databases.createRow(database.id)
    const template = docs.create({ kind: 'template' })
    const deleted = docs.create()
    docs.softDelete(deleted.id)
    const before = [databases.list(), canvases.list()]
    for (const id of [uuidv7(), deleted.id, template.id, row.docId]) {
      const error = '上级目录不存在或已移入回收站'
      expect(() => databases.create({ title: '丢失', docId: id })).toThrow(error)
      expect(() => canvases.create({ title: '丢失', parentId: id })).toThrow(error)
      expect(() => databases.update(database.id, { title: '丢失', docId: id })).toThrow(error)
      expect(() => canvases.update(canvas.id, { title: '丢失', parentId: id })).toThrow(error)
      expect([databases.list(), canvases.list()]).toEqual(before)
    }
  })

  it('projects orphans at the root and reattaches on restore without rewriting either foreign key', () => {
    const folder = docs.create({ kind: 'folder' })
    const { database } = databases.create({ title: '阅读', docId: folder.id })
    const { canvas } = canvases.create({ title: '摘记', parentId: folder.id })
    docs.softDelete(folder.id)
    expect(databases.update(database.id, { title: '阅读计划' }).database.docId).toBe(folder.id)
    expect(canvases.update(canvas.id, { title: '摘记簿' }).canvas.parentId).toBe(folder.id)
    const orphaned = visibleUnifiedRows(catalog())
    expect(orphaned.map(row => row.item.id).sort()).toEqual([database.id, canvas.id].sort())
    expect(orphaned.every(row => row.depth === 0 && row.item.parentId === null)).toBe(true)
    docs.restore(folder.id)
    expect(catalog().groups.get(folder.id)).toHaveLength(2)
    docs.softDelete(folder.id)
    docs.permanentDelete(folder.id)
    expect(databases.list()[0]?.docId).toBeNull()
    expect(canvases.list()[0]?.parentId).toBeNull()
    expect(catalog().groups.get(null)).toHaveLength(2)
  })
})

describe('unified knowledge tree', () => {
  it('preserves ranked documents and nests both collection types in one descending update order', () => {
    const root = docs.create({ kind: 'folder' })
    const sub = docs.create({ kind: 'folder', parentId: root.id })
    const page = docs.create({ parentId: root.id })
    const note = docs.create({ kind: 'daily', parentId: page.id })
    const nested = canvases.create({ title: '分镜', parentId: sub.id }).canvas
    const table = databases.create({ title: '甲', docId: root.id }).database
    const board = canvases.create({ title: '乙', parentId: root.id }).canvas
    const latest = databases.create({ title: '丙', docId: root.id }).database
    const tables = [{ ...table, updatedAt: 10 }, { ...latest, updatedAt: 30 }]
    const boards = [nested, { ...board, updatedAt: 20 }]
    const pages = docs.listTree().reverse()
    const tree = indexUnifiedTree(pages, tables, boards)
    const group = tree.groups.get(root.id)!
    expect(group.map(item => item.id)).toEqual([sub.id, page.id, latest.id, board.id, table.id])
    expect(visibleUnifiedRows(tree, new Set([root.id]))).toMatchObject([
      { depth: 0, position: 1, count: 1, childCount: 5, hasChildren: true, item: { title: '未命名文件夹' } }
    ])
    expect(visibleUnifiedRows(tree).find(row => row.item.id === board.id))
      .toMatchObject({ depth: 1, position: 4, count: 5, childCount: 0, hasChildren: false })
    const counts = folderItemCounts(pages, tables, boards)
    expect(counts.get(root.id)).toBe(6)
    expect(counts.get(sub.id)).toBe(1)
    const projected = indexUnifiedTree(pages, tables, boards, { id: page.id, parentId: sub.id })
    expect(visibleUnifiedRows(projected).find(row => row.item.id === note.id)?.depth).toBe(3)
    expect(tree.byId.get(page.id)?.parentId).toBe(root.id)
  })

  it('filters tombstones, uses id as the tie breaker and never hides children of unavailable parents', () => {
    const template = docs.create({ kind: 'template' })
    const page = docs.create({ parentId: template.id })
    const db = databases.create({ title: ' ' }).database
    const canvas = canvases.create({ title: '' }).canvas
    const tree = indexUnifiedTree(docs.listTree(), [
      { ...db, docId: template.id, updatedAt: 100 }, { ...db, id: uuidv7(), deletedAt: 1 }
    ], [
      { ...canvas, parentId: uuidv7(), updatedAt: 100 }, { ...canvas, id: uuidv7(), deletedAt: 1 }
    ])
    expect(visibleUnifiedRows(tree).map(row => row.item.id)).toEqual([page.id, ...[db.id, canvas.id].sort().reverse()])
    expect(tree.byId.get(db.id)?.title).toBe('未命名数据库')
    expect(tree.byId.get(canvas.id)?.title).toBe('未命名白板')
  })

  it('distinguishes a root drop from a no-op and rejects nesting inside either leaf type', () => {
    const folder = docs.create({ kind: 'folder' })
    const page = docs.create({ parentId: folder.id })
    const { database } = databases.create({ title: '书单' })
    const { canvas } = canvases.create({ title: '导图', parentId: folder.id })
    const tree = catalog()
    const table = tree.byId.get(database.id)!
    const board = tree.byId.get(canvas.id)!
    const target = tree.byId.get(folder.id)!
    const child = tree.byId.get(page.id)!
    const drop = unifiedCollectionParentForDrop
    expect(drop(tree, target, 'inside', table)).toEqual({ parentId: folder.id })
    expect(drop(tree, child, 'inside', board)).toEqual({ parentId: page.id })
    expect(drop(tree, target, 'inside', board)).toBeNull()
    expect(drop(tree, board, 'inside', table)).toBeNull()
    expect(drop(tree, table, 'inside', board)).toBeNull()
    for (const zone of ['before', 'after'] as const) {
      expect(drop(tree, board, zone, table)).toEqual({ parentId: folder.id })
      expect(drop(tree, table, zone, board)).toEqual({ parentId: null })
      expect(drop(tree, target, zone, board)).toEqual({ parentId: null })
      expect(drop(tree, target, zone, table)).toBeNull()
      expect(drop(tree, child, zone, table)).toEqual({ parentId: folder.id })
    }
  })
})

interface BoardSession {
  load(): Promise<void>
  commit(graph: CanvasGraph): void
  undo(): void
  redo(): void
  flush(): Promise<boolean>
  snapshot(): { canUndo: boolean; canRedo: boolean; error?: string }
}

type WorkspaceState = {
  docs: DocumentSummary[]
  databases: DatabaseSummary[]
  canvases: CanvasSummary[]
  error: string | null
  busy: boolean
  activeId: string | null
  activeTab?: PaneTab
  tabs: string[]
  editing: boolean
  focus: boolean
  settings: AppSettings
  pendingTreeRenameId: string | null
  clearPendingTreeRename(): void
  refreshLibrary(): Promise<void>
  createDoc(input?: CreateDocumentInput, options?: { open?: boolean }): Promise<void>
  createDatabase(docId?: string | null, options?: { title?: string; open?: boolean }): Promise<DatabaseSummary | undefined>
  createCanvas(parentId?: string | null): Promise<void>
  canvasSession(id: string): BoardSession
  registerCanvas(session: BoardSession): () => void
  moveDatabase(id: string, docId: string | null): Promise<void>
  moveCanvas(id: string, parentId: string | null): Promise<void>
  deleteDatabase(id: string): Promise<void>
  deleteCanvas(id: string): Promise<void>
  run(command: 'newDatabase' | 'newCanvas'): void
  flush(): Promise<boolean>
}

async function workspace() {
  const api = {
    databases: {
      list: vi.fn(async () => databases.list()),
      create: vi.fn(async (input: Parameters<DatabaseRepo['create']>[0]) => databases.create(input)),
      update: vi.fn(async (...args: Parameters<DatabaseRepo['update']>) => databases.update(...args)),
      delete: vi.fn(async (id: string) => databases.delete(id))
    },
    canvases: {
      list: vi.fn(async () => canvases.list()),
      get: vi.fn(async (id: string) => canvases.get(id)),
      saveGraph: vi.fn(async (input: Parameters<CanvasRepo['saveGraph']>[0]) => canvases.saveGraph(input)),
      create: vi.fn(async (input: Parameters<CanvasRepo['create']>[0]) => canvases.create(input)),
      update: vi.fn(async (...args: Parameters<CanvasRepo['update']>) => canvases.update(...args)),
      delete: vi.fn(async (id: string) => canvases.delete(id))
    },
    documents: {
      listTree: vi.fn(async (includeTrash: boolean) => docs.listTree(includeTrash)),
      create: vi.fn(async (input: CreateDocumentInput) => docs.create(input))
    },
    settings: { update: vi.fn(async (patch: Partial<AppSettings>) => patch) },
    tags: { list: async () => [] },
    vault: { getStatus: async () => null }
  }
  vi.stubGlobal('window', { hjmnote: api })
  vi.resetModules()
  const { useWorkspace } = await vi.importActual<{
    useWorkspace: { getState(): WorkspaceState; setState(patch: Partial<WorkspaceState>): void }
  }>('../../src/renderer/stores/workspaceStore')
  await useWorkspace.getState().refreshLibrary()
  return { api, state: useWorkspace.getState, set: useWorkspace.setState }
}

describe('workspace collection operations', () => {
  it.each([
    { focus: false, sidebarOpen: true },
    { focus: false, sidebarOpen: false },
    { focus: true, sidebarOpen: true }
  ])('requests inline folder naming without leaving the editor (focus=$focus, sidebar=$sidebarOpen)', async ({ focus, sidebarOpen }) => {
    const { api, state, set } = await workspace()
    await state().createDoc({ title: '研究笔记' })
    const { activeId, activeTab, tabs, settings } = state()
    expect(activeTab).toMatchObject({ kind: 'document', title: '研究笔记' })
    expect(state().pendingTreeRenameId).toBeNull()
    set({ focus, settings: { ...settings, sidebarOpen } })
    const id = uuidv7()
    const creating = state().createDoc({ id, kind: 'folder', parentId: activeId })
    expect(state()).toMatchObject({ activeId, activeTab, tabs, editing: true, pendingTreeRenameId: id,
      focus: false, settings: { sidebarOpen: true } })
    expect(api.settings.update).toHaveBeenCalledTimes(focus || !sidebarOpen ? 1 : 0)
    state().clearPendingTreeRename()
    await creating
    expect(state()).toMatchObject({ activeId, activeTab, tabs, editing: true, pendingTreeRenameId: null })
    expect(docs.get(id)).toMatchObject({ kind: 'folder', title: '', parentId: activeId })
  })

  it('allows an explicit request to open a newly created folder', async () => {
    const { state } = await workspace()
    const id = uuidv7()
    await state().createDoc({ id, kind: 'folder' }, { open: true })
    expect(state()).toMatchObject({ activeId: id, editing: false, pendingTreeRenameId: null })
  })

  it('creates a named database in place and returns the persisted summary without changing tabs', async () => {
    const { api, state } = await workspace()
    await state().createDoc({ title: '实验笔记' })
    const { activeId, activeTab, tabs } = state()
    const creating = state().createDatabase(activeId, { title: '  实验排期  ', open: false })
    const draft = state().databases[0]!
    expect(draft).toMatchObject({ docId: activeId, title: '实验排期', rowCount: 0 })
    expect(api.databases.create).toHaveBeenCalledExactlyOnceWith({
      id: draft.id, title: '实验排期', icon: draft.icon, docId: activeId
    })
    expect(state().activeTab).toBe(activeTab)
    const created = await creating
    expect(created).toEqual(databases.get(draft.id)!.database)
    expect(state().databases[0]).toBe(created)
    expect(state()).toMatchObject({ activeId, activeTab, tabs, editing: true })
    const blank = await state().createDatabase()
    expect(blank).toMatchObject({ title: '', docId: null })
    expect(state().activeTab).toMatchObject({ kind: 'database', refId: blank!.id })
  })

  it('skips creation while busy and removes only the failed database draft', async () => {
    const existing = databases.create({ title: '保留' }).database
    const { api, state, set } = await workspace()
    set({ busy: true })
    expect(await state().createDatabase()).toBeUndefined()
    expect(api.databases.create).not.toHaveBeenCalled()
    set({ busy: false })
    expect(await state().createDatabase(uuidv7(), { title: '丢失', open: false })).toBeUndefined()
    expect(state().databases).toEqual([existing])
    expect(state().error).toContain('上级目录')
  })

  it('discards an in-flight placeholder if the workspace becomes busy before the response', async () => {
    const { state, set } = await workspace()
    const creating = state().createDatabase()
    expect(state().databases).toHaveLength(1)
    set({ busy: true })
    expect(await creating).toBeUndefined()
    expect(state().databases).toHaveLength(0)
    expect(state().activeTab).toBeUndefined()
  })

  it('projects placeholders under the chosen parent and keeps global commands at the root', async () => {
    const folder = docs.create({ kind: 'folder' })
    const { api, state } = await workspace()
    const table = state().createDatabase(folder.id)
    const board = state().createCanvas(folder.id)
    expect(state().databases[0]?.docId).toBe(folder.id)
    expect(state().canvases[0]?.parentId).toBe(folder.id)
    await Promise.all([table, board])
    expect(databases.list()).toEqual(state().databases)
    expect(canvases.list()).toEqual(state().canvases)
    state().run('newDatabase')
    state().run('newCanvas')
    expect(await state().flush()).toBe(true)
    expect(api.databases.create).toHaveBeenLastCalledWith(expect.objectContaining({ docId: null }))
    expect(api.canvases.create).toHaveBeenLastCalledWith(expect.objectContaining({ parentId: null }))
    await state().createDatabase(uuidv7())
    await state().createCanvas(uuidv7())
    expect(state().databases).toHaveLength(2)
    expect(state().canvases).toHaveLength(2)
    expect(state().error).toContain('上级目录')
  })

  it('serializes consecutive moves and rolls back only the failed destination, preserving newer edits', async () => {
    const folder = docs.create({ kind: 'folder' })
    const { database } = databases.create({ title: '阅读' })
    const { canvas } = canvases.create({ title: '导图' })
    const { state, set } = await workspace()
    const first = state().moveDatabase(database.id, folder.id)
    expect(state().databases[0]?.docId).toBe(folder.id)
    const missing = uuidv7()
    const second = state().moveDatabase(database.id, missing)
    const board = state().moveCanvas(canvas.id, missing)
    expect(state().databases[0]?.docId).toBe(missing)
    expect(state().canvases[0]?.parentId).toBe(missing)
    set({ canvases: [{ ...state().canvases[0]!, title: '仍在编辑' }] })
    await Promise.all([first, second, board])
    expect(state().databases[0]).toEqual(databases.get(database.id)?.database)
    expect(state().databases[0]?.docId).toBe(folder.id)
    expect(state().canvases[0]).toMatchObject({ title: '仍在编辑', parentId: null })
    expect(state().error).toContain('上级目录')
  })

  it('retains canvas undo across moves without allowing a graph to overwrite another writer', async () => {
    const folder = docs.create({ kind: 'folder' })
    const { canvas } = canvases.create({ title: '分镜' })
    const { state } = await workspace()
    const session = state().canvasSession(canvas.id)
    const stop = state().registerCanvas(session)
    await session.load()
    session.commit({ nodes: [{
      id: uuidv7(), kind: 'sticky', canvasId: canvas.id, x: 0, y: 0, width: 100, height: 100, zIndex: 0,
      data: { text: '保留编辑历史' }, refDocId: null, refBlockId: null, updatedAt: 1
    }], edges: [] })
    await state().moveCanvas(canvas.id, folder.id)
    expect(canvases.get(canvas.id)?.nodes).toHaveLength(1)
    await state().moveCanvas(canvas.id, null)
    expect(session.snapshot().canUndo).toBe(true)
    session.undo()
    expect(await session.flush()).toBe(true)
    expect(canvases.get(canvas.id)?.nodes).toEqual([])
    await state().moveCanvas(canvas.id, folder.id)
    expect(session.snapshot().canRedo).toBe(true)
    session.redo()
    expect(await session.flush()).toBe(true)
    expect(canvases.get(canvas.id)?.nodes).toHaveLength(1)
    await state().moveCanvas(canvas.id, null)
    const external = canvases.update(canvas.id, { title: '其他窗口' })
    session.undo()
    expect(await session.flush()).toBe(false)
    expect(session.snapshot().error).toContain('其他窗口')
    expect(canvases.get(canvas.id)).toEqual(external)
    stop()
  })

  it('keeps optimistic parents and new items visible across concurrent and late library reads', async () => {
    const folder = docs.create({ kind: 'folder' })
    const { canvas } = canvases.create({ title: '导图' })
    const { api, state } = await workspace()
    const gate = Promise.withResolvers<void>()
    api.databases.create.mockImplementationOnce(async input => {
      await gate.promise
      return databases.create(input)
    })
    api.canvases.update.mockImplementationOnce(async (...args) => {
      await gate.promise
      return canvases.update(...args)
    })
    const create = state().createDatabase(folder.id)
    const move = state().moveCanvas(canvas.id, folder.id)
    await state().refreshLibrary()
    expect(state().databases[0]?.docId).toBe(folder.id)
    expect(state().canvases[0]?.parentId).toBe(folder.id)

    const read = Promise.withResolvers<CanvasSummary[]>()
    api.canvases.list.mockReturnValueOnce(read.promise)
    const late = state().refreshLibrary()
    gate.resolve()
    await Promise.all([create, move])
    read.resolve([canvas])
    await late
    expect(state().databases).toEqual(databases.list())
    expect(state().canvases).toEqual(canvases.list())
    canvases.delete(canvas.id)
    await state().refreshLibrary()
    expect(state().canvases).toEqual([])
  })

  it('refreshes external changes and row tombstones, and distinguishes delete failures from later read failures', async () => {
    const { database } = databases.create({ title: '档案' })
    const row = databases.createRow(database.id, { title: '记录' })
    const { api, state } = await workspace()
    const { canvas } = canvases.create({ title: '从其他窗口添加' })
    await state().refreshLibrary()
    expect(state().canvases).toEqual([canvas])
    api.databases.delete.mockRejectedValueOnce(new Error('无法删除'))
    await state().deleteDatabase(database.id)
    expect(state().databases).toEqual(databases.list())
    expect(state().error).toBe('无法删除')
    expect(state().busy).toBe(false)
    await state().deleteDatabase(database.id)
    expect(state().databases).toEqual([])
    expect(state().docs.find(doc => doc.id === row.docId)?.deletedAt).toEqual(expect.any(Number))
    expect(api.documents.listTree).toHaveBeenLastCalledWith(true)
    api.canvases.list.mockRejectedValueOnce(new Error('无法刷新'))
    await state().deleteCanvas(canvas.id)
    expect(state().canvases).toEqual([])
    expect(state().error).toBe('无法刷新')
    expect(state().busy).toBe(false)
    expect(canvases.list()).toEqual([])
  })

  it('keeps auto-created root daily notes out of the knowledge directory while listing them newest-first in the daily hub', () => {
    const folder = docs.create({ kind: 'folder', title: '年度复盘' })
    const regular = docs.create({ title: '产品笔记' })
    const rootDailyA = docs.create({ kind: 'daily', dailyKey: '2026-12-25', title: '2026-12-25' })
    const rootDailyB = docs.create({ kind: 'daily', dailyKey: '2026-12-28', title: '2026-12-28' })
    const filedDaily = docs.create({ kind: 'daily', dailyKey: '2026-12-26', title: '2026-12-26', parentId: folder.id })
    const parentDaily = docs.create({ kind: 'daily', dailyKey: '2026-12-27', title: '2026-12-27' })
    const childCanvas = canvases.create({ title: '复盘白板', parentId: parentDaily.id }).canvas
    const trashedDaily = docs.create({ kind: 'daily', dailyKey: '2026-12-24', title: '2026-12-24' })
    docs.softDelete(trashedDaily.id)

    const allDocs = docs.listTree(true)
    const knowledgeIds = filterKnowledgeTreeDocs(allDocs, databases.list(), [childCanvas]).map(doc => doc.id)
    expect(knowledgeIds).toContain(folder.id)
    expect(knowledgeIds).toContain(regular.id)
    expect(knowledgeIds).toContain(filedDaily.id)
    expect(knowledgeIds).toContain(parentDaily.id)
    expect(knowledgeIds).not.toContain(rootDailyA.id)
    expect(knowledgeIds).not.toContain(rootDailyB.id)
    expect(knowledgeIds).not.toContain(trashedDaily.id)

    const recentKeys = listRecentDailyDocs(allDocs).map(doc => doc.dailyKey)
    expect(recentKeys).toEqual(['2026-12-28', '2026-12-27', '2026-12-26', '2026-12-25'])
    expect(shortDayTag('2026-12-28', '2026-12-28')).toBe('今天')
    expect(shortDayTag('2026-12-27', '2026-12-28')).toBe('昨天')
    expect(shortDayTag('2026-12-25', '2026-12-28')).toBe('周五')
  })
})
