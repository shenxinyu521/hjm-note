import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { build, type UserConfig } from 'vite'
import { DatabaseRepo } from '../../src/main/features/database'
import { CanvasRepo } from '../../src/main/features/canvas'
import { VaultManager } from '../../src/main/vault/vaultManager'
import {
  canvasAnchors, canvasEdgeSchema, canvasNodeSchema, canvasRoutes, canvasToScreen, computeSmartAnchorPath,
  saveCanvasGraphSchema, type CanvasApi, type CanvasDetail, type CanvasEdge, type CanvasGraph, type CanvasNode,
  type CanvasPoint, type CanvasViewport
} from '../../src/shared/contracts/canvas'
import type { DatabaseApi, DatabaseProperty, DatabaseRowRecord, UpdateRowInput } from '../../src/shared/contracts/database'
import { DatabaseSession } from '../../src/shared/formula/databaseSession'
import { DatabaseQueryEngine } from '../../src/shared/formula'
import { uuidv7 } from '../../src/shared/ids'

// Keep the Node composite project free of renderer/DOM imports, while exercising
// the same modules the workspace uses.
type Seed = Required<Pick<DatabaseRowRecord, 'title' | 'values'>>
const { exportViewToCsv, parseCsvForImport } = await vi.importActual<{
  exportViewToCsv(properties: DatabaseProperty[], rows: DatabaseRowRecord[]): string
  parseCsvForImport(text: string, properties: DatabaseProperty[]): {
    rows: Seed[]; unmatchedColumns: string[]; invalidCells: number; matchedColumns: number
  }
}>('../../src/renderer/features/database/csv')

const options = [{ id: 'a', label: '中文', color: 'amber' }, { id: 'b', label: '甲,乙', color: 'green' }] as const

