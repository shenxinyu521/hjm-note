import type {
  CellValue, DatabaseProperty, DatabaseRowRecord, FilterGroup, MoveRowInput, ViewConfig
} from '../contracts/database'
import { rankBetween } from '../ids'

/** "before" is the successor, "after" is the predecessor. Hidden/filtered rows still own ranks. */
export function rankForMove(rows: Pick<DatabaseRowRecord, 'id' | 'rank'>[], id: string, move: MoveRowInput) {
  const others = rows.filter(row => row.id !== id)
  function locate(rowId: string) {
    const index = others.findIndex(row => row.id === rowId)
    if (index === -1) throw new Error('移动位置不属于当前数据库')
    return index
  }
  const before = move.beforeRowId ? locate(move.beforeRowId) : others.length
  const after = move.afterRowId ? locate(move.afterRowId) : before - 1
  if (after >= before) throw new Error('移动位置无效')
  return rankBetween(others[after]?.rank ?? null, others[after + 1]?.rank ?? null)
}

export function withoutProperty(config: ViewConfig, propertyId: string): ViewConfig {
  function remove(group: FilterGroup): FilterGroup {
    const conditions: FilterGroup['conditions'] = []
    for (const entry of group.conditions) {
      if ('conditions' in entry) {
        const child = remove(entry)
        if (child.conditions.length) conditions.push(child)
      } else if (entry.propertyId !== propertyId) conditions.push(entry)
    }
    return { conjunction: group.conjunction, conditions }
  }
  const next = { ...config }
  if (next.visiblePropertyIds) next.visiblePropertyIds = next.visiblePropertyIds.filter(id => id !== propertyId)
  if (next.sorts) next.sorts = next.sorts.filter(s => s.propertyId !== propertyId)
  if (next.filter) next.filter = remove(next.filter)
  if (next.groupByPropertyId === propertyId) next.groupByPropertyId = null
  if (next.datePropertyId === propertyId) next.datePropertyId = null
  if (next.columnWidths) { next.columnWidths = { ...next.columnWidths }; delete next.columnWidths[propertyId] }
  if (next.summaries) { next.summaries = { ...next.summaries }; delete next.summaries[propertyId] }
  return next
}

export function retainedOptions(property: DatabaseProperty, value: CellValue): CellValue {
  const ids = new Set(property.config.options?.map(option => option.id))
  if (Array.isArray(value)) return value.filter(id => typeof id === 'string' && ids.has(id))
  return typeof value === 'string' && ids.has(value) ? value : null
}
