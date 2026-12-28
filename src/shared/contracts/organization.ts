import { z } from 'zod'
import type { DocumentDetail, TagWithCount } from '../types'

export const tagColorTokens = ['terracotta', 'amber', 'sage', 'sky', 'lavender', 'slate'] as const
export const tagColorSchema = z.enum(tagColorTokens)
export type TagColorToken = typeof tagColorTokens[number] | null
export const MAX_DUPLICATE_DOCUMENTS = 500

const id = z.uuidv7()
export const duplicateDocumentSchema = z.strictObject({ docId: id, recursive: z.boolean().optional() })
export const renameTagSchema = z.strictObject({
  tagId: id, name: z.string().trim().min(1, '标签名称不能为空').max(100, '标签名称不能超过 100 个字符')
    .refine(value => !value.includes('\0'), '标签名称不能包含空字符')
})
export const mergeTagsSchema = z.strictObject({ sourceTagId: id, targetTagId: id })
  .refine(input => input.sourceTagId !== input.targetTagId, '不能将标签合并到自身')
export const updateTagColorSchema = z.strictObject({ tagId: id, color: tagColorSchema.nullable() })
export const deleteTagSchema = z.strictObject({ tagId: id })
export const pinnedTagIdsSchema = z.array(id).refine(ids => new Set(ids).size === ids.length, '置顶标签不能重复')

export const autoBackupConfigSchema = z.strictObject({
  enabled: z.boolean(),
  intervalHours: z.int().min(1).max(168).default(24),
  keepCount: z.int().min(1).max(60).default(14)
})
export const defaultAutoBackupConfig = autoBackupConfigSchema.parse({ enabled: true })
// Only app-owned snapshots can be addressed. Neither a directory nor an arbitrary ZIP is a valid argument.
export const backupFilenameSchema = z.string().regex(/^hjmnote-(auto|manual)-\d{8}-\d{6}\.zip$/, '备份文件名无效')

export type DuplicateDocumentInput = z.infer<typeof duplicateDocumentSchema>
export type RenameTagInput = z.infer<typeof renameTagSchema>
export type MergeTagsInput = z.infer<typeof mergeTagsSchema>
export type UpdateTagColorInput = z.infer<typeof updateTagColorSchema>
export type DeleteTagInput = z.infer<typeof deleteTagSchema>
export type AutoBackupConfig = z.infer<typeof autoBackupConfigSchema>

export interface BackupSnapshotEntry {
  filename: string
  path: string
  sizeBytes: number
  createdAt: number
  reason: 'auto' | 'manual'
}

export interface StorageBreakdown {
  dbBytes: number
  assetsBytes: number
  backupsBytes: number
  totalBytes: number
  orphanedFiles: string[]
  orphanedBytes: number
  danglingRecords: number
}

export interface OrphanCleanupResult {
  removedFiles: number
  removedRecords: number
  reclaimedBytes: number
}

/** Results are synchronous values here. The preload wraps them in promises. */
export interface OrganizationIpcContract {
  'organization:duplicateDocument': (input: DuplicateDocumentInput) => DocumentDetail
  'organization:listTags': () => TagWithCount[]
  'organization:renameTag': (input: RenameTagInput) => TagWithCount[]
  'organization:mergeTags': (input: MergeTagsInput) => TagWithCount[]
  'organization:setTagColor': (input: UpdateTagColorInput) => TagWithCount[]
  'organization:deleteTag': (input: DeleteTagInput) => { ok: true }
  'organization:getPinnedTagIds': () => string[]
  'organization:setPinnedTagIds': (ids: string[]) => string[]
  'organization:getAutoBackupConfig': () => AutoBackupConfig
  'organization:setAutoBackupConfig': (config: AutoBackupConfig) => AutoBackupConfig
  'organization:runBackupNow': () => BackupSnapshotEntry
  'organization:listBackups': () => BackupSnapshotEntry[]
  'organization:deleteBackup': (filename: string) => { ok: true }
  /** Restore into a separate vault, leaving the open vault and unsaved edits untouched. */
  'organization:restoreBackup': (filename: string) => { path: string }
  'organization:openBackupFolder': () => { ok: true }
  'organization:getStorageBreakdown': () => StorageBreakdown
  'organization:cleanOrphanedAssets': () => OrphanCleanupResult
}

export type OrganizationApi = {
  [K in keyof OrganizationIpcContract as K extends `organization:${infer Method}` ? Method : never]:
    (...args: Parameters<OrganizationIpcContract[K]>) => Promise<ReturnType<OrganizationIpcContract[K]>>
}

const empty = z.tuple([])
const filename = z.tuple([backupFilenameSchema])
export const organizationArgValidators = {
  'organization:duplicateDocument': z.tuple([duplicateDocumentSchema]),
  'organization:listTags': empty,
  'organization:renameTag': z.tuple([renameTagSchema]),
  'organization:mergeTags': z.tuple([mergeTagsSchema]),
  'organization:setTagColor': z.tuple([updateTagColorSchema]),
  'organization:deleteTag': z.tuple([deleteTagSchema]),
  'organization:getPinnedTagIds': empty,
  'organization:setPinnedTagIds': z.tuple([pinnedTagIdsSchema]),
  'organization:getAutoBackupConfig': empty,
  'organization:setAutoBackupConfig': z.tuple([autoBackupConfigSchema]),
  'organization:runBackupNow': empty,
  'organization:listBackups': empty,
  'organization:deleteBackup': filename,
  'organization:restoreBackup': filename,
  'organization:openBackupFolder': empty,
  'organization:getStorageBreakdown': empty,
  'organization:cleanOrphanedAssets': empty
} satisfies { [K in keyof OrganizationIpcContract]: z.ZodType<Parameters<OrganizationIpcContract[K]>> }