describe('row history in a local vault', () => {
  let root: string, vault: VaultManager, repo: DatabaseRepo, api: DatabaseApi, session: DatabaseSession
  let a: DatabaseRowRecord, b: DatabaseRowRecord, c: DatabaseRowRecord
  let done: string, number: string, choice: string, id: string
  const rows = () => session.snapshot().detail!.rows
  const order = () => repo.get(id)!.rows.map(row => row.title)
  const persisted = async () => {
    await session.flush()
    expect(session.snapshot().error).toBeNull()
    const data = repo.get(id)!
    expect(data.database.rowCount).toBe(rows().length)
    const fields = ({ id, docId, title, icon, values }: DatabaseRowRecord) => ({ id, docId, title, icon, values })
    expect(rows().map(fields)).toEqual(data.rows.map(fields))
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'hjm-row-history-'))
    vault = new VaultManager(join(root, 'profile'), join(root, 'vault'))
    vault.initialize()
    repo = new DatabaseRepo(vault)
    id = repo.create({ title: '项目' }).database.id
    done = repo.addProperty(id, { name: '完成', type: 'checkbox' }).id
    number = repo.addProperty(id, { name: '点数', type: 'number' }).id
    choice = repo.addProperty(id, { name: '阶段', type: 'select', config: { options: [...options] } }).id
    a = repo.createRow(id, { title: '甲', icon: 'file', values: { [number]: 1, [done]: true, [choice]: 'a' } })
    b = repo.createRow(id, { title: '乙', plainText: '## 原始正文\n保留关联', values: { [number]: 2, [done]: false } })
    c = repo.createRow(id, { title: '丙', values: { [number]: 3, [choice]: 'b' } })
    const unexpected = async (): Promise<never> => { throw new Error('意外调用') }
    api = {
      get: async key => repo.get(key), createRow: async (key, input) => repo.createRow(key, input),
      moveRow: async (key, input) => repo.moveRow(key, input), deleteRow: async key => repo.deleteRow(key),
      updateRow: async (key, input) => repo.updateRow(key, input),
      list: unexpected, create: unexpected, delete: unexpected, update: unexpected, addProperty: unexpected,
      updateProperty: unexpected, deleteProperty: unexpected, addView: unexpected, updateView: unexpected, deleteView: unexpected
    }
    session = new DatabaseSession(api, id, async docId => vault.documents.restore(docId))
    await session.load()
  })
  afterEach(() => { vault.close(); rmSync(root, { recursive: true, force: true }) })

  it('inverts only the edited fields, even when undo precedes the first IPC reply', async () => {
    expect(session.canUndo || session.canRedo).toBe(false)
    session.updateRow(a.id, { title: '新标题', icon: 'book', values: { [number]: 9 } })
    expect(rows()[0]?.title).toBe('新标题')
    session.undo()
    expect(rows()[0]).toMatchObject({ title: '甲', icon: 'file', values: a.values })
    expect(session.canUndo).toBe(false)
    expect(session.canRedo).toBe(true)
    await persisted()
    session.redo()
    await persisted()
    expect(rows()[0]).toMatchObject({ title: '新标题', icon: 'book', values: { [number]: 9, [choice]: 'a' } })
    session.undo()
    session.updateRow(b.id, { title: '另一个分支' })
    expect(session.canRedo).toBe(false)
    await persisted()
  })

  it('treats title values as a document title and snapshots queued multi-select input', async () => {
    const titleId = session.snapshot().detail!.properties.find(field => field.type === 'title')!.id
    const tags = repo.addProperty(id, { name: '标签', type: 'multi_select', config: { options: [...options] } }).id
    await session.load()
    const key = session.createRow({ [titleId]: '初始标题' })
    expect(rows().at(-1)).toMatchObject({ title: '初始标题', values: {} })
    const labels = ['a', 'b']
    session.updateRow(key, { values: { [titleId]: '变动', [tags]: labels } })
    labels.pop()
    expect(rows().at(-1)).toMatchObject({ title: '变动', values: { [tags]: ['a', 'b'] } })
    await persisted()
    session.undo()
    await persisted()
    expect(rows().at(-1)).toMatchObject({ title: '初始标题', values: { [tags]: null } })
    session.redo()
    await persisted()
    expect(rows().at(-1)).toMatchObject({ title: '变动', values: { [tags]: ['a', 'b'] } })
  })

  it('undoes a created row, restores its UUIDs and replays a queued edit', async () => {
    const key = session.createRow({ [number]: 7 })
    const docId = rows().at(-1)!.docId
    session.updateRow(key, { title: '新记录' })
    session.undo()
    session.undo()
    expect(rows()).toHaveLength(3)
    await persisted()
    expect(vault.documents.get(docId)?.deletedAt).not.toBeNull()
    session.redo()
    session.redo()
    await persisted()
    expect(rows().at(-1)).toMatchObject({ id: key, docId, title: '新记录', values: { [number]: 7 } })
  })

  it('restores a deleted row between its neighbors with its original body and block identities', async () => {
    const doc = vault.documents.get(b.docId)!
    session.deleteRow(b.id)
    await persisted()
    expect(order()).toEqual(['甲', '丙'])
    session.undo()
    await persisted()
    expect(order()).toEqual(['甲', '乙', '丙'])
    expect(vault.documents.get(b.docId)).toMatchObject({ plainText: doc.plainText, blocks: doc.blocks })
    session.redo()
    await persisted()
    expect(order()).toEqual(['甲', '丙'])
  })

  it('restores rank and group together, including a move from the tail', async () => {
    session.moveRow(c.id, { beforeRowId: a.id, groupPropertyId: choice, groupValue: 'a' })
    await persisted()
    expect(order()).toEqual(['丙', '甲', '乙'])
    session.undo()
    await persisted()
    expect(rows().at(-1)?.values[choice]).toBe('b')
    session.redo()
    await persisted()
    expect(rows()[0]).toMatchObject({ id: c.id, values: { [choice]: 'a' } })
    session.moveRow(a.id, { afterRowId: b.id })
    session.undo()
    await persisted()
    expect(order()).toEqual(['丙', '甲', '乙'])
  })

  it('undoes and redoes mixed-value bulk updates and non-contiguous deletion in single steps', async () => {
    session.updateRows([a.id, b.id, a.id], { values: { [done]: false, [number]: 42 } })
    expect(rows().map(row => row.values[number])).toEqual([42, 42, 3])
    await persisted()
    session.undo()
    await persisted()
    expect(session.canUndo).toBe(false)
    expect(rows().map(row => row.values)).toEqual([a.values, b.values, c.values])
    session.redo()
    session.deleteRows([c.id, a.id])
    await persisted()
    expect(order()).toEqual(['乙'])
    session.undo()
    await persisted()
    expect(order()).toEqual(['甲', '乙', '丙'])
    expect(rows()[0]?.values[number]).toBe(42)
    session.redo()
    await persisted()
    expect(order()).toEqual(['乙'])
  })

  it('duplicates titles, icons and values with independent identities, and imports a batch as one step', async () => {
    const copies = session.duplicateRows([b.id, a.id])
    await persisted()
    expect(order()).toEqual(['甲', '乙', '丙', '乙', '甲'])
    expect(rows()[4]).toMatchObject({ title: a.title, icon: a.icon, values: a.values })
    expect(new Set(rows().map(r => r.docId)).size).toBe(5)
    session.undo()
    await persisted()
    expect(rows()).toHaveLength(3)
    session.redo()
    await persisted()
    expect(rows().slice(-2).map(row => row.id)).toEqual(copies)
    const preview = parseCsvForImport('标题,点数,完成\r\n中文,14,true\r\n测试,9,否', repo.get(id)!.properties)
    session.createRows(preview.rows)
    await persisted()
    expect(rows()).toHaveLength(7)
    session.undo()
    await persisted()
    expect(rows()).toHaveLength(5)
    session.redo()
    await persisted()
    expect(rows()[6]).toMatchObject({ title: '测试', values: { [number]: 9, [done]: false } })
  })

  it('compensates partial batches, discards their queued undo and rebases later inverse values', async () => {
    session.updateRow(c.id, { title: '保留' })
    await persisted()
    const update = api.updateRow
    api.updateRow = async (key: string, patch: UpdateRowInput) => {
      if (key === b.id) throw new Error('写入失败')
      return update(key, patch)
    }
    session.updateRows([a.id, b.id], { values: { [number]: 99 } })
    session.undo()
    session.updateRow(a.id, { values: { [number]: 8 } })
    await session.flush()
    expect(session.snapshot().error).toBe('写入失败')
    session.dismiss()
    session.undo()
    await persisted()
    expect(rows()[0]?.values[number]).toBe(1)
    expect(order()).toEqual(['甲', '乙', '保留'])
    session.undo()
    await persisted()
    expect(session.canUndo).toBe(false)
  })

  it('restores original documents if a bulk deletion stops midway, without recording an undo step', async () => {
    const doc = vault.documents.get(b.docId)!
    const remove = api.deleteRow
    api.deleteRow = async key => {
      if (key === c.id) throw new Error('删除中断')
      return remove(key)
    }
    session.deleteRows([a.id, b.id, c.id])
    expect(rows()).toHaveLength(0)
    await session.flush()
    expect(session.snapshot().error).toBe('删除中断')
    expect(rows()).toEqual(repo.get(id)!.rows)
    expect(session.canUndo || session.canRedo).toBe(false)
    expect(order()).toEqual(['甲', '乙', '丙'])
    expect(vault.documents.get(b.docId)).toMatchObject({ plainText: doc.plainText, blocks: doc.blocks })
    session.dismiss()
    await persisted()
  })

  it('refreshes from disk and invalidates stale inverses when compensation also fails', async () => {
    session.updateRow(c.id, { title: '已保存' })
    await persisted()
    const update = api.updateRow
    api.updateRow = async (key, patch) => {
      if (key !== a.id || patch.values?.[number] !== 7) throw new Error('拒绝写入')
      return update(key, patch)
    }
    session.updateRows([a.id, b.id], { values: { [number]: 7 } })
    await session.flush()
    expect(session.snapshot().error).toContain('部分记录未能还原')
    expect(session.canUndo || session.canRedo).toBe(false)
    expect(rows().map(row => row.values[number])).toEqual([7, 2, 3])
    session.dismiss()
    await persisted()
  })

  it('limits both directions to the latest 50 steps', async () => {
    for (let i = 1; i <= 52; i++) session.updateRow(a.id, { values: { [number]: i + 1 } })
    await persisted()
    for (let i = 0; i < 51; i++) session.undo()
    await persisted()
    expect(session.canUndo).toBe(false)
    expect(rows()[0]?.values[number]).toBe(3)
    for (let i = 0; i < 51; i++) session.redo()
    await persisted()
    expect(session.canRedo).toBe(false)
    expect(rows()[0]?.values[number]).toBe(53)
  })

  it('exports the filtered, ordered result and only the caller’s visible columns', () => {
    const source = repo.get(id)!
    const result = new DatabaseQueryEngine(source).query({
      filter: { conjunction: 'and', conditions: [{ id: 'points', propertyId: number, operator: 'gt', value: 1 }] },
      sorts: [{ propertyId: number, direction: 'desc' }]
    })
    const csv = exportViewToCsv(source.properties.filter(p => p.type === 'title' || p.id === number), result.rows)
    expect(csv).toBe('\uFEFF标题,点数\r\n丙,3\r\n乙,2\r\n')
  })

  it('persists optional node locks and routes through the SQLite graph repository', () => {
    const repo = new CanvasRepo(vault)
    const { canvas } = repo.create({ title: '白板' })
    const graph = example(canvas.id)
    graph.nodes[0]!.data.locked = true
    repo.saveGraph({ canvasId: canvas.id, ...graph })
    const saved = repo.get(canvas.id)!
    expect(saved.nodes[0]?.data.locked).toBe(true)
    expect(saved.edges[0]?.style.route).toBe('orthogonal')
  })
})

