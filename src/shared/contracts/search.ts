import { z } from 'zod'
import type { SearchHit } from '../types'

export const searchEntityTypes = ['all', 'page', 'daily', 'folder', 'database', 'canvas'] as const
export type SearchEntityType = typeof searchEntityTypes[number]

export const unifiedSearchOptionsSchema = z.strictObject({
  entityType: z.enum(searchEntityTypes).default('all'),
  tagId: z.uuidv7().optional(),
  folderId: z.uuidv7().optional(),
  titleOnly: z.boolean().default(false),
  limit: z.int().min(1).max(100).default(40)
})

// Callers may omit fields with defaults. The repository consumes the parsed output.
export type UnifiedSearchOptions = z.input<typeof unifiedSearchOptionsSchema>

export interface UnifiedSearchHit extends SearchHit {
  entityType: Exclude<SearchEntityType, 'all'>
  /** Up to three nearest parents, outermost first. */
  breadcrumb: string[]
  matchedBlockId: string | null
}

export interface UnifiedSearchIpcContract {
  'search:queryUnified': (query: string, options?: UnifiedSearchOptions) => UnifiedSearchHit[]
}

const query = z.string().max(512).refine(value => !value.includes('\0'), '文本不能包含空字符')
export const unifiedSearchArgValidators = {
  'search:queryUnified': z.tuple([query, unifiedSearchOptionsSchema.optional()])
} satisfies { [C in keyof UnifiedSearchIpcContract]: z.ZodType<Parameters<UnifiedSearchIpcContract[C]>> }
