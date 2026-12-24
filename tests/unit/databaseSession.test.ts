import { describe, expect, it, vi } from 'vitest'
import type {
  DatabaseApi, DatabaseDetail, DatabaseProperty, DatabaseRowRecord, DatabaseView
} from '../../src/shared/contracts/database'
import { uuidv7 } from '../../src/shared/ids'
import { DatabaseSession } from '../../src/shared/formula/databaseSession'
import { changeMonth, monthGrid, monthLabel, shortDate } from '../../src/shared/formula/calendar'

const meta = { createdAt: 1, updatedAt: 1, revision: 1, deletedAt: null }
const id = uuidv7()
const entity = { ...meta, databaseId: id, rank: 'a0' }
const title: DatabaseProperty = { ...entity, id: uuidv7(), name: '标题', type: 'title', config: {} }
const count: DatabaseProperty = { ...entity, rank: 'a1', id: uuidv7(), name: '数量', type: 'number', config: {} }
const table: DatabaseView = { ...entity, id: uuidv7(), name: '记录', type: 'table', config: {} }
const initial: DatabaseRowRecord = {
  ...entity, id: uuidv7(), docId: uuidv7(), title: '原始', values: { [count.id]: 2 }, icon: null
}
const first: DatabaseDetail = {
  database: { ...meta, id, title: '任务', docId: null, description: null, icon: null, rowCount: 1 },
  properties: [title, count], rows: [initial], views: [table]
}

function sessionWith(overrides: Partial<DatabaseApi>) {
  const unexpected = async (): Promise<never> => { throw new Error('意外的数据库操作') }
  return new DatabaseSession({
    get: async () => first, list: unexpected, create: unexpected, update: unexpected, delete: unexpected,
    addProperty: unexpected, updateProperty: unexpected, deleteProperty: unexpected, addView: unexpected,
    updateView: unexpected, deleteView: unexpected, createRow: unexpected, updateRow: unexpected,
    deleteRow: unexpected, moveRow: unexpected, ...overrides
  }, id)
}

