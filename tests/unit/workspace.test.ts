import { afterEach, expect, it, vi } from 'vitest'
import { activate, branchIds, closeTabs, draft, placeholder, toSummary } from '../../src/renderer/stores/documentState'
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
