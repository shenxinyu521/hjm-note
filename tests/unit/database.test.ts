import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { createDatabaseHandlers, DatabaseRepo, ensureShowcaseDatabase } from '../../src/main/features/database'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { aggregations, databaseArgValidators, databaseDetailSchema, type DatabaseDetail, type FilterGroup } from '../../src/shared/contracts/database'
import { aggregate, DatabaseQueryEngine, displayValue } from '../../src/shared/formula'
import { uuidv7 } from '../../src/shared/ids'

let folder: string
let manager: VaultManager
let repo: DatabaseRepo
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'hjm-database-'))
  manager = new VaultManager(join(folder, 'profile'), join(folder, 'vault'))
  manager.initialize()
  repo = new DatabaseRepo(manager)
})
afterEach(() => {
  manager.close()
  rmSync(folder, { recursive: true, force: true })
})

describe('database storage', () => {
  it('persists metadata, ordered fields, views, config and revisions, enforcing a single title and a usable view', () => {
    const [showcase] = repo.list()
    repo.delete(showcase!.id)
    const docId = manager.documents.create({ title: '项目' }).id
    const initial = repo.create({ title: '事项', docId, icon: 'file', description: '每周' })
    const { id } = initial.database
    const title = initial.properties[0]!
    const table = initial.views[0]!
    expect(initial.database).toMatchObject({ revision: 1, deletedAt: null, rowCount: 0, docId })
    expect(repo.update(id, { title: '计划', icon: null }).database).toMatchObject({
      revision: 2, title: '计划', description: '每周', icon: null
    })
    expect(() => repo.addProperty(id, { name: '第二标题', type: 'title' })).toThrow()
    expect(() => repo.deleteProperty(title.id)).toThrow()
    expect(() => repo.updateProperty(title.id, { type: 'text' })).toThrow()
    expect(() => repo.deleteView(table.id)).toThrow()
    const n = repo.addProperty(id, { name: '数字', type: 'number' })
    const d = repo.addProperty(id, { name: '日期', type: 'date' })
    expect(n.rank < d.rank).toBe(true)
    expect(repo.updateProperty(n.id, { name: '费用', config: { numberFormat: 'currency' } }).revision).toBe(2)
    const calendar = repo.addView(id, { name: '日程', type: 'calendar', config: { datePropertyId: d.id } })
    expect(calendar.rank > table.rank).toBe(true)
    expect(repo.updateView(calendar.id, { name: '本月' })).toMatchObject({ name: '本月', revision: 2 })
    expect(() => repo.updateView(calendar.id, { config: { datePropertyId: n.id } })).toThrow()
    const config = { visiblePropertyIds: [title.id, n.id], columnWidths: { [n.id]: 160 },
      summaries: { [n.id]: 'sum' as const }, sorts: [{ propertyId: n.id, direction: 'desc' as const }],
      filter: { conjunction: 'and' as const, conditions: [{ conjunction: 'or' as const,
        conditions: [{ id: 'a', propertyId: n.id, operator: 'gt' as const, value: 2 }] }] } }
    repo.updateView(table.id, { config })
    const row = repo.createRow(id, { values: { [n.id]: 6 } })
    manager.close()
    manager.initialize()
    expect(repo.get(id)?.views[0]?.config).toEqual(config)
    expect(repo.deleteProperty(n.id)).toEqual({ ok: true })
    const result = repo.get(id)!
    expect(result.rows[0]).toMatchObject({ id: row.id, values: {}, revision: 2 })
    expect(result.rows[0]!.values).not.toHaveProperty(n.id)
    expect(result.views[0]?.config).toEqual({ visiblePropertyIds: [title.id], columnWidths: {}, summaries: {},
      sorts: [], filter: { conjunction: 'and', conditions: [] } })
    repo.deleteView(calendar.id)
    expect(repo.get(id)?.views).toHaveLength(1)
    repo.delete(id)
    expect(repo.get(id)).toBeNull()
    expect(repo.list()).toEqual([])
    expect(manager.documents.get(docId)?.deletedAt).toBeNull()
    expect(manager.documents.get(row.docId)?.deletedAt).toBeTypeOf('number')
    expect(() => repo.createRow(id)).toThrow()
    for (const tableName of ['database_properties', 'database_views', 'database_rows', 'databases']) {
      expect(manager.db.get(`SELECT 1 FROM ${tableName} WHERE deleted_at IS NULL`)).toBeUndefined()
    }
    expect(manager.db.all('PRAGMA foreign_key_check')).toEqual([])
  })

  it('stores a real, unique, editable and searchable document per row, through delete', () => {
    const db = repo.create({ title: '笔记' })
    const title = db.properties[0]!.id
    const text = repo.addProperty(db.database.id, { name: '标题附注', type: 'text' })
    const row = repo.createRow(db.database.id, { icon: 'book', plainText: '## 验收\n深度搜索正文',
      values: { [title]: 'OfflineAlpha', [text.id]: '保留' } })
    expect(row.values).toEqual({ [text.id]: '保留' })
    expect(manager.documents.get(row.docId)).toMatchObject({
      kind: 'database_row', title: 'OfflineAlpha', icon: 'book', blocks: [{ type: 'heading' }, { type: 'paragraph' }]
    })
    expect(manager.search.query('深度搜索')[0]?.id).toBe(row.docId)
    expect(manager.search.query('OfflineAlpha')[0]?.id).toBe(row.docId)
    expect(repo.updateRow(row.id, { title: 'OfflineBeta', icon: 'layers' })).toMatchObject({ revision: 2,
      title: 'OfflineBeta', values: { [text.id]: '保留' } })
    expect(manager.documents.get(row.docId)?.title).toBe('OfflineBeta')
    expect(manager.search.query('OfflineAlpha')).toEqual([])
    for (const table of ['documents_fts_unicode', 'documents_fts_trigram']) {
      expect(manager.db.all(`SELECT doc_id FROM ${table} WHERE ${table} MATCH ?`, 'OfflineBeta')).toEqual([{ doc_id: row.docId }])
    }
    manager.documents.update(row.docId, { title: '反向标题同步', plainText: '正文片段' })
    expect(repo.get(db.database.id)?.rows[0]).toMatchObject({ title: '反向标题同步', excerpt: '正文片段' })
    repo.updateRow(row.id, { values: { [title]: 'UpdatedDocumentTitle' }, plainText: '新的正文' })
    expect(manager.search.query('UpdatedDocumentTitle')[0]?.id).toBe(row.docId)
    expect(repo.list()[0]?.rowCount).toBe(1)
    repo.deleteRow(row.id)
    expect(repo.get(db.database.id)?.rows).toEqual([])
    expect(manager.documents.get(row.docId)?.deletedAt).toBeTypeOf('number')
    expect(manager.db.get('SELECT deleted_at FROM database_rows WHERE id=?', row.id)).toMatchObject({ deleted_at: expect.any(Number) })
    expect(manager.search.query('UpdatedDocumentTitle')).toEqual([])
    expect(() => repo.updateRow(row.id, { title: '不能复活' })).toThrow()
  })

  it('restores trashed rows and their properties together, even after deleting from the document tab', () => {
    const id = repo.create({ title: '归档' }).database.id
    const field = repo.addProperty(id, { type: 'number', name: '书架' })
    const row = repo.createRow(id, { title: '档案编号', values: { [field.id]: 7 }, plainText: '档案简介' })
    repo.deleteRow(row.id)
    expect(manager.documents.restore(row.docId).kind).toBe('database_row')
    expect(repo.get(id)?.rows).toMatchObject([{ id: row.id, values: row.values, revision: 3 }])
    manager.documents.softDelete(row.docId)
    expect(repo.list().find(db => db.id === id)?.rowCount).toBe(0)
    manager.db.exec("CREATE TEMP TRIGGER reject_restore BEFORE UPDATE ON database_rows BEGIN SELECT RAISE(ABORT, 'stop'); END")
    expect(() => manager.documents.restore(row.docId)).toThrow('stop')
    expect(manager.documents.get(row.docId)?.deletedAt).not.toBeNull()
    expect(manager.search.query('档案简介')).toHaveLength(0)
    manager.db.exec('DROP TRIGGER reject_restore')
    repo.delete(id)
    expect(manager.documents.restore(row.docId)).toMatchObject({ kind: 'page', plainText: '档案简介' })
    expect(manager.search.query('档案简介')[0]?.id).toBe(row.docId)
    expect(repo.get(id)).toBeNull()
  })

  it('rolls back document creation, block writes, both search indexes and deletes if the row write fails', () => {
    const { id } = repo.create({ title: '原子性' }).database
    const row = repo.createRow(id, { title: 'RollbackBefore' })
    const count = manager.getStatus().stats.documentCount
    expect(() => repo.createRow(id, { id: row.id, title: 'RollbackAborted' })).toThrow()
    expect(manager.getStatus().stats.documentCount).toBe(count)
    expect(manager.search.query('RollbackAborted')).toEqual([])
    manager.db.exec(`CREATE TEMP TRIGGER fail_row BEFORE UPDATE ON database_rows
      BEGIN SELECT RAISE(ABORT, 'rollback'); END`)
    expect(() => repo.updateRow(row.id, { title: 'RollbackAfter', plainText: 'RollbackBody' })).toThrow()
    expect(() => repo.deleteRow(row.id)).toThrow()
    expect(manager.search.query('RollbackBefore')[0]?.id).toBe(row.docId)
    expect(manager.search.query('RollbackAfter')).toEqual([])
    expect(manager.search.query('RollbackBody')).toEqual([])
    expect(manager.documents.get(row.docId)).toMatchObject({ revision: 1, deletedAt: null, plainText: '' })
  })

  it('moves before/after an anchor, into an empty state and rejects cross-database anchors or invalid cells', () => {
    const { id } = repo.create({ title: '任务' }).database
    const other = repo.create({ title: '隔离' }).database.id
    const foreign = repo.createRow(other)
    const status = repo.addProperty(id, { name: '状态', type: 'status',
      config: { options: [{ id: 'open', label: '开放', color: 'green' }] } })
    const due = repo.addProperty(id, { name: '截止', type: 'date' })
    const a = repo.createRow(id, { title: 'A' })
    const b = repo.createRow(id, { title: 'B' })
    const c = repo.createRow(id, { title: 'C' })
    const order = () => repo.get(id)!.rows.map(row => row.title).join('')
    expect(repo.moveRow(c.id, { beforeRowId: a.id, groupPropertyId: status.id, groupValue: '开放' }))
      .toMatchObject({ revision: 2, values: { [status.id]: 'open' } })
    expect(order()).toBe('CAB')
    repo.moveRow(c.id, { afterRowId: a.id, beforeRowId: b.id, groupPropertyId: status.id, groupValue: null })
    expect(order()).toBe('ACB')
    repo.moveRow(a.id, { afterRowId: b.id })
    expect(order()).toBe('CBA')
    expect(() => repo.moveRow(a.id, { beforeRowId: foreign.id })).toThrow()
    expect(() => repo.moveRow(a.id, { afterRowId: a.id })).toThrow()
    expect(() => repo.updateRow(b.id, { values: { [status.id]: 'unknown' } })).toThrow()
    expect(() => repo.createRow(id, { values: { [due.id]: '2025-02-29' } })).toThrow()
    expect(() => repo.updateRow(foreign.id, { values: { [status.id]: 'open' } })).toThrow()
    repo.updateRow(b.id, { values: { [status.id]: 'open' } })
    repo.updateProperty(status.id, { config: { options: [] } })
    expect(repo.get(id)?.rows.find(row => row.id === b.id)?.values[status.id]).toBeNull()
  })
})

