import { z } from 'zod'
import type { Database, Entity } from '../types'

export const propertyTypes = [
  'title', 'text', 'number', 'select', 'multi_select', 'status', 'date', 'checkbox',
  'url', 'email', 'relation', 'rollup', 'formula'
] as const
export const viewTypes = ['table', 'board', 'calendar', 'gallery', 'list'] as const
export const optionColors = ['gray', 'terracotta', 'amber', 'green', 'blue', 'purple', 'rose'] as const
export const aggregations = ['count', 'sum', 'avg', 'min', 'max', 'percent_checked', 'show_original'] as const
export const filterOperators = [
  'equals', 'not_equals', 'contains', 'not_contains', 'gt', 'gte', 'lt', 'lte',
  'is_empty', 'is_not_empty', 'before', 'after', 'is_checked', 'is_unchecked'
] as const

export const propertyTypeSchema = z.enum(propertyTypes)
export const databaseViewTypeSchema = z.enum(viewTypes)
export type PropertyType = typeof propertyTypes[number]
export type DatabaseViewType = typeof viewTypes[number]
export type Aggregation = typeof aggregations[number]
export type Summary = Exclude<Aggregation, 'show_original'> | 'none'

const id = z.uuidv7()
const text = z.string().refine(value => !value.includes('\0'), '文本不能包含空字符')
const name = text.trim().min(1).max(100)
const title = text.max(1024)
const icon = text.max(64).nullable()
const optionId = text.min(1).max(100)
const scalar = z.union([text.max(100_000), z.number(), z.boolean(), z.null()])
export const cellValueSchema = z.union([scalar, z.array(scalar).max(10_000)])
export type CellValue = z.infer<typeof cellValueSchema>
export const cellValuesSchema = z.record(id, cellValueSchema)

export const selectOptionSchema = z.strictObject({
  id: optionId, label: name, color: z.enum(optionColors)
})
export type SelectOption = z.infer<typeof selectOptionSchema>

export const propertyConfigSchema = z.strictObject({
  options: z.array(selectOptionSchema).max(500).refine(options =>
    new Set(options.map(item => item.id)).size === options.length &&
    new Set(options.map(item => item.label)).size === options.length, '选项不能重复').optional(),
  numberFormat: z.enum(['number', 'percent', 'currency']).optional(),
  targetDatabaseId: id.optional(),
  relationPropertyId: id.optional(),
  targetPropertyId: id.optional(),
  aggregation: z.enum(aggregations).optional(),
  expression: text.max(8192).optional()
})
export type PropertyConfig = z.infer<typeof propertyConfigSchema>

export interface FilterCondition {
  id: string
  propertyId: string
  operator: typeof filterOperators[number]
  value?: unknown
}
export interface FilterGroup {
  conjunction: 'and' | 'or'
  conditions: (FilterCondition | FilterGroup)[]
}
export const filterConditionSchema = z.strictObject({
  id: optionId, propertyId: id, operator: z.enum(filterOperators), value: cellValueSchema.optional()
})

// A structured-clone payload can repeat a subtree by reference. Bound total work before
// Zod recursively copies the input, not just the depth of a single branch.
function withinFilterBudget(value: unknown) {
  const pending = [value]
  let remaining = 256
  while (pending.length) {
    if (--remaining < 0) return false
    const node = pending.pop()
    if (node && typeof node === 'object' && 'conditions' in node && Array.isArray(node.conditions)) {
      if (node.conditions.length + pending.length > remaining) return false
      pending.push(...node.conditions)
    }
  }
  return true
}