describe('optimistic database sessions', () => {
  it('ignores a late refresh and rebases a newer value edit after a rejected rename', async () => {
    const stale = Promise.withResolvers<DatabaseDetail>()
    const rename = Promise.withResolvers<DatabaseRowRecord>()
    const quantity = Promise.withResolvers<DatabaseRowRecord>()
    const update = vi.fn<DatabaseApi['updateRow']>().mockImplementationOnce(() => rename.promise)
      .mockImplementationOnce(() => quantity.promise)
    const session = sessionWith({ get: vi.fn<DatabaseApi['get']>().mockResolvedValueOnce(first)
      .mockReturnValueOnce(stale.promise), updateRow: update })
    const changes = vi.fn()
    const unsubscribe = session.subscribe(changes)
    await session.load()
    const refresh = session.load()
    const row = () => session.snapshot().detail!.rows[0]!
    session.updateRow(initial.id, { title: '草稿' })
    session.updateRow(initial.id, { values: { [count.id]: 4 } })
    expect(row()).toMatchObject({ title: '草稿', values: { [count.id]: 4 } })
    expect(update).toHaveBeenCalledOnce()
    stale.resolve(first)
    await refresh
    expect(row().title).toBe('草稿')
    rename.reject(new Error('磁盘已满'))
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    expect(row()).toMatchObject({ title: '原始', values: { [count.id]: 4 } })
    quantity.resolve({ ...initial, values: { [count.id]: 4 }, revision: 2 })
    await session.flush()
    expect(session.snapshot()).toMatchObject({ error: '磁盘已满', saving: false })
    expect(row().revision).toBe(2)
    expect(changes).toHaveBeenCalled()
    unsubscribe()
    changes.mockClear()
    session.dismiss()
    expect(changes).not.toHaveBeenCalled()
    expect(session.snapshot().error).toBeNull()
    expect(first.rows[0]?.values[count.id]).toBe(2)
  })

  it('uses one provisional row/document identity through immediate typing, moving and deletion', async () => {
    const create = Promise.withResolvers<DatabaseRowRecord>()
    const createRow = vi.fn<DatabaseApi['createRow']>().mockReturnValue(create.promise)
    const updateRow = vi.fn<DatabaseApi['updateRow']>()
    const moveRow = vi.fn<DatabaseApi['moveRow']>()
    const session = sessionWith({ createRow, updateRow, moveRow, deleteRow: async () => ({ ok: true }) })
    await session.load()
    const rowId = session.createRow({ [count.id]: 8 })
    const draft = session.snapshot().detail!.rows[1]!
    expect(createRow).toHaveBeenCalledWith(id, { id: rowId, docId: draft.docId, values: draft.values })
    expect(session.isPersisted(rowId)).toBe(false)
    updateRow.mockResolvedValue({ ...draft, title: '输入中', revision: 2 })
    moveRow.mockResolvedValue({ ...draft, title: '输入中', rank: 'Zz', revision: 3 })
    session.updateRow(rowId, { title: '输入中' })
    session.moveRow(rowId, { beforeRowId: initial.id })
    expect(session.snapshot().detail?.rows[0]?.title).toBe('输入中')
    expect(updateRow).not.toHaveBeenCalled()
    create.resolve(draft)
    await session.flush()
    expect(session.isPersisted(rowId)).toBe(true)
    expect(session.snapshot().detail?.rows[0]?.revision).toBe(3)
    session.deleteRow(rowId)
    expect(session.snapshot().detail?.database.rowCount).toBe(1)
    await session.flush()
    expect(session.isPersisted(rowId)).toBe(false)
  })

  it('skips dependent edits when creation fails and still saves unrelated edits', async () => {
    const save = vi.fn<DatabaseApi['updateRow']>().mockResolvedValue({ ...initial, title: '生效' })
    const session = sessionWith({ createRow: async () => { throw new Error('新增失败') }, updateRow: save })
    await session.load()
    const draft = session.createRow()
    session.updateRow(draft, { title: '不会写入' })
    session.updateRow(initial.id, { title: '生效' })
    await session.flush()
    expect(save).toHaveBeenCalledOnce()
    expect(save).toHaveBeenCalledWith(initial.id, { title: '生效' })
    expect(session.snapshot().detail?.rows).toEqual([{ ...initial, title: '生效' }])
    expect(session.snapshot().error).toBeTruthy()
  })

  it('refreshes a second mounted workspace after writes, without overwriting drafts or notifying after unmount', async () => {
    let stored = first
    const get = vi.fn(async () => stored)
    const main = sessionWith({
      get,
      updateRow: async (_, patch) => {
        const row = { ...initial, ...patch }
        stored = { ...stored, rows: [row] }
        return row
      }
    })
    const inline = new DatabaseSession(main.api, id)
    const stopMain = main.subscribe(() => {})
    const stopInline = inline.subscribe(() => {})
    await main.load()
    await inline.load()
    main.updateRow(initial.id, { title: '同一份数据' })
    expect(inline.snapshot().detail?.rows[0]?.title).toBe('原始')
    await main.flush()
    await vi.waitFor(() => expect(inline.snapshot().detail?.rows[0]?.title).toBe('同一份数据'))
    expect(get).toHaveBeenCalledTimes(3)
    stopInline()
    main.updateRow(initial.id, { title: '已卸载' })
    await main.flush()
    expect(get).toHaveBeenCalledTimes(3)
    stopMain()
  })

  it('keeps a usable view during a rejected delete and leaves the error visible after refresh', async () => {
    const remove = vi.fn<DatabaseApi['deleteView']>()
    const session = sessionWith({ deleteView: remove })
    await session.load()
    session.deleteView(table.id)
    expect(session.snapshot().detail?.views).toEqual([table])
    expect(remove).not.toHaveBeenCalled()
    await session.load()
    expect(session.snapshot().error).toContain('保留一个视图')
    session.dismiss()
    expect(session.snapshot().error).toBeNull()
  })

  it('combines rapid view edits against the committed view, instead of dropping other config keys', async () => {
    const updateView = vi.fn<DatabaseApi['updateView']>().mockImplementation(async (_, patch) => ({ ...table, ...patch }))
    const session = sessionWith({ updateView })
    await session.load()
    session.updateView(table.id, { visiblePropertyIds: [title.id] })
    session.updateView(table.id, { columnWidths: { [title.id]: 248 } })
    session.updateView(table.id, {}, '新名称')
    await session.flush()
    expect(updateView).toHaveBeenLastCalledWith(table.id, {
      name: '新名称', config: { visiblePropertyIds: [title.id], columnWidths: { [title.id]: 248 } }
    })
  })
})

describe('local calendar', () => {
  it('lays out Monday-first complete weeks including leap days and adjacent months', () => {
    const days = monthGrid(new Date(2024, 1, 29))
    expect(days[0]).toMatchObject({ key: '2024-01-29', outside: true })
    expect(days.at(-1)).toMatchObject({ key: '2024-03-03', outside: true })
    expect(days.filter(day => !day.outside)).toHaveLength(29)
    expect(days.find(day => day.day === 29 && !day.outside)?.key).toBe('2024-02-29')
    expect(monthGrid(new Date(2021, 1, 1))).toHaveLength(28)
    expect(monthGrid(new Date(2024, 8, 30))).toHaveLength(42)
  })

  it('crosses year boundaries without skipping shorter months', () => {
    expect(monthLabel(changeMonth(new Date(2024, 0, 31), 1))).toBe('2024 年 2 月')
    expect(monthLabel(changeMonth(new Date(2024, 0, 31), -1))).toBe('2023 年 12 月')
    expect(shortDate('2000-02-29')).toBe('2000年2月29日')
  })
})