describe('database IPC and showcase', () => {
  it('validates every route, rejects malformed, cyclic and foreign inputs and follows the active vault', () => {
    const handlers = createDatabaseHandlers(manager)
    expect(Object.keys(handlers).sort()).toEqual(Object.keys(databaseArgValidators).sort())
    const db = handlers['databases:create']({ title: 'IPC' })
    const row = handlers['databases:createRow'](db.database.id)
    expect(handlers['databases:get'](db.database.id)?.rows[0]?.id).toBe(row.id)
    expect(() => handlers['databases:delete']('not-a-uuid')).toThrow('请求参数无效')
    expect(databaseArgValidators['databases:updateRow'].safeParse([row.id, { docId: uuidv7() }]).success).toBe(false)
    const cyclic: FilterGroup = { conjunction: 'or', conditions: [] }
    cyclic.conditions.push(cyclic, cyclic, cyclic, cyclic, cyclic)
    expect(databaseArgValidators['databases:addView'].safeParse([db.database.id,
      { type: 'table', name: '循环', config: { filter: cyclic } }]).success).toBe(false)
    manager.createVault(join(folder, 'another'))
    expect(handlers['databases:list']()).toMatchObject([{ title: '产品路线图与任务追踪', rowCount: 8 }])
    expect(handlers['databases:get'](db.database.id)).toBeNull()
    expect(() => handlers['databases:deleteRow'](row.id)).toThrow()
    manager.switchVault(join(folder, 'vault'))
    expect(handlers['databases:list']()[0]?.rowCount).toBe(1)
  })

  it('seeds a single showcase with meaningful notes, computed progress and five configured views', () => {
    const first = ensureShowcaseDatabase(manager)!
    expect(ensureShowcaseDatabase(manager)).toEqual(first)
    expect(databaseDetailSchema.parse(first)).toEqual(first)
    expect(first.database).toMatchObject({ title: '产品路线图与任务追踪', rowCount: 8 })
    expect(first.properties.map(field => field.type)).toEqual([
      'title', 'status', 'select', 'multi_select', 'date', 'number', 'checkbox', 'formula', 'url'
    ])
    expect(first.views.map(view => view.type)).toEqual(['table', 'board', 'calendar', 'gallery', 'list'])
    expect(first.views[1]?.config.groupByPropertyId).toBe(first.properties[1]?.id)
    expect(first.views[2]?.config.datePropertyId).toBe(first.properties[4]?.id)
    expect(new Set(first.rows.map(row => row.docId)).size).toBe(8)
    for (const row of first.rows) {
      expect(manager.documents.get(row.docId)?.plainText).toContain('## 验收标准')
      const state = displayValue(row, first.properties[1]!)
      const progress = row.computedValues?.[first.properties[7]!.id]
      if (state === '进行中') expect(progress).toBe('50%')
      if (state === '已完成') expect(progress).toBe('100%')
    }
    const status = first.properties[1]!
    repo.moveRow(first.rows[0]!.id, { groupPropertyId: status.id, groupValue: '已完成' })
    expect(repo.get(first.database.id)?.rows.at(-1)?.computedValues?.[first.properties[7]!.id]).toBe('100%')
    repo.delete(first.database.id)
    expect(ensureShowcaseDatabase(manager)).toBeNull()
    expect(repo.list()).toEqual([])
  })

  it('does not inject demo records into an existing database', () => {
    repo.delete(repo.list()[0]!.id)
    const mine = repo.create({ title: '工作笔记' })
    expect(ensureShowcaseDatabase(manager)).toEqual(mine)
    expect(repo.list()).toHaveLength(1)
  })
})