const meta = { createdAt: 1, updatedAt: 1, deletedAt: null, revision: 1, databaseId: uuidv7(), rank: 'a0' }
const field = (name: string, type: DatabaseProperty['type']): DatabaseProperty =>
  ({ ...meta, id: uuidv7(), name, type, config: ['select', 'multi_select', 'status'].includes(type) ? { options: [...options] } : {} })
const title = field('任务', 'title'), note = field('说明', 'text'), count = field('数量', 'number')
const done = field('勾选', 'checkbox'), date = field('日期', 'date'), select = field('状态', 'select')
const multi = field('标签', 'multi_select'), formula = field('公式', 'formula')
function record(title: string, values: Seed['values']): DatabaseRowRecord {
  return { ...meta, id: uuidv7(), docId: uuidv7(), title, icon: null, values }
}

describe('UTF-8 view CSV', () => {
  it('round-trips RFC 4180 quotes, commas, CR/LF, emoji, spaces and choice labels containing separators', () => {
    const properties = [title, note, multi, select, count, done, date]
    const input = record('  茶,"书"\r\n第二行🪴  ', {
      [note.id]: '换\n行\r结尾"', [multi.id]: ['a', 'b'], [select.id]: 'b', [count.id]: -12.5,
      [done.id]: false, [date.id]: '2024-02-29'
    })
    const csv = exportViewToCsv(properties, [input])
    expect(Buffer.from(csv).subarray(0, 3)).toEqual(Buffer.from([239, 187, 191]))
    expect(csv).toContain('"  茶,""书""\r\n第二行🪴  "')
    const preview = parseCsvForImport(csv, properties)
    expect(preview.rows).toEqual([{ title: input.title, values: input.values }])
    expect(preview.invalidCells).toBe(0)
  })

  it.each(['=cmd', '+SUM(A1)', '-7+3', '@test', '  =1+1', '\tCMD', '＝1+1', "'=literal"])(
    'escapes spreadsheet operators in values and headers without evaluating %j', value => {
      const property = field(value, 'text')
      const csv = exportViewToCsv([title, property], [record(value, { [property.id]: value })])
      expect(csv).toContain("'" + value)
      expect(csv.split('\r\n')[0]).toBe("\uFEFF任务,'" + value)
      expect(parseCsvForImport(csv, [title, property]).rows).toEqual([{ title: value, values: { [property.id]: value } }])
    })

  it('matches reordered headers, aliases and existing option IDs; skips read-only, duplicate and missing fields', () => {
    const input = '\uFEFF 日期 ,Title,数量,勾选,标签,状态,未知,公式,数量\r\n2024/2/29,甲,"1,234.50",是,中文；a,中文,x,=cmd,99\n' +
      '2023-02-29,乙,1e999,perhaps,未知,无此项,,,\r2025-01-01,丙,10%,0,b,b,,,\n'
    const result = parseCsvForImport(input, [title, count, done, multi, select, date, formula])
    expect(result.unmatchedColumns).toEqual(['未知', '公式', '数量'])
    expect(result.invalidCells).toBe(5)
    expect(result.rows).toEqual([
      { title: '甲', values: { [date.id]: '2024-02-29', [count.id]: 1234.5, [done.id]: true, [multi.id]: ['a'], [select.id]: 'a' } },
      { title: '乙', values: {} },
      { title: '丙', values: { [date.id]: '2025-01-01', [count.id]: .1, [done.id]: false, [multi.id]: ['b'], [select.id]: 'b' } }
    ])
    expect(parseCsvForImport('未识别\nx\n', [title]).rows).toEqual([])
  })

  it('recognizes a single quoted multi-select label and rejects ambiguous dates and non-decimal numbers', () => {
    const result = parseCsvForImport('任务,标签,日期,数量\r\n甲,"甲,乙",2026/1-02,0xff\n乙,中文,2026/1/2,"1,000"',
      [title, multi, date, count])
    expect(result.invalidCells).toBe(2)
    expect(result.rows).toEqual([
      { title: '甲', values: { [multi.id]: ['b'] } },
      { title: '乙', values: { [multi.id]: ['a'], [date.id]: '2026-01-02', [count.id]: 1000 } }
    ])
  })

  it('rejects malformed quoting, empty input and embedded NUL before producing import rows', () => {
    for (const invalid of ['', '\uFEFF', '任务\n"未闭合', '任务\n"a"x', '任务\n甲"乙', '任务\n甲\0乙']) {
      expect(() => parseCsvForImport(invalid, [title])).toThrow()
    }
  })
})