function filterSchema(depth: number): z.ZodType<FilterGroup> {
  return z.strictObject({
    conjunction: z.enum(['and', 'or']),
    conditions: z.array(depth === 0 ? filterConditionSchema :
      z.union([filterConditionSchema, filterSchema(depth - 1)])).max(100)
  })
}
export const filterGroupSchema = z.unknown().refine(withinFilterBudget, '筛选条件过多').pipe(filterSchema(8))
export const sortRuleSchema = z.strictObject({ propertyId: id, direction: z.enum(['asc', 'desc']) })
export type SortRule = z.infer<typeof sortRuleSchema>
export const viewConfigSchema = z.strictObject({
  rowTemplateDocId: z.uuidv7().nullable().optional(),
  filter: filterGroupSchema.optional(),
  sorts: z.array(sortRuleSchema).max(100).optional(),
  groupByPropertyId: id.nullable().optional(),
  datePropertyId: id.nullable().optional(),
  visiblePropertyIds: z.array(id).optional(),
  columnWidths: z.record(id, z.number().min(64).max(1600)).optional(),
  cardSize: z.enum(['sm', 'md', 'lg']).optional(),
  summaries: z.record(id, z.enum(['none', 'count', 'sum', 'avg', 'min', 'max', 'percent_checked'])).optional()
})
export type ViewConfig = z.infer<typeof viewConfigSchema>

export interface DatabaseSummary extends Database {
  rowCount: number
}
interface RankedEntity extends Entity {
  databaseId: string
  rank: string
}
export interface DatabaseProperty extends RankedEntity {
  name: string
  type: PropertyType
  config: PropertyConfig
}
export interface DatabaseView extends RankedEntity {
  name: string
  type: DatabaseViewType
  config: ViewConfig
}
export interface DatabaseRowRecord extends RankedEntity {
  docId: string
  title: string
  icon: string | null
  values: Record<string, CellValue>
  computedValues?: Record<string, CellValue>
  computationErrors?: Record<string, string>
  excerpt?: string
}
export interface DatabaseDetail {
  database: DatabaseSummary
  properties: DatabaseProperty[]
  views: DatabaseView[]
  rows: DatabaseRowRecord[]
}

const entity = z.strictObject({
  id, createdAt: z.int(), updatedAt: z.int(), deletedAt: z.int().nullable(), revision: z.int().positive()
})
const ranked = entity.extend({ databaseId: id, rank: text.min(1) })
export const databaseSummarySchema = entity.extend({
  docId: id.nullable(), title, icon, description: text.nullable(), rowCount: z.int().nonnegative()
}) satisfies z.ZodType<DatabaseSummary>
export const databasePropertySchema = ranked.extend({
  name, type: propertyTypeSchema, config: propertyConfigSchema
}) satisfies z.ZodType<DatabaseProperty>
export const databaseViewSchema = ranked.extend({
  name, type: databaseViewTypeSchema, config: viewConfigSchema
}) satisfies z.ZodType<DatabaseView>
export const databaseRowSchema = ranked.extend({
  docId: id, title, icon, values: cellValuesSchema, computedValues: cellValuesSchema.optional(),
  computationErrors: z.record(id, text).optional(), excerpt: text.optional()
}) satisfies z.ZodType<DatabaseRowRecord>
export const databaseDetailSchema = z.strictObject({
  database: databaseSummarySchema, properties: z.array(databasePropertySchema),
  views: z.array(databaseViewSchema), rows: z.array(databaseRowSchema)
}) satisfies z.ZodType<DatabaseDetail>

export const createDatabaseSchema = z.strictObject({
  id: id.optional(), title, icon: icon.optional(), description: text.max(10_000).nullable().optional(),
  docId: id.nullable().optional()
})
export const updateDatabaseSchema = createDatabaseSchema.omit({ id: true }).partial()
export const createPropertySchema = z.strictObject({
  id: id.optional(), name, type: propertyTypeSchema, config: propertyConfigSchema.optional()
})
export const updatePropertySchema = createPropertySchema.omit({ id: true }).partial()
export const createViewSchema = z.strictObject({
  id: id.optional(), name, type: databaseViewTypeSchema, config: viewConfigSchema.optional()
})
export const updateViewSchema = createViewSchema.omit({ id: true }).partial()
export const createRowSchema = z.strictObject({
  id: id.optional(), docId: id.optional(), title: title.optional(), icon: icon.optional(),
  plainText: text.max(10_000_000).optional(), values: cellValuesSchema.optional()
})
export const updateRowSchema = createRowSchema.omit({ id: true, docId: true })
export const moveRowSchema = z.strictObject({
  beforeRowId: id.nullable().optional(), afterRowId: id.nullable().optional(),
  groupPropertyId: id.optional(), groupValue: cellValueSchema.optional()
}).refine(input => (input.groupPropertyId === undefined) === (input.groupValue === undefined),
  '请同时指定分组属性和值')

