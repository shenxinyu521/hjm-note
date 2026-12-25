import { afterEach, expect, it, vi } from 'vitest'
import { activate, branchIds, closeTabs, draft, placeholder, toSummary } from '../../src/renderer/stores/documentState'
import { createPreviewLoader, previewTarget } from '../../src/renderer/features/workbench/linkPreview'
import { documentTab, isTreePage, reconcileLayout, selectedTab } from '../../src/renderer/stores/workspaceLayout'
import { createInitialLayout, listLeaves, openTabInPane, splitPane, workbenchLayoutSchema } from '../../src/shared/contracts/workbench'
import { markdownToRichDoc } from '../../src/shared/contracts/editor'
import { SaveQueue, type SaveState } from '../../src/renderer/stores/saveQueue'
import type { DocumentDetail, UpdateDocumentInput } from '../../src/shared/types'

afterEach(() => { vi.useRealTimers() })

it('coalesces title and text into one debounced update and can flush before its deadline', async () => {
  vi.useFakeTimers()
  const doc = placeholder({}, [], [])
  const persist = vi.fn(async (_id: string, patch: UpdateDocumentInput) => draft(doc, patch, []))
  const queue = new SaveQueue(persist, vi.fn())
  queue.enqueue(doc.id, { title: '新标题' })
  queue.enqueue(doc.id, { plainText: '输入' })
  queue.enqueue(doc.id, { plainText: '输入到最后' })
  expect(queue.hasChanges(doc.id)).toBe(true)
  await vi.advanceTimersByTimeAsync(279)
  expect(persist).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(persist).toHaveBeenCalledExactlyOnceWith(doc.id, { title: '新标题', plainText: '输入到最后' })
  expect(queue.hasChanges(doc.id)).toBe(false)
  queue.enqueue(doc.id, { plainText: '关闭窗口' })
  expect(await queue.flushAll()).toBe(true)
  await vi.advanceTimersByTimeAsync(500)
  expect(persist).toHaveBeenCalledTimes(2)
})

it('serializes in-flight edits and never applies an older response on top of a draft', async () => {
  const doc = placeholder({ title: 'Title' }, [], [])
  const first = Promise.withResolvers<DocumentDetail>()
  const saved: string[] = []
  const persist = vi.fn(async (_id: string, patch: UpdateDocumentInput) => draft(doc, patch, []))
    .mockReturnValueOnce(first.promise)
  const queue = new SaveQueue(persist, ({ document }) => { if (document) saved.push(document.plainText) })
  queue.enqueue(doc.id, { plainText: 'old' }, true)
  queue.enqueue(doc.id, { plainText: 'new' })
  const closing = queue.flushAll()
  expect(persist).toHaveBeenCalledTimes(1)
  first.resolve({ ...doc, plainText: 'old' })
  expect(await closing).toBe(true)
  expect(saved).toEqual(['new'])
  expect(persist).toHaveBeenCalledTimes(2)
  expect(queue.hasChanges(doc.id)).toBe(false)
})

it('keeps failed drafts separate, merges newer fields on retry and reports the blocked close', async () => {
  const page = placeholder({}, [], [])
  const second = placeholder({}, [page], [])
  const failure = Promise.withResolvers<DocumentDetail>()
  const events: SaveState[] = []
  const persist = vi.fn(async (_id: string, patch: UpdateDocumentInput) => draft(page, patch, []))
    .mockReturnValueOnce(failure.promise)
  const queue = new SaveQueue(persist, ({ state }) => events.push(state))
  queue.enqueue(page.id, { title: 'New title', plainText: 'Draft' }, true)
  queue.enqueue(page.id, { plainText: 'Updated' })
  queue.enqueue(second.id, { title: 'Other' })
  const close = queue.flushAll()
  failure.reject(new Error('disk full'))
  expect(await close).toBe(false)
  expect(queue.hasChanges(page.id)).toBe(true)
  expect(queue.hasChanges(second.id)).toBe(false)
  expect(events).toContain('failed')
  expect(await queue.flushAll()).toBe(true)
  expect(persist).toHaveBeenLastCalledWith(page.id, { title: 'New title', plainText: 'Updated' })
  expect(events.at(-1)).toBe('saved')
})