it('wraps Tab in visible order, respects table boundaries and moves down after Enter', async () => {
  type Position = { row: number; col: number }
  const { nextCell } = await vi.importActual<{
    nextCell(start: Position, key: string, shift: boolean, rows: number, cols: number): Position | null
  }>('../../src/renderer/features/database/views/gridNavigation')
  const first = { row: 0, col: 0 }, last = { row: 101, col: 2 }
  expect(nextCell({ row: 99, col: 2 }, 'Tab', false, 102, 3)).toEqual({ row: 100, col: 0 })
  expect(nextCell({ row: 100, col: 0 }, 'Tab', true, 102, 3)).toEqual({ row: 99, col: 2 })
  expect(nextCell(first, 'Tab', true, 102, 3)).toBeNull()
  expect(nextCell(last, 'Tab', false, 102, 3)).toBeNull()
  expect(nextCell(first, 'ArrowUp', false, 102, 3)).toEqual(first)
  expect(nextCell(last, 'ArrowRight', false, 102, 3)).toEqual(last)
  expect(nextCell(first, 'Enter', false, 102, 3)).toEqual({ row: 1, col: 0 })
})

const rect = { x: 0, y: 0, width: 100, height: 80 }
function example(canvasId = uuidv7()): CanvasGraph {
  function node(x: number, y: number, zIndex: number): CanvasNode {
    return { ...rect, x, y, zIndex, canvasId, id: uuidv7(), updatedAt: 1, kind: 'sticky', refDocId: null,
      refBlockId: null, data: { text: '便签' } }
  }
  const frame: CanvasNode = { ...node(-30, -60, 0), width: 520, height: 300, kind: 'frame' }
  const a = node(0, 0, 1), b = node(300, 40, 2), outside = node(2400, 600, 3)
  const link: CanvasEdge = {
    id: uuidv7(), canvasId, sourceNodeId: a.id, targetNodeId: b.id, updatedAt: 1,
    label: '内连线', style: { dashed: true, arrowEnd: true, route: 'orthogonal' }
  }
  return { nodes: [frame, a, b, outside], edges: [link, { ...link, id: uuidv7(), label: null, targetNodeId: outside.id }] }
}

