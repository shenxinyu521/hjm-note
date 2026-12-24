import type {
  Aggregation, CellValue, DatabaseDetail, DatabaseProperty, DatabaseRowRecord
} from '../contracts/database'
import { evaluateFormula } from './evaluator'
import { parseFormula, type FormulaNode } from './parser'

export function isChoice(property: Pick<DatabaseProperty, 'type'>) {
  return property.type === 'status' || property.type === 'select' || property.type === 'multi_select'
}

export function cellValue(row: DatabaseRowRecord, property: DatabaseProperty): CellValue {
  if (property.type === 'title') return row.title
  if (property.type === 'rollup' || property.type === 'formula') return row.computedValues?.[property.id] ?? null
  return row.values[property.id] ?? (property.type === 'checkbox' ? false : null)
}

/** Keep stable IDs in storage and in pickers. Expressions and quick search see the human labels. */
export function displayValue(row: DatabaseRowRecord, property: DatabaseProperty): CellValue {
  const value = cellValue(row, property)
  if (property.type === 'relation') return row.computedValues?.[property.id] ?? []
  if (!isChoice(property) || value === null) return value
  const label = (v: unknown) => property.config.options?.find(o => o.id === v)?.label ?? String(v)
  return Array.isArray(value) ? value.map(label) : label(value)
}

export function aggregate(values: CellValue[], aggregation: Aggregation): CellValue {
  if (aggregation === 'count') return values.length
  if (aggregation === 'show_original') {
    // Chained rollups can otherwise multiply the same short list at each hop.
    const result: Extract<CellValue, unknown[]> = []
    for (const value of values) {
      const items = Array.isArray(value) ? value : [value]
      if (result.length + items.length > 10_000) throw new Error('汇总结果过长')
      result.push(...items)
    }
    return result
  }
  if (aggregation === 'percent_checked') {
    return values.length ? values.filter(v => v === true).length / values.length : 0
  }
  let total = 0
  let count = 0
  let min = Infinity
  let max = -Infinity
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    count++
    total += value
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  if (aggregation === 'sum') return Number.isFinite(total) ? total : null
  if (!count) return null
  if (aggregation === 'avg') return Number.isFinite(total) ? total / count : null
  return aggregation === 'min' ? min : max
}

function index(detail: DatabaseDetail) {
  return {
    rows: new Map(detail.rows.map(row => [row.id, row])),
    properties: new Map(detail.properties.map(property => [property.id, property])),
    names: new Map(detail.properties.map(property => [property.name, property]))
  }
}
type DatabaseIndex = ReturnType<typeof index>

function message(error: unknown) { return error instanceof Error ? error.message : '计算失败' }

/** One cache per snapshot. The graph can span databases, rows, rollups and formulas. */
export function computeRows(detail: DatabaseDetail, related: readonly DatabaseDetail[] = [], now = new Date()) {
  const sources = new Map(related.map(source => [source.database.id, index(source)]))
  sources.set(detail.database.id, index(detail))
  const parsed = new Map<string, FormulaNode | Error>()
  const cache = new Map<string, CellValue | Error>()
  const active = new Set<string>()

  function links(row: DatabaseRowRecord, property: DatabaseProperty) {
    const target = sources.get(property.config.targetDatabaseId ?? '')
    if (!target) throw new Error('找不到关联数据库')
    const ids = cellValue(row, property)
    const rows: DatabaseRowRecord[] = []
    for (const id of new Set(Array.isArray(ids) ? ids : [ids])) {
      const match = typeof id === 'string' && target.rows.get(id)
      if (match) rows.push(match)
    }
    return { target, rows }
  }

  function calculate(source: DatabaseIndex, row: DatabaseRowRecord, property: DatabaseProperty): CellValue {
    const config = property.config
    // An IPC snapshot already includes resolved links/rollups. Keep them usable for
    // standalone queries until the renderer has the corresponding foreign snapshot.
    const link = property.type === 'rollup' ? source.properties.get(config.relationPropertyId ?? '') : property
    if (link?.type === 'relation' && !sources.has(link.config.targetDatabaseId ?? '') &&
        row.computedValues && Object.hasOwn(row.computedValues, property.id) && !row.computationErrors?.[property.id]) {
      return row.computedValues[property.id]!
    }
    if (property.type === 'relation') return links(row, property).rows.map(item => item.title)
    if (property.type === 'rollup') {
      if (link?.type !== 'relation' || !config.aggregation) throw new Error('汇总需要关联属性')
      const { target, rows } = links(row, link)
      const field = target.properties.get(config.targetPropertyId ?? '')
      if (!field) throw new Error('找不到汇总属性')
      if (config.aggregation === 'count') return rows.length
      return aggregate(rows.map(item => resolve(target, item, field)), config.aggregation)
    }
    let formula = parsed.get(property.id)
    if (!formula) {
      try { formula = parseFormula(config.expression ?? '') }
      catch (error) { formula = new Error(message(error)) }
      parsed.set(property.id, formula)
    }
    if (formula instanceof Error) throw formula
    const result = evaluateFormula(formula, {
      now,
      getProperty(name) {
        const dependency = source.names.get(name)
        if (!dependency) throw new Error(`找不到属性“${name}”`)
        return resolve(source, row, dependency)
      }
    })
    if (!result.ok) throw new Error(result.error)
    return result.value
  }

  function resolve(source: DatabaseIndex, row: DatabaseRowRecord, property: DatabaseProperty): CellValue {
    if (property.type !== 'formula' && property.type !== 'rollup' && property.type !== 'relation') {
      return displayValue(row, property)
    }
    const key = row.id + ':' + property.id
    const result = cache.get(key)
    if (result instanceof Error) throw result
    if (result !== undefined) return result
    if (active.has(key)) throw new Error(`检测到循环依赖：${property.name}`)
    if (active.size >= 64) throw new Error('属性依赖过深')
    active.add(key)
    try {
      const value = calculate(source, row, property)
      cache.set(key, value)
      return value
    } catch (error) {
      cache.set(key, new Error(message(error)))
      throw error
    } finally {
      active.delete(key)
    }
  }

  const root = sources.get(detail.database.id)!
  const derived = detail.properties.filter(p => ['formula', 'rollup', 'relation'].includes(p.type))
  return detail.rows.map((row): DatabaseRowRecord => {
    const computedValues: Record<string, CellValue> = {}
    const computationErrors: Record<string, string> = {}
    for (const property of derived) {
      try { computedValues[property.id] = resolve(root, row, property) }
      catch (error) {
        computedValues[property.id] = null
        computationErrors[property.id] = message(error)
      }
    }
    return { ...row, computedValues, computationErrors }
  })
}