export type CreateDatabaseInput = z.infer<typeof createDatabaseSchema>
export type UpdateDatabaseInput = z.infer<typeof updateDatabaseSchema>
export type CreatePropertyInput = z.infer<typeof createPropertySchema>
export type UpdatePropertyInput = z.infer<typeof updatePropertySchema>
export type CreateViewInput = z.infer<typeof createViewSchema>
export type UpdateViewInput = z.infer<typeof updateViewSchema>
export type CreateRowInput = z.infer<typeof createRowSchema>
export type UpdateRowInput = z.infer<typeof updateRowSchema>
export type MoveRowInput = z.infer<typeof moveRowSchema>

export interface DatabaseIpcContract {
  'databases:list': () => DatabaseSummary[]
  'databases:get': (databaseId: string) => DatabaseDetail | null
  'databases:create': (input: CreateDatabaseInput) => DatabaseDetail
  'databases:update': (databaseId: string, patch: UpdateDatabaseInput) => DatabaseDetail
  'databases:delete': (databaseId: string) => { ok: true }
  'databases:addProperty': (databaseId: string, input: CreatePropertyInput) => DatabaseProperty
  'databases:updateProperty': (propertyId: string, patch: UpdatePropertyInput) => DatabaseProperty
  'databases:deleteProperty': (propertyId: string) => { ok: true }
  'databases:addView': (databaseId: string, input: CreateViewInput) => DatabaseView
  'databases:updateView': (viewId: string, patch: UpdateViewInput) => DatabaseView
  'databases:deleteView': (viewId: string) => { ok: true }
  'databases:createRow': (databaseId: string, input?: CreateRowInput) => DatabaseRowRecord
  'databases:updateRow': (rowId: string, patch: UpdateRowInput) => DatabaseRowRecord
  'databases:moveRow': (rowId: string, input: MoveRowInput) => DatabaseRowRecord
  'databases:deleteRow': (rowId: string) => { ok: true }
}

export type DatabaseApi = {
  [C in keyof DatabaseIpcContract as C extends `databases:${infer Method}` ? Method : never]:
    (...args: Parameters<DatabaseIpcContract[C]>) => Promise<ReturnType<DatabaseIpcContract[C]>>
}

const byId = z.tuple([id])
export const databaseArgValidators: {
  [C in keyof DatabaseIpcContract]: z.ZodType<Parameters<DatabaseIpcContract[C]>>
} = {
  'databases:list': z.tuple([]),
  'databases:get': byId,
  'databases:create': z.tuple([createDatabaseSchema]),
  'databases:update': z.tuple([id, updateDatabaseSchema]),
  'databases:delete': byId,
  'databases:addProperty': z.tuple([id, createPropertySchema]),
  'databases:updateProperty': z.tuple([id, updatePropertySchema]),
  'databases:deleteProperty': byId,
  'databases:addView': z.tuple([id, createViewSchema]),
  'databases:updateView': z.tuple([id, updateViewSchema]),
  'databases:deleteView': byId,
  'databases:createRow': z.tuple([id, createRowSchema.optional()]),
  'databases:updateRow': z.tuple([id, updateRowSchema]),
  'databases:moveRow': z.tuple([id, moveRowSchema]),
  'databases:deleteRow': byId
}