type Size = { width: number; height: number }
interface Clipboard {
  copy(graph: CanvasGraph, ids: string[]): void
  paste(graph: CanvasGraph, id: string): { graph: CanvasGraph; ids: string[] } | undefined
  clear(): void
}
const model = await vi.importActual<{
  CanvasClipboard: new () => Clipboard
  lockPath: string
  toggleLock(nodes: CanvasNode[], ids: Set<string>): CanvasNode[]
  translate(nodes: CanvasNode[], ids: Set<string>, delta: CanvasPoint): CanvasNode[]
  movingIds(nodes: CanvasNode[], ids: string[]): Set<string>
  nudgeDelta(key: string, shift: boolean): CanvasPoint
  removeSelection(graph: CanvasGraph, selection: { ids: string[] }): CanvasGraph
  fitSelection(nodes: CanvasNode[], selected: Set<string>, size: Size): CanvasViewport
  fitViewport(nodes: CanvasNode[], size: Size): CanvasViewport
}>('../../src/renderer/features/canvas/model')

describe('canvas routes and export', () => {
  it('accepts old records and optional locks and routes, rejects unknown types', () => {
    const graph = example()
    const node = graph.nodes[0]!, edge = graph.edges[0]!
    expect(canvasNodeSchema.parse(node).data.locked).toBeUndefined()
    expect(canvasNodeSchema.parse({ ...node, data: { locked: true } }).data.locked).toBe(true)
    expect(canvasNodeSchema.safeParse({ ...node, data: { locked: 'true' } }).success).toBe(false)
    expect(canvasEdgeSchema.parse({ ...edge, style: {} }).style.route).toBeUndefined()
    for (const route of canvasRoutes) expect(canvasEdgeSchema.parse({ ...edge, style: { route } }).style.route).toBe(route)
    expect(canvasEdgeSchema.safeParse({ ...edge, style: { route: 'zigzag' } }).success).toBe(false)
  })

  it('retains the legacy cubic and uses a direct line or radius-8 elbows with centered labels', () => {
    const target = { ...rect, x: 300, y: 40 }
    const path = (route: typeof canvasRoutes[number]) => computeSmartAnchorPath(rect, target, 'auto', 'auto', route)
    expect(path('curve')).toEqual(computeSmartAnchorPath(rect, target))
    expect(path('curve').path).toMatch(/^M 100 40 C .+ 300 80$/)
    expect(path('straight').path).toBe('M 100 40 L 300 80')
    expect(path('orthogonal').path).toBe('M 100 40 L 192 40 Q 200 40 200 48 L 200 72 Q 200 80 208 80 L 300 80')
    for (const route of canvasRoutes) expect(path(route).label).toEqual({ x: 200, y: 60 })
    const fixed = computeSmartAnchorPath(rect, target, 'top', 'top', 'orthogonal')
    expect(fixed.label).toEqual({ x: 200, y: -24 })
    const vertical = computeSmartAnchorPath(rect, { ...rect, x: 3, y: 100 }, 'bottom', 'top', 'orthogonal')
    expect(vertical.label).toEqual({ x: 51.5, y: 90 })
    expect(vertical.path).toContain('Q 50 90 51.5 90')
  })

  it('keeps each leg axial for coincident, touching, reversed and mixed anchors', () => {
    for (const other of [rect, { ...rect, x: 100 }, { ...rect, x: -160, y: -60 }]) {
      for (const from of canvasAnchors) for (const to of canvasAnchors) {
        const edge = computeSmartAnchorPath(rect, other, from, to, 'orthogonal')
        expect(edge.path).not.toMatch(/NaN|Infinity|undefined/)
        const points = [edge.start, ...edge.controls, edge.end]
        expect(points.every((p, i) => !i || p.x === points[i - 1]!.x || p.y === points[i - 1]!.y)).toBe(true)
      }
    }
  })

  it('routes around both endpoints even across a narrow gap with fixed ports', () => {
    const source = { x: 0, y: 0, width: 160, height: 120 }
    const targets = [{ x: -150, y: -80 }, { x: 170, y: 0 }, { x: 0, y: 125 }, { x: 12, y: -101 }]
    for (const offset of targets) {
      const target = { ...offset, width: 148, height: 100 }
      for (const from of canvasAnchors) for (const to of canvasAnchors) {
        const edge = computeSmartAnchorPath(source, target, from, to, 'orthogonal')
        const points = [edge.start, ...edge.controls, edge.end]
        for (const [index, point] of points.entries()) {
          if (!index) continue
          const prior = points[index - 1]!
          for (const box of [source, target]) {
            const outside = Math.max(prior.x, point.x) <= box.x || Math.min(prior.x, point.x) >= box.x + box.width ||
              Math.max(prior.y, point.y) <= box.y || Math.min(prior.y, point.y) >= box.y + box.height
            expect(outside, edge.path).toBe(true)
          }
        }
      }
    }
  })

  it('uses the same lock badge, route and terminal arrows for SVG and 2x raster input', async () => {
    const { renderCanvasSvg, renderCanvasPng } = await vi.importActual<{
      renderCanvasSvg(graph: CanvasGraph): string
      renderCanvasPng(graph: CanvasGraph): Promise<unknown>
    }>('../../src/renderer/features/canvas/canvasExport')
    const graph = example()
    const [, a, b] = graph.nodes
    a!.data.locked = true
    const image = { src: '', decode: async () => undefined }
    vi.stubGlobal('Image', class { constructor() { return image } })
    vi.stubGlobal('OffscreenCanvas', class {
      getContext() { return { drawImage: vi.fn() } }
      async convertToBlob() { return 'png' }
    })
    try {
      for (const route of canvasRoutes) {
        graph.edges[0]!.style.route = route
        const path = computeSmartAnchorPath(a!, b!, 'auto', 'auto', route).path
        const svg = renderCanvasSvg(graph)
        await renderCanvasPng(graph)
        for (const content of [svg, decodeURIComponent(image.src)]) {
          expect(content).toContain('d="' + path + '"')
          expect(content).toContain(model.lockPath)
          expect(content).toContain('marker-end="url(#arrow-paper)"')
          expect(content).toContain('内连线')
        }
      }
    } finally { vi.unstubAllGlobals() }
  })
})

