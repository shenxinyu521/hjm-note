import { z } from 'zod'
import { taskArgValidators } from './contracts/tasks'
import { canvasArgValidators } from './contracts/canvas'
import { desktopArgValidators } from './contracts/desktop'
import { exportDocumentSchema, portabilityArgValidators } from './contracts/portability'
import { editorArgValidators } from './contracts/editor'
import { workbenchArgValidators } from './contracts/workbench'
import { knowledgeArgValidators } from './contracts/knowledge'
import { databaseArgValidators } from './contracts/database'
import { unifiedSearchArgValidators } from './contracts/search'
import { organizationArgValidators } from './contracts/organization'
import { syncArgValidators } from './contracts/sync'
import { aiArgValidators } from './contracts/ai'
import { agentArgValidators } from './contracts/agent'
import { communityArgValidators } from './contracts/community'
import type { Args, Channel } from './ipc'
import { documentKinds, fontFamilies, fontSizes, lineHeights, themes } from './types'

const id = z.uuidv7()
const text = z.string().refine(value => !value.includes('\0'), '文本不能包含空字符')
const path = text.min(1).max(4096)
const name = text.trim().min(1).max(100)
const update = z.strictObject({
  title: text.max(1024).optional(),
  plainText: text.max(10_000_000).optional(),
  parentId: id.nullable().optional(),
  icon: text.max(64).nullable().optional(),
  cover: text.max(4096).nullable().optional(),
  fontFamily: z.enum(fontFamilies).nullable().optional(),
  fullWidth: z.boolean().nullable().optional(),
  isFavorite: z.boolean().optional(),
  isPinned: z.boolean().optional(),
  tagNames: z.array(name).max(100).optional()
})
const create = update.extend({
  id: id.optional(),
  kind: z.enum(documentKinds).optional(),
  dailyKey: z.iso.date().optional()
})
export const settingsSchema = z.strictObject({
  theme: z.enum(themes),
  fontFamily: z.enum(fontFamilies),
  fontSize: z.enum(fontSizes),
  lineHeight: z.enum(lineHeights),
  fullWidth: z.boolean(),
  sidebarWidth: z.int().min(212).max(400),
  inspectorOpen: z.boolean(),
  sidebarOpen: z.boolean()
})
export const vaultSchema = z.object({
  id, name, path,
  createdAt: z.int(), updatedAt: z.int(), deletedAt: z.int().nullable(), revision: z.int().positive()
})

const noArgs = z.tuple([])
const byId = z.tuple([id])
const externalUrl = text.max(4096).refine(value => /^(?:https?:\/\/[^\s<>]+|mailto:[^\s<>]+)$/i.test(value), '仅支持打开网页或邮件链接')
const validators: { [C in Channel]: z.ZodType<Args<C>> } = {
  ...taskArgValidators,
  ...editorArgValidators,
  ...workbenchArgValidators,
  ...knowledgeArgValidators,
  ...databaseArgValidators,
  ...canvasArgValidators,
  ...desktopArgValidators,
  ...portabilityArgValidators,
  ...unifiedSearchArgValidators,
  ...organizationArgValidators,
  ...syncArgValidators,
  ...aiArgValidators,
  ...agentArgValidators,
  ...communityArgValidators,
  'portability:openSaveDialog': z.tuple([
    text.trim().min(1).max(255).regex(/^[^\\/:*?"<>|\u0000-\u001f\u007f]+$/)
      .refine(value => value !== '.' && value !== '..'),
    exportDocumentSchema.shape.format
  ]),
  'window:openQuickCapture': noArgs,
  'window:hideQuickCapture': noArgs,
  'window:openExternal': z.tuple([externalUrl]),
  'vault:getStatus': noArgs,
  'vault:openDirectoryDialog': noArgs,
  'vault:switchVault': z.tuple([path]),
  'vault:createVault': z.tuple([path, name.optional()]),
  'documents:listTree': z.tuple([z.boolean().optional()]),
  'documents:get': byId,
  'documents:create': z.tuple([create]),
  'documents:update': z.tuple([id, update]),
  'documents:softDelete': byId,
  'documents:restore': byId,
  'documents:permanentDelete': byId,
  'tags:list': noArgs,
  'search:query': z.tuple([text.max(512), z.strictObject({
    limit: z.int().min(1).max(100).optional(), tagId: id.optional()
  }).optional()]),
  'settings:get': noArgs,
  'settings:update': z.tuple([settingsSchema.partial()]),
  'window:getPlatform': noArgs
}

export function parseArgs<C extends Channel>(channel: C, args: unknown[]): Args<C> {
  const schema: z.ZodType<Args<C>> = validators[channel]
  const parsed = schema.safeParse(args)
  if (!parsed.success) throw new Error('请求参数无效')
  return parsed.data
}