describe('relations, aggregation and computed dependencies', () => {
  it('resolves all rollups across databases, through formulas, renames, edits and deletions', () => {
    const work = repo.create({ title: '工单' })
    const project = repo.create({ title: '项目' })
    const id = work.database.id
    const pid = project.database.id
    const hours = repo.addProperty(id, { name: '工时', type: 'number' })
    const done = repo.addProperty(id, { name: '完成', type: 'checkbox' })
    const doubled = repo.addProperty(id, { name: '双倍', type: 'formula', config: { expression: 'prop("工时") * 2' } })
    const first = repo.createRow(id, { title: '甲', values: { [hours.id]: 3, [done.id]: true } })
    const second = repo.createRow(id, { title: '乙', values: { [hours.id]: 7 } })
    const relation = repo.addProperty(pid, { name: '任务', type: 'relation', config: { targetDatabaseId: id } })
    const formula = repo.addProperty(pid, { type: 'formula', name: '金额', config: { expression: 'prop("sum") * 5' } })
    const metrics = new Map(aggregations.map(aggregation => {
      const target = aggregation === 'percent_checked' ? done : aggregation === 'show_original' ? work.properties[0]! : doubled
      const field = repo.addProperty(pid, { name: aggregation, type: 'rollup', config: {
        relationPropertyId: relation.id, targetPropertyId: target.id, aggregation
      } })
      return [aggregation, field.id]
    }))
    const p = repo.createRow(pid, { title: '项目 A', values: { [relation.id]: [first.id, second.id, first.id] } })
    expect(p.values[relation.id]).toEqual([first.id, second.id])
    const read = () => repo.get(pid)!.rows[0]!.computedValues!
    const values = read()
    expect(values[relation.id]).toEqual(['甲', '乙'])
    expect(values[formula.id]).toBe(100)
    const snapshot = repo.get(pid)!
    const standalone = new DatabaseQueryEngine(snapshot)
    expect(standalone.query({}, '甲').rows[0]?.computedValues).toEqual(values)
    const updated = repo.get(id)!
    updated.rows[0]!.values[hours.id] = 5
    expect(new DatabaseQueryEngine(snapshot, [updated]).rows[0]?.computedValues?.[formula.id]).toBe(120)
    expect(Object.fromEntries([...metrics].map(([agg, key]) => [agg, values[key]]))).toEqual({
      count: 2, sum: 20, avg: 10, min: 6, max: 14, percent_checked: 0.5, show_original: ['甲', '乙']
    })
    expect(() => repo.deleteProperty(doubled.id)).toThrow(/汇总/)
    expect(() => repo.deleteProperty(hours.id)).toThrow(/公式/)
    expect(() => repo.updateRow(p.id, { values: { [relation.id]: [p.id] } })).toThrow()
    expect(() => repo.updateRow(p.id, { values: { [formula.id]: 4 } })).toThrow(/只读/)
    repo.updateProperty(hours.id, { name: '小时数' })
    expect(repo.get(id)?.properties.at(-1)?.config.expression).toBe('prop("小时数") * 2')
    repo.updateRow(first.id, { values: { [hours.id]: 10 } })
    expect(read()[formula.id]).toBe(170)
    repo.deleteRow(second.id)
    expect(read()[metrics.get('count')!]).toBe(1)
    expect(read()[metrics.get('percent_checked')!]).toBe(1)
    repo.deleteRow(first.id)
    expect(read()[metrics.get('avg')!]).toBeNull()
    expect(read()[metrics.get('sum')!]).toBe(0)
  })

  it('limits aggregation fan-out and ignores non-numeric values without losing zeros', () => {
    const repeated = Array.from({ length: 1000 }, () => 1)
    expect(() => aggregate(Array.from({ length: 11 }, () => repeated), 'show_original')).toThrow(/过长/)
    expect(aggregate([0, null, true, '9', false, 6], 'avg')).toBe(3)
    expect(aggregate([0, null, 3], 'min')).toBe(0)
    expect(aggregate([], 'percent_checked')).toBe(0)
    expect(aggregate([null, '文档'], 'max')).toBeNull()
  })

  it('terminates circular dependencies through self-relations and isolates errors to their own cells', () => {
    const { id } = repo.create({ title: '循环' }).database
    const a = repo.addProperty(id, { name: 'A', type: 'formula', config: { expression: 'prop("B") + 1' } })
    const b = repo.addProperty(id, { name: 'B', type: 'formula', config: { expression: 'prop("A")' } })
    const valid = repo.addProperty(id, { name: 'C', type: 'formula', config: { expression: 'if(true, 6, prop("A"))' } })
    const rel = repo.addProperty(id, { name: '父', type: 'relation', config: { targetDatabaseId: id } })
    const node = repo.addProperty(id, { name: '深度', type: 'formula', config: { expression: 'prop("总深度") + 1' } })
    const sum = repo.addProperty(id, { name: '总深度', type: 'rollup',
      config: { aggregation: 'sum', relationPropertyId: rel.id, targetPropertyId: node.id } })
    const first = repo.createRow(id)
    const second = repo.createRow(id, { values: { [rel.id]: [first.id] } })
    repo.updateRow(first.id, { values: { [rel.id]: [second.id] } })
    for (const row of repo.get(id)!.rows) {
      for (const field of [a, b, node, sum]) {
        expect(row.computedValues?.[field.id]).toBeNull()
        expect(row.computationErrors?.[field.id]).toContain('循环依赖')
      }
      expect(row.computedValues?.[valid.id]).toBe(6)
    }
    repo.updateRow(first.id, { values: { [rel.id]: [] } })
    expect(repo.get(id)!.rows[1]?.computedValues?.[node.id]).toBe(2)
  })
})

