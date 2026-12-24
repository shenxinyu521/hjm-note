import type {
  CellValue, DatabaseDetail, DatabaseProperty, DatabaseRowRecord, FilterCondition, FilterGroup,
  SelectOption, ViewConfig
} from '../contracts/database'
import { aggregate, cellValue, computeRows, displayValue, isChoice } from './calculation'
import { isEmpty } from './evaluator'

export { aggregate, cellValue, computeRows, displayValue, isChoice }

export interface RowGroup {
  key: string | null
  label: string
  option?: SelectOption
  rows: DatabaseRowRecord[]
}
export interface QueryResult {
  rows: DatabaseRowRecord[]
  groups: RowGroup[]
  summaries: Record<string, CellValue>
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const fold = (value: unknown) => String(value ?? '').toLowerCase()
function compare(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b)
  return collator.compare(String(a), String(b))
}

function same(a: CellValue, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b)
    ? a.length === b.length && a.every((v, i) => v === b[i])
    : a.some(v => v === b)
  return typeof a === 'string' && typeof b === 'string' ? fold(a) === fold(b) : a === b
}

function matches(row: DatabaseRowRecord, property: DatabaseProperty, filter: FilterCondition) {
  const raw = cellValue(row, property)
  const displayed = displayValue(row, property)
  const expected = filter.value
  const equal = () => same(raw, expected) || same(displayed, expected)
  const contains = () => {
    if (Array.isArray(raw) && raw.some(v => v === expected)) return true
    const values = Array.isArray(displayed) ? displayed : [displayed]
    return values.some(v => fold(v).includes(fold(expected)))
  }
  switch (filter.operator) {
    case 'equals': return equal()
    case 'not_equals': return !equal()
    case 'contains': return contains()
    case 'not_contains': return !contains()
    case 'is_empty': return isEmpty(displayed)
    case 'is_not_empty': return !isEmpty(displayed)
    case 'is_checked': return raw === true
    case 'is_unchecked': return raw === false || isEmpty(raw)
    default: {
      if (isEmpty(displayed) || isEmpty(expected)) return false
      const delta = compare(displayed, expected)
      switch (filter.operator) {
        case 'gt': case 'after': return delta > 0
        case 'gte': return delta >= 0
        case 'lt': case 'before': return delta < 0
        case 'lte': return delta <= 0
      }
    }
  }
}

function groupRows(rows: DatabaseRowRecord[], property: DatabaseProperty): RowGroup[] {
  const groups = new Map<string, RowGroup>()
  for (const option of property.config.options ?? []) {
    groups.set(option.id, { key: option.id, label: option.label, option, rows: [] })
  }
  const empty: RowGroup = { key: null, label: '未分组', rows: [] }
  for (const row of rows) {
    const value = cellValue(row, property)
    if (isEmpty(value)) { empty.rows.push(row); continue }
    const items = Array.isArray(value) ? value : [value]
    for (const v of new Set(items)) {
      const key = String(v)
      if (isChoice(property) && !groups.has(key)) { empty.rows.push(row); continue }
      if (!groups.has(key)) groups.set(key, { key, label: key, rows: [] })
      groups.get(key)!.rows.push(row)
    }
  }
  return [...groups.values(), empty]
}

export class DatabaseQueryEngine {
  readonly rows: DatabaseRowRecord[]
  private readonly properties: Map<string, DatabaseProperty>

  constructor(detail: DatabaseDetail, related: readonly DatabaseDetail[] = [], now?: Date) {
    this.properties = new Map(detail.properties.map(p => [p.id, p]))
    this.rows = computeRows(detail, related, now)
  }

  private filter(row: DatabaseRowRecord, group: FilterGroup): boolean {
    if (!group.conditions.length) return true
    const test = (condition: FilterCondition | FilterGroup): boolean => {
      if ('conditions' in condition) return this.filter(row, condition)
      const property = this.properties.get(condition.propertyId)
      return !!property && matches(row, property, condition)
    }
    return group.conjunction === 'and' ? group.conditions.every(test) : group.conditions.some(test)
  }

  query(config: ViewConfig = {}, search = ''): QueryResult {
    const needle = fold(search.trim())
    const fields = [...this.properties.values()]
    const rows = this.rows.filter(row => {
      if (config.filter && !this.filter(row, config.filter)) return false
      return !needle || fold(row.title).includes(needle) || fold(row.excerpt).includes(needle) ||
        fields.some(p => fold(displayValue(row, p)).includes(needle))
    })
    const sorts = (config.sorts ?? []).flatMap(rule => {
      const property = this.properties.get(rule.propertyId)
      return property ? [{ property, sign: rule.direction === 'asc' ? 1 : -1 }] : []
    })
    if (sorts.length) rows.sort((a, b) => {
      for (const { property, sign } of sorts) {
        const x = displayValue(a, property)
        const y = displayValue(b, property)
        const missing = Number(isEmpty(x)) - Number(isEmpty(y))
        if (missing) return missing // Empty values stay last, even in descending order.
        const options = property.config.options
        const delta = options && property.type !== 'multi_select'
          ? options.findIndex(o => o.label === x) - options.findIndex(o => o.label === y)
          : compare(x, y)
        if (delta) return sign * delta
      }
      return 0 // Preserve the fractional rank order supplied by the repository.
    })
    const groupBy = this.properties.get(config.groupByPropertyId ?? '')
    const summaries: Record<string, CellValue> = {}
    for (const [id, summary] of Object.entries(config.summaries ?? {})) {
      const property = this.properties.get(id)
      if (!property || summary === 'none') continue
      summaries[id] = aggregate(rows.map(row => cellValue(row, property)), summary)
    }
    return { rows, groups: groupBy ? groupRows(rows, groupBy) : [], summaries }
  }
}
