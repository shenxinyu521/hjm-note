import { z } from 'zod'
import type {
  CellValue, DatabaseProperty, DatabaseViewType, FilterGroup, PropertyConfig, PropertyType, ViewConfig
} from '../../../shared/contracts/database'
import { isChoice, parseFormula } from '../../../shared/formula'
import type { Connection } from '../../db/connection'

export function validateProperty(db: Connection, databaseId: string, type: PropertyType, config: PropertyConfig) {
  if (type === 'formula') parseFormula(config.expression ?? '')
  if (type === 'relation') {
    if (!config.targetDatabaseId || !db.get(
      'SELECT 1 FROM databases WHERE id=? AND deleted_at IS NULL', config.targetDatabaseId
    )) throw new Error('请选择关联数据库')
  }
  if (type === 'rollup') {
    const { relationPropertyId, targetPropertyId, aggregation } = config
    if (!relationPropertyId || !targetPropertyId || !aggregation) throw new Error('请选择关联属性、汇总属性和计算方式')
    const target = db.get<{ type: PropertyType }>(`SELECT target.type FROM database_properties rel
      JOIN database_properties target ON target.database_id=json_extract(rel.config_json,'$.targetDatabaseId')
      JOIN databases d ON d.id=target.database_id AND d.deleted_at IS NULL
      WHERE rel.database_id=? AND rel.id=? AND rel.type='relation' AND target.id=?
        AND rel.deleted_at IS NULL AND target.deleted_at IS NULL`, databaseId, relationPropertyId, targetPropertyId)
    if (!target) throw new Error('汇总属性与关联数据库不匹配')
    if (aggregation === 'percent_checked' && target.type !== 'checkbox') throw new Error('请选择复选框属性')
    if (['sum', 'avg', 'min', 'max'].includes(aggregation) && !['number', 'formula', 'rollup'].includes(target.type)) {
      throw new Error('请选择数值属性')
    }
  }
}

export function validateView(properties: DatabaseProperty[], type: DatabaseViewType, config: ViewConfig) {
  const fields = new Map(properties.map(property => [property.id, property]))
  function field(id: string) {
    const property = fields.get(id)
    if (!property) throw new Error('视图包含其他数据库或已删除的属性')
    return property
  }
  function check(group: FilterGroup) {
    for (const entry of group.conditions) {
      if ('conditions' in entry) check(entry)
      else field(entry.propertyId)
    }
  }
  if (config.filter) check(config.filter)
  config.sorts?.forEach(sort => field(sort.propertyId))
  config.visiblePropertyIds?.forEach(field)
  Object.keys(config.columnWidths ?? {}).forEach(field)
  Object.keys(config.summaries ?? {}).forEach(field)
  if (config.datePropertyId && field(config.datePropertyId).type !== 'date') throw new Error('请选择日期属性')
  if (config.groupByPropertyId) {
    const group = field(config.groupByPropertyId)
    if (type === 'board' && !['select', 'status'].includes(group.type)) throw new Error('看板需要状态或单选属性')
  }
}

function normalize(db: Connection, property: DatabaseProperty, value: CellValue): CellValue {
  const { type, config, name } = property
  if (type === 'formula' || type === 'rollup') throw new Error('计算属性只读')
  if (value === null) return null
  if (isChoice(property)) {
    function option(item: unknown) {
      const selected = config.options?.find(o => o.id === item) ?? config.options?.find(o => o.label === item)
      if (!selected) throw new Error(`“${name}”中没有这个选项`)
      return selected.id
    }
    if (type === 'multi_select' && Array.isArray(value)) return [...new Set(value.map(option))]
    if (type !== 'multi_select') return option(value)
  }
  if (type === 'relation' && Array.isArray(value)) {
    const ids = [...new Set(value)]
    const valid = db.get<{ n: number }>(`SELECT count(*) AS n FROM database_rows r
      JOIN documents doc ON doc.id=r.doc_id JOIN databases d ON d.id=r.database_id
      WHERE r.database_id=? AND r.id IN (SELECT value FROM json_each(?))
      AND r.deleted_at IS NULL AND doc.deleted_at IS NULL AND d.deleted_at IS NULL`,
      config.targetDatabaseId ?? '', JSON.stringify(ids))
    if (ids.some(item => typeof item !== 'string') || valid?.n !== ids.length) throw new Error('关联记录不存在或不属于目标数据库')
    return ids
  }
  if (type === 'number' && typeof value === 'number') return value
  if (type === 'checkbox' && typeof value === 'boolean') return value
  if (type === 'date' && typeof value === 'string' && z.iso.date().safeParse(value).success) return value
  if (typeof value === 'string' && ['text', 'url', 'email'].includes(type)) return value
  throw new Error(`“${name}”的值与属性类型不符`)
}

export function normalizeValues(db: Connection, properties: DatabaseProperty[], input: Record<string, CellValue> = {}) {
  const fields = new Map(properties.map(property => [property.id, property]))
  const values: Record<string, CellValue> = {}
  let title: string | undefined
  for (const [id, value] of Object.entries(input)) {
    const property = fields.get(id)
    if (!property) throw new Error('找不到当前数据库中的属性')
    if (property.type === 'title') {
      if (typeof value !== 'string' || value.length > 1024) throw new Error('标题无效')
      title = value
    } else values[id] = normalize(db, property, value)
  }
  return { title, values }
}