describe('canvas selection commands', () => {
  it('keeps tool keys distinct from clipboard, lock and selection zoom accelerators', async () => {
    type Stroke = { key: string; code: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }
    const { keyAction } = await vi.importActual<{ keyAction(event: Stroke): string | undefined }>(
      '../../src/renderer/features/canvas/commands')
    const stroke = { key: 'c', code: 'KeyC', metaKey: false, ctrlKey: false, shiftKey: false }
    expect(keyAction(stroke)).toBe('connect')
    expect(keyAction({ ...stroke, metaKey: true })).toBe('copy')
    expect(keyAction({ ...stroke, ctrlKey: true })).toBe('copy')
    expect(keyAction({ ...stroke, key: 'v', code: 'KeyV' })).toBe('select')
    expect(keyAction({ ...stroke, key: 'v', code: 'KeyV', metaKey: true })).toBe('paste')
    expect(keyAction({ ...stroke, key: 'v', code: 'KeyV', metaKey: true, shiftKey: true })).toBeUndefined()
    expect(keyAction({ ...stroke, key: 'L', code: 'KeyL', metaKey: true, shiftKey: true })).toBe('lock')
    expect(keyAction({ ...stroke, key: '2', code: 'Digit2' })).toBeUndefined()
    for (const key of ['2', '@', '“']) {
      expect(keyAction({ ...stroke, key, code: 'Digit2', shiftKey: true })).toBe('fitSelection')
    }
  })

  it('snapshots frame contents once, rewires only internal edges and offsets each independent paste', () => {
    const source = example()
    const clipboard = new model.CanvasClipboard()
    const [frame, note, target] = source.nodes
    target!.data.locked = true
    clipboard.copy(source, [frame!.id, note!.id])
    note!.data.text = '复制后的修改'
    const canvasId = uuidv7()
    const first = clipboard.paste({ nodes: [], edges: [] }, canvasId)!
    expect(first.graph.nodes.map(n => n.id)).toEqual(first.ids)
    expect(first.ids).toHaveLength(3)
    expect(first.graph.nodes[1]).toMatchObject({ x: 28, y: 28, data: { text: '便签' } })
    expect(first.graph.nodes[2]?.data.locked).toBe(true)
    expect(first.graph.edges).toMatchObject([{ sourceNodeId: first.ids[1], targetNodeId: first.ids[2],
      style: { route: 'orthogonal' }, label: '内连线' }])
    first.graph.nodes[1]!.data.text = '仅第一份'
    const second = clipboard.paste(first.graph, canvasId)!
    expect(second.graph.nodes[4]).toMatchObject({ x: 56, y: 56, data: { text: '便签' } })
    expect(second.graph.edges[1]?.targetNodeId).toBe(second.ids[2])
    expect(saveCanvasGraphSchema.safeParse({ canvasId, ...second.graph }).success).toBe(true)
    const all = [...source.nodes, ...source.edges, ...second.graph.nodes, ...second.graph.edges]
    expect(new Set(all.map(item => item.id)).size).toBe(all.length)
    clipboard.clear()
    expect(clipboard.paste(source, canvasId)).toBeUndefined()
  })

  it('protects locked nodes on direct and frame movement, layout and mixed deletion', async () => {
    const { layoutSelection } = await vi.importActual<{
      layoutSelection(nodes: CanvasNode[], selected: Set<string>, action: string): CanvasNode[]
    }>('../../src/renderer/features/canvas/layoutTools')
    const graph = example()
    const [frame, a, b, outside] = graph.nodes
    const pinned = new Set([a!.id])
    graph.nodes = model.toggleLock(graph.nodes, pinned)
    const locked = graph.nodes[1]!
    const moving = model.movingIds(graph.nodes, [frame!.id, a!.id])
    expect([...moving]).toEqual([frame!.id, b!.id])
    expect(model.translate(graph.nodes, pinned, { x: 10, y: 0 })).toBe(graph.nodes)
    const moved = model.translate(graph.nodes, moving, model.nudgeDelta('ArrowRight', false))
    expect(moved[1]).toBe(locked)
    expect(moved[2]!.x).toBe(b!.x + 1)
    const shifted = model.translate(moved, moving, model.nudgeDelta('ArrowUp', true))
    expect(shifted[0]!.y).toBe(frame!.y - 10)
    expect(shifted[1]).toBe(locked)
    expect(model.nudgeDelta('ArrowDown', false)).toEqual({ x: 0, y: 1 })
    expect(model.nudgeDelta('ArrowLeft', true)).toEqual({ x: -10, y: 0 })
    const all = new Set(graph.nodes.map(node => node.id))
    expect(layoutSelection(graph.nodes, all, 'right')[1]).toBe(locked)
    expect(model.removeSelection(graph, { ids: [a!.id] })).toBe(graph)
    const removed = model.removeSelection(graph, { ids: [a!.id, outside!.id] })
    expect(removed.nodes).toContain(locked)
    expect(removed.edges).toEqual([graph.edges[0]])
    expect(model.toggleLock(graph.nodes, pinned)[1]?.data.locked).toBe(false)
  })

  it('fits just the selected nodes, falling back to the whole board without a valid selection', () => {
    const { nodes } = example()
    const size = { width: 900, height: 680 }
    const selected = nodes.slice(1, 3)
    const fit = model.fitSelection(nodes, new Set(selected.map(node => node.id)), size)
    expect(fit).toEqual(model.fitViewport(selected, size))
    expect(fit.zoom).toBeGreaterThan(model.fitViewport(nodes, size).zoom)
    expect(canvasToScreen(nodes[3]!, fit).x).toBeGreaterThan(size.width)
    expect(model.fitSelection(nodes, new Set(), size)).toEqual(model.fitViewport(nodes, size))
    expect(model.fitSelection(nodes, new Set(['stale']), size)).toEqual(model.fitViewport(nodes, size))
  })

  it('groups repeated arrow saves and undo while keeping a subsequent paste independent', async () => {
    interface Session {
      load(): Promise<void>
      commit(next: CanvasGraph, group?: string): void
      undo(): void
      snapshot(): { detail: CanvasDetail; canUndo: boolean }
    }
    const { CanvasSession } = await vi.importActual<{
      CanvasSession: new (api: Pick<CanvasApi, 'get' | 'saveGraph'>, id: string) => Session
    }>('../../src/renderer/features/canvas/session')
    const id = uuidv7()
    const detail: CanvasDetail = { ...example(id), canvas: { ...meta, id, title: '图', icon: null, nodeCount: 4,
      parentId: null, viewport: { x: 0, y: 0, zoom: 1 } } }
    const saveGraph = vi.fn<CanvasApi['saveGraph']>().mockResolvedValue(detail)
    const session = new CanvasSession({ get: async () => detail, saveGraph }, id)
    await session.load()
    const selected = new Set([detail.nodes[1]!.id])
    vi.useFakeTimers()
    try {
      for (let i = 0; i < 12; i++) {
        const { nodes, edges } = session.snapshot().detail
        session.commit({ nodes: model.translate(nodes, selected, { x: 1, y: 0 }), edges }, 'nudge')
        await vi.advanceTimersByTimeAsync(40)
      }
      expect(saveGraph).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(350)
      expect(saveGraph).toHaveBeenCalledOnce()
      expect(saveGraph.mock.calls[0]![0].nodes[1]!.x).toBe(12)
      const clipboard = new model.CanvasClipboard()
      clipboard.copy(detail, [...selected])
      session.commit(clipboard.paste(session.snapshot().detail, id)!.graph)
      session.undo()
      expect(session.snapshot().detail.nodes).toHaveLength(4)
      expect(session.snapshot().detail.nodes[1]?.x).toBe(12)
      session.undo()
      expect(session.snapshot().detail.nodes).toEqual(detail.nodes)
      expect(session.snapshot().canUndo).toBe(false)
      await vi.runAllTimersAsync()
    } finally { vi.useRealTimers() }
  })
})