it('optimistically mirrors summary, tags, tab ordering and nested branch removal', () => {
  const a = placeholder({ title: '首页' }, [], [])
  const b = placeholder({ parentId: a.id }, [a], [])
  const c = placeholder({ parentId: b.id }, [a, b], [])
  const d = placeholder({ title: 'Page' }, [a, b, c], [])
  const summary = toSummary(draft(a, { title: '文档', plainText: 'Hello 你好', tagNames: ['想法'] }, []))
  expect(summary).toMatchObject({ title: '文档', wordCount: 3, tags: [{ name: '想法' }] })
  expect(summary).not.toHaveProperty('plainText')
  const branch = branchIds([c, b, a, d], a.id)
  expect([...branch]).toEqual([a.id, b.id, c.id])
  const tabs = [a.id, c.id, b.id, d.id]
  expect(activate(tabs, b.id, c.id)).toEqual(tabs)
  expect(activate(tabs, b.id, 'search', true)).toEqual([a.id, c.id, 'search', d.id])
  expect(closeTabs(tabs, b.id, branch)).toEqual({ tabs: [d.id], activeId: d.id })
  expect(closeTabs([a.id], a.id, branch)).toEqual({ tabs: [], activeId: null })
})

it('keeps edits made during a failed create and retries with the same client-generated UUID', async () => {
  const first = Promise.withResolvers<DocumentDetail>()
  const create = vi.fn(async (input: Parameters<typeof placeholder>[0]) => placeholder(input, [], []))
    .mockReturnValueOnce(first.promise)
  const tags = { list: vi.fn(async () => []) }
  const vault = { getStatus: vi.fn(async () => null), switchVault: vi.fn() }
  vi.stubGlobal('window', { hjmnote: { documents: { create }, tags, vault } })
  vi.resetModules()
  try {
    const { useWorkspace } = await import('../../src/renderer/stores/workspaceStore')
    const creating = useWorkspace.getState().createDoc()
    const id = useWorkspace.getState().activeId!
    useWorkspace.getState().patch(id, { title: '待写入', plainText: '草稿正文' })
    first.reject(new Error('disk full'))
    await creating
    expect(useWorkspace.getState().saves[id]).toBe('failed')
    expect(useWorkspace.getState().error).toBe('disk full')
    expect(useWorkspace.getState().details[id]?.plainText).toBe('草稿正文')
    expect(useWorkspace.getState().docs).toHaveLength(1)
    create.mockRejectedValueOnce(new Error('disk full'))
    await useWorkspace.getState().switchVault('/other', false)
    expect(vault.switchVault).not.toHaveBeenCalled()
    useWorkspace.getState().patch(id, { plainText: '最后的修改' })
    expect(await useWorkspace.getState().flush()).toBe(true)
    expect(create).toHaveBeenLastCalledWith({ id, title: '待写入', plainText: '最后的修改' })
    expect(useWorkspace.getState().details[id]?.plainText).toBe('最后的修改')
    expect(useWorkspace.getState().saves[id]).toBeUndefined()
    expect(useWorkspace.getState().error).toBeNull()
    expect(useWorkspace.getState().docs).toHaveLength(1)
    useWorkspace.getState().closeTab(id)
    expect(useWorkspace.getState().details[id]).toBeUndefined()
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})

it('returns to the previous document when a search result cannot be loaded, then allows retry', async () => {
  const first = placeholder({ title: '原文档' }, [], [])
  const target = placeholder({ title: '搜索结果' }, [first], [])
  const read = vi.fn(async () => target).mockRejectedValueOnce(new Error('读取失败'))
  vi.stubGlobal('window', { hjmnote: { documents: { get: read } } })
  vi.resetModules()
  try {
    const { useWorkspace } = await import('../../src/renderer/stores/workspaceStore')
    useWorkspace.setState({
      docs: [first, target].map(toSummary), tabs: [first.id], activeId: first.id,
      details: { [first.id]: first }, editing: true
    })
    await useWorkspace.getState().open(target.id, true)
    expect(useWorkspace.getState()).toMatchObject({
      activeId: first.id, editing: true, tabs: [first.id], details: { [first.id]: first }, error: '读取失败'
    })
    await useWorkspace.getState().open(target.id, true)
    expect(useWorkspace.getState()).toMatchObject({
      activeId: target.id, editing: false, tabs: [target.id], details: { [target.id]: target }, error: null
    })
    expect(useWorkspace.getState().details[first.id]).toBeUndefined()
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})

it('opens the first visible tree page while still allowing full row documents in restored panes', () => {
  const draft = placeholder({ title: '笔记' }, [], [])
  const row = placeholder({ title: '计划', kind: 'database_row' }, [], [])
  const template = placeholder({ kind: 'template' }, [], [])
  const daily = placeholder({ kind: 'daily', dailyKey: '2026-01-20' }, [], [])
  const docs = [template, row, { ...draft, deletedAt: 1 }, daily]
  expect(docs.filter(isTreePage)).toEqual([daily])
  expect(selectedTab(reconcileLayout(null, docs, []))?.refId).toBe(daily.id)
  const layout = createInitialLayout(documentTab(row))
  const restored = reconcileLayout({ layout, activePaneId: layout.id }, docs, [])
  expect(restored.layout).toBe(layout)
  expect(selectedTab(restored)?.refId).toBe(row.id)
})

it('includes folder tabs, prefers an ordinary page on first open and restores the tasks tab', () => {
  const folder = placeholder({ title: '笔记夹', kind: 'folder' }, [], [])
  const page = placeholder({ title: '笔记', parentId: folder.id }, [], [])
  const daily = placeholder({ kind: 'daily' }, [], [])
  const docs = [folder, daily, page]
  expect(docs.filter(isTreePage)).toEqual(docs)
  expect(selectedTab(reconcileLayout(null, docs, []))?.refId).toBe(page.id)
  expect(selectedTab(reconcileLayout(null, [folder], []))).toBeUndefined()
  const root = createInitialLayout(documentTab(folder))
  const layout = openTabInPane(root, root.id, { kind: 'tasks', id: 'tasks', refId: 'tasks' })
  const restored = reconcileLayout(workbenchLayoutSchema.parse({ layout, activePaneId: root.id }), docs, [])
  expect(selectedTab(restored)).toMatchObject({ kind: 'tasks', title: '今日与待办' })
  expect(listLeaves(restored.layout)[0]?.tabs[0]).toEqual(documentTab(folder))
})

it('updates both copies of a title without changing tab IDs and prunes only invalid branches', () => {
  const a = placeholder({ title: 'A' }, [], [])
  const b = placeholder({ title: 'B' }, [], [])
  const first = createInitialLayout(documentTab(a))
  const left = openTabInPane(first, first.id, documentTab(b))
  const split = splitPane(left, first.id, 'horizontal', { ...documentTab(a), id: 'copy' })
  const snapshot = { layout: split.root, activePaneId: split.newPaneId }
  const renamed = reconcileLayout(snapshot, [{ ...a, title: '新标题' }, b], [])
  expect(listLeaves(renamed.layout).map(pane => pane.tabs[0]?.title)).toEqual(['新标题', '新标题'])
  expect(selectedTab(renamed)?.id).toBe('copy')
  const pruned = reconcileLayout(renamed, [{ ...a, deletedAt: 123 }, b], [])
  expect(pruned.layout.type).toBe('leaf')
  expect(pruned.activePaneId).toBe(first.id)
  expect(selectedTab(pruned)?.id).toBe(b.id)
  expect(workbenchLayoutSchema.safeParse(pruned).success).toBe(true)
  const empty = reconcileLayout(pruned, [], [])
  expect(selectedTab(empty)).toBeUndefined()
  expect(workbenchLayoutSchema.safeParse(empty).success).toBe(true)
})

it('keeps canvas copies, refreshes titles and closes only panes pointing to missing or deleted boards', () => {
  const board = { id: 'board', title: '手稿', icon: null, parentId: null, viewport: { x: 0, y: 0, zoom: 1 },
    nodeCount: 2, createdAt: 0, updatedAt: 0, deletedAt: null, revision: 1 }
  const page = placeholder({ title: '正文' }, [], [])
  const first = createInitialLayout(documentTab(page))
  const tab = { kind: 'canvas' as const, id: 'canvas-a', refId: board.id, title: '旧标题' }
  const root = openTabInPane(first, first.id, tab)
  const split = splitPane(root, first.id, 'horizontal', { ...tab, id: 'canvas-b' })
  const snapshot = { layout: split.root, activePaneId: split.newPaneId }
  const restored = reconcileLayout(snapshot, [page], [], [board])
  expect(listLeaves(restored.layout).map(leaf => leaf.tabs.at(-1)?.title)).toEqual(['手稿', '手稿'])
  expect(selectedTab(restored)?.id).toBe('canvas-b')
  expect(selectedTab(reconcileLayout(restored, [page], [], [{ ...board, title: ' ' }]))?.title).toBe('未命名白板')
  for (const boards of [[], [{ ...board, deletedAt: 1 }]]) {
    const pruned = reconcileLayout(restored, [page], [], boards)
    expect(pruned.layout.type).toBe('leaf')
    expect(pruned.activePaneId).toBe(first.id)
    expect(selectedTab(pruned)?.refId).toBe(page.id)
  }
})

it('retains graph and trash tools when a database disappears from a persisted layout', () => {
  const db = { ...placeholder({ title: '书目' }, [], []), docId: null, rowCount: 1, description: null }
  const first = createInitialLayout({ kind: 'graph', id: 'g', refId: 'graph' })
  const trash = openTabInPane(first, first.id, { kind: 'trash', id: 't', refId: 'trash' })
  const layout = openTabInPane(trash, first.id, { kind: 'database', id: db.id, refId: db.id })
  const restored = reconcileLayout({ layout, activePaneId: first.id }, [], [db])
  expect(selectedTab(restored)?.title).toBe('书目')
  const after = reconcileLayout(restored, [], [])
  expect(listLeaves(after.layout)[0]!.tabs.map(tab => tab.title)).toEqual(['知识图谱', '回收站'])
  expect(selectedTab(after)?.kind).toBe('trash')
})

it('keeps the newest rich draft and metadata together through a failed close and retry', async () => {
  const page = placeholder({}, [], [])
  const input = (plainText: string) => ({ docId: page.id, content: markdownToRichDoc(plainText), plainText })
  const persist = vi.fn(async () => page).mockRejectedValueOnce(new Error('disk full'))
  const queue = new SaveQueue(persist, vi.fn())
  queue.enqueue(page.id, { title: '先写标题' })
  queue.enqueue(page.id, { rich: input('第一份草稿') })
  expect(await queue.flushAll()).toBe(false)
  const rich = input('第二份草稿')
  queue.enqueue(page.id, { rich })
  expect(await queue.flushAll()).toBe(true)
  expect(persist).toHaveBeenLastCalledWith(page.id, { title: '先写标题', rich })
  expect(queue.hasChanges(page.id)).toBe(false)
})

it('resolves wiki titles locally and caches only live previews for the current document snapshot', async () => {
  const first = placeholder({ title: 'Café', plainText: '初稿' }, [], [])
  const other = placeholder({ title: 'Café' }, [], [])
  const deleted = { ...first, deletedAt: 123 }
  expect(previewTarget([other, first], undefined, ' CAFE\u0301 ')).toBe(first.id < other.id ? first : other)
  expect(previewTarget([first, other], other.id, '旧标题')).toBe(other)
  expect(previewTarget([deleted], first.id)).toBeUndefined()
  const get = vi.fn(async () => first).mockRejectedValueOnce(new Error('读取失败'))
  const load = createPreviewLoader(get)
  await expect(load(first)).rejects.toThrow('读取失败')
  const preview = await load(first)
  expect(preview).toMatchObject({ title: 'Café', excerpt: '初稿' })
  expect(preview).not.toHaveProperty('blocks')
  expect(await load(first)).toBe(preview)
  expect(get).toHaveBeenCalledTimes(2)
  const edited = { ...first, revision: 2, plainText: '修订稿' }
  get.mockResolvedValueOnce(edited)
  expect(await load(edited)).toMatchObject({ excerpt: '修订稿' })
  expect(get).toHaveBeenCalledTimes(3)
  const legacy = { ...edited, revision: 3, plainText: '## 标题\n\n**阅读** [[索引|目录]] 或 [跳转](action:new)' }
  get.mockResolvedValueOnce(legacy)
  expect((await load(legacy))?.excerpt).toBe('标题\n阅读 目录 或 跳转')
})

it('registers /database and preserves view targets while repairing copied block IDs', async () => {
  vi.stubGlobal('window', { hjmnote: {} })
  try {
    const { getSchema } = await import('@tiptap/react')
    const { EditorState } = await import('@tiptap/pm/state')
    const { createBaseExtensions, BlockIdExtension } = await import('../../src/renderer/features/editor/extensions')
    const { EmbeddedDatabaseExtension } = await import('../../src/renderer/features/editor/EmbeddedDatabaseExtension')
    const { filterCommands } = await import('../../src/renderer/features/editor/commands')
    const { uuidv7 } = await import('../../src/shared/ids')
    const { richBlockDocSchema } = await import('../../src/shared/contracts/editor')
    expect(filterCommands('database').map(item => item.slice(0, 2))).toEqual([['database', '嵌入数据库']])
    const schema = getSchema(createBaseExtensions([EmbeddedDatabaseExtension]))
    const attrs = { blockId: uuidv7(), databaseId: uuidv7(), viewId: uuidv7(), title: '文献' }
    const block = schema.nodes.embeddedDatabase!.create(attrs)
    const extension = BlockIdExtension.config as { addProseMirrorPlugins(): import('@tiptap/pm/state').Plugin[] }
    const state = EditorState.create({ doc: schema.node('doc', {}, [block]), plugins: extension.addProseMirrorPlugins() })
    const next = state.apply(state.tr.insert(0, block))
    const [copy, original] = richBlockDocSchema.parse(next.doc.toJSON()).content!
    expect(original?.attrs).toMatchObject(attrs)
    expect(copy?.attrs?.blockId).not.toBe(attrs.blockId)
    expect(copy?.attrs).toMatchObject({ databaseId: attrs.databaseId, viewId: attrs.viewId })
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})