describe('DatabaseQueryEngine', () => {
  function fixture() {
    const db = repo.create({ title: '查询测试' })
    const { id } = db.database
    const title = db.properties[0]!.id
    const status = repo.addProperty(id, { name: '状态', type: 'status', config: { options: [
      { id: 'busy', label: '进行中', color: 'blue' }, { id: 'todo', label: '计划', color: 'gray' },
      { id: 'done', label: '完成', color: 'green' }
    ] } }).id
    const amount = repo.addProperty(id, { name: '数量', type: 'number' }).id
    const check = repo.addProperty(id, { name: '启用', type: 'checkbox' }).id
    const date = repo.addProperty(id, { name: '截止', type: 'date' }).id
    for (const [name, state, n, enabled, day] of [
      ['B', 'todo', 4, true, '2026-01-07'], ['A', 'busy', 4, false, '2026-02-02'],
      ['C', 'todo', 9, true, '2026-01-12'], ['D', null, 1, false, null], ['E', 'busy', null, false, null]
    ] as const) {
      repo.createRow(id, { title: name, values: { [status]: state, [amount]: n, [check]: enabled, [date]: day } })
    }
    const detail: DatabaseDetail = repo.get(id)!
    return { engine: new DatabaseQueryEngine(detail), title, status, amount, check, date }
  }

  it('filters nested and/or trees, then sorts, groups in option order and computes filtered footers', () => {
    const { engine, title, status, amount, check } = fixture()
    const result = engine.query({
      filter: { conjunction: 'and', conditions: [
        { id: '1', propertyId: amount, operator: 'gte', value: 4 },
        { conjunction: 'or', conditions: [
          { id: '2', propertyId: status, operator: 'equals', value: '进行中' },
          { id: '3', propertyId: check, operator: 'is_checked' }
        ] }
      ] },
      sorts: [{ propertyId: amount, direction: 'desc' }, { propertyId: title, direction: 'asc' }],
      groupByPropertyId: status, summaries: { [title]: 'count', [amount]: 'sum', [check]: 'percent_checked' }
    })
    expect(result.rows.map(r => r.title)).toEqual(['C', 'A', 'B'])
    expect(result.summaries).toEqual({ [title]: 3, [amount]: 17, [check]: 2 / 3 })
    expect(result.groups.map(g => [g.label, g.rows.map(r => r.title).join('')])).toEqual([
      ['进行中', 'A'], ['计划', 'CB'], ['完成', ''], ['未分组', '']
    ])
    expect(engine.query({ groupByPropertyId: status }).groups.at(-1)?.rows[0]?.title).toBe('D')
    expect(engine.query({}, '进行中').rows.map(r => r.title)).toEqual(['A', 'E'])
    expect(engine.query({ sorts: [{ propertyId: amount, direction: 'desc' }] }).rows.map(r => r.title)).toEqual(['C', 'B', 'A', 'D', 'E'])
    expect(engine.query().rows.map(r => r.title)).toEqual(['B', 'A', 'C', 'D', 'E'])
  })

  it('supports comparisons, substring matching, date and empty checks, and keeps false distinct from empty', () => {
    const { engine, title, status, amount, date, check } = fixture()
    for (const [propertyId, operator, value, names] of [
      [status, 'equals', 'todo', 'BC'], [status, 'not_equals', 'todo', 'ADE'],
      [status, 'contains', '进行', 'AE'], [title, 'not_contains', 'a', 'BCDE'],
      [amount, 'gt', 4, 'C'], [amount, 'lt', 4, 'D'], [amount, 'lte', 4, 'BAD'],
      [date, 'before', '2026-02-01', 'BC'], [date, 'after', '2026-01-07', 'AC'],
      [date, 'is_empty', null, 'DE'], [date, 'is_not_empty', null, 'BAC'],
      [check, 'is_unchecked', null, 'ADE'], [check, 'is_empty', null, '']
    ] as const) {
      const query = engine.query({ filter: { conjunction: 'and', conditions: [{ id: 'x', propertyId, operator, value }] } })
      expect(query.rows.map(row => row.title).join(''), operator).toBe(names)
    }
  })
})