it('keeps the quick-capture static import graph free of studio code and all minified chunks under 500 kB', async () => {
  const { default: config } = await vi.importActual<{ default: { renderer: UserConfig } }>('../../electron.vite.config')
  const { renderer } = config
  const built = await build({
    ...renderer, configFile: false, root: resolve('src/renderer'), base: './', logLevel: 'silent',
    build: { ...renderer.build, write: false }
  })
  const files = (Array.isArray(built) ? built : [built]).flatMap(result => 'output' in result ? result.output : [])
  const chunks = files.filter(file => file.type === 'chunk')
  const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  function dependencies(roots: typeof chunks) {
    const graph = new Set(roots)
    for (const chunk of graph) {
      for (const file of chunk.imports) {
        const dependency = byFile.get(file)
        if (dependency) graph.add(dependency)
      }
    }
    return graph
  }
  const initial = dependencies(chunks.filter(chunk => chunk.isEntry))
  // A static back-edge into Mermaid can initialize its registry before the
  // underlying constructors exist, even while the production build succeeds.
  const diagram = chunks.find(chunk => chunk.name === 'mermaid')!
  expect(diagram).toBeDefined()
  expect(initial.has(diagram)).toBe(false)
  expect([...dependencies([diagram])].filter(chunk => chunk.imports.includes(diagram.fileName))).toEqual([])
  const modules = [...initial].flatMap(chunk => chunk.moduleIds.map(id => id.replaceAll('\\', '/')))
  expect(modules.some(id => id.includes('QuickCaptureSurface'))).toBe(true)
  const studioDependencies = /node_modules\/(?:@tiptap|prosemirror-[^/]+|mermaid|@mermaid-js)\//
  const studioFeatures = /features\/(?:database|canvas|editor)\/|shared\/(?:formula\/|contracts\/(?:database|canvas)\.ts)/
  expect(modules.filter(id => studioDependencies.test(id) || studioFeatures.test(id))).toEqual([])
  expect(chunks.some(chunk => chunk.name === 'workspace')).toBe(true)
  expect(chunks.filter(chunk => Buffer.byteLength(chunk.code) >= 500_000).map(chunk => chunk.fileName)).toEqual([])
}, 30_000)
