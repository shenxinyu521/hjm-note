import { z } from 'zod'

const safeText = z.string().refine(value => !value.includes('\0'), '文本不能包含空字符')
const safeLine = safeText.trim().regex(/^[^\p{Cc}]*$/u, '请使用单行文本')
const timestamp = z.int().nonnegative()
const count = z.int().nonnegative()

// ---------------------------------------------------------------------------
// 1. Self-Hosted Accelerated Updates & Release Governance
// ---------------------------------------------------------------------------

export const DEFAULT_CLOUD_UPDATE_FEED_URL = 'https://note.sunwell.best/api/v1/updates'
export const DEFAULT_GITHUB_RELEASE_REPO = 'shenxinyu521/hjm-note'

export const updateSourceModes = ['cloud', 'github'] as const
export type UpdateSourceMode = typeof updateSourceModes[number]
export const updateSourceModeSchema = z.enum(updateSourceModes)

export const semverTagSchema = safeLine
  .regex(/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, '版本号格式无效（示例：1.5.0 或 v1.5.0）')
  .max(64)

export const updatePolicySchema = z.object({
  paused: z.boolean(),
  latestVersion: safeLine.max(64).nullable(),
  pinnedTag: semverTagSchema.nullable(),
  minRequiredVersion: semverTagSchema.nullable(),
  customNotes: safeText.max(16_000).nullable(),
  releaseUrl: safeLine.max(500).nullable(),
  publishedAt: safeLine.max(64).nullable(),
  syncedAt: timestamp.nullable()
})
export type UpdatePolicy = z.infer<typeof updatePolicySchema>

export const updateReleaseAssetSchema = z.object({
  name: safeLine.min(1).max(200),
  size: count,
  cached: z.boolean()
})
export type UpdateReleaseAsset = z.infer<typeof updateReleaseAssetSchema>

export const updateReleaseSummarySchema = z.object({
  tag: safeLine.min(1).max(64),
  version: safeLine.min(1).max(64),
  name: safeLine.max(200),
  notes: safeText.max(32_000),
  publishedAt: safeLine.max(64).nullable(),
  htmlUrl: safeLine.max(500),
  assets: z.array(updateReleaseAssetSchema)
})
export type UpdateReleaseSummary = z.infer<typeof updateReleaseSummarySchema>

export const clientVersionDistributionSchema = z.object({
  version: safeLine.min(1).max(64),
  devices: count,
  active7d: count
})
export type ClientVersionDistribution = z.infer<typeof clientVersionDistributionSchema>

export const adminUpdateGovernancePatchSchema = z.strictObject({
  paused: z.boolean().optional(),
  pinnedTag: semverTagSchema.nullable().optional(),
  minRequiredVersion: semverTagSchema.nullable().optional(),
  customNotes: safeText.max(16_000).nullable().optional()
})
export type AdminUpdateGovernancePatch = z.infer<typeof adminUpdateGovernancePatchSchema>

export const adminUpdatesStatusSchema = z.object({
  repo: safeLine.min(1).max(160),
  feedUrl: safeLine.min(1).max(500),
  policy: updatePolicySchema,
  activeRelease: updateReleaseSummarySchema.nullable(),
  availableReleases: z.array(updateReleaseSummarySchema),
  cacheFilesCount: count,
  cacheBytes: count,
  clientVersions: z.array(clientVersionDistributionSchema)
})
export type AdminUpdatesStatus = z.infer<typeof adminUpdatesStatusSchema>

export const adminClearUpdateCacheResultSchema = z.object({
  removedFiles: count,
  reclaimedBytes: count
})
export type AdminClearUpdateCacheResult = z.infer<typeof adminClearUpdateCacheResultSchema>

// ---------------------------------------------------------------------------
// 2. In-App Feedback Tickets & Admin Triage
// ---------------------------------------------------------------------------

export const feedbackCategories = ['bug', 'feature', 'ux', 'other'] as const
export type FeedbackCategory = typeof feedbackCategories[number]
export const feedbackCategorySchema = z.enum(feedbackCategories)

export const feedbackStatuses = ['open', 'in_progress', 'resolved', 'closed'] as const
export type FeedbackStatus = typeof feedbackStatuses[number]
export const feedbackStatusSchema = z.enum(feedbackStatuses)

export const MAX_FEEDBACK_ATTACHMENTS = 3
export const MAX_FEEDBACK_IMAGE_BYTES = 5 * 1024 * 1024
export const FEEDBACK_ALLOWED_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

export const feedbackAttachmentSchema = z.object({
  id: z.uuidv7(),
  filename: safeLine.min(1).max(200),
  mimeType: z.enum(FEEDBACK_ALLOWED_MIME_TYPES),
  sizeBytes: count,
  url: safeLine.min(1).max(500)
})
export type FeedbackAttachment = z.infer<typeof feedbackAttachmentSchema>

export const feedbackImageUploadSchema = z.strictObject({
  filename: safeLine.min(1).max(200),
  mimeType: z.enum(FEEDBACK_ALLOWED_MIME_TYPES),
  dataBase64: z.string().min(1).max(Math.ceil(MAX_FEEDBACK_IMAGE_BYTES * 1.4))
})
export type FeedbackImageUpload = z.infer<typeof feedbackImageUploadSchema>

export const feedbackDiagnosticsSchema = z.strictObject({
  appVersion: safeLine.min(1).max(64),
  platform: safeLine.min(1).max(64),
  osRelease: safeLine.max(128).optional(),
  arch: safeLine.max(32).optional()
})
export type FeedbackDiagnostics = z.infer<typeof feedbackDiagnosticsSchema>

export const createFeedbackInputSchema = z.strictObject({
  category: feedbackCategorySchema,
  title: safeLine.min(2, '请填写 2 至 120 字的反馈标题').max(120, '标题不能超过 120 字'),
  description: safeText.trim().min(5, '请详细描述遇到的问题或建议（至少 5 字）').max(10_000, '描述不能超过 10,000 字'),
  includeDiagnostics: z.boolean().optional(),
  diagnostics: feedbackDiagnosticsSchema.optional(),
  attachments: z.array(feedbackImageUploadSchema).max(MAX_FEEDBACK_ATTACHMENTS, '最多上传 3 张截图').optional()
})
export type CreateFeedbackInput = z.infer<typeof createFeedbackInputSchema>

export const feedbackTicketSchema = z.object({
  id: z.uuidv7(),
  userId: z.uuidv7(),
  userEmail: safeLine.max(320).optional(),
  userDisplayName: safeLine.max(120).optional(),
  category: feedbackCategorySchema,
  title: safeLine.min(1).max(120),
  description: safeText.max(10_000),
  status: feedbackStatusSchema,
  clientVersion: safeLine.max(64).nullable(),
  osInfo: safeLine.max(200).nullable(),
  attachments: z.array(feedbackAttachmentSchema),
  adminReply: safeText.max(5_000).nullable(),
  repliedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp
})
export type FeedbackTicket = z.infer<typeof feedbackTicketSchema>

export const feedbackListResponseSchema = z.object({
  items: z.array(feedbackTicketSchema)
})
export type FeedbackListResponse = z.infer<typeof feedbackListResponseSchema>

export const adminFeedbackListResponseSchema = z.object({
  items: z.array(feedbackTicketSchema),
  total: count,
  openCount: count
})
export type AdminFeedbackListResponse = z.infer<typeof adminFeedbackListResponseSchema>

export const adminUpdateFeedbackInputSchema = z.strictObject({
  status: feedbackStatusSchema.optional(),
  adminReply: safeText.trim().max(5_000).nullable().optional()
}).refine(v => v.status !== undefined || v.adminReply !== undefined, '请至少修改状态或填写回复内容')
export type AdminUpdateFeedbackInput = z.infer<typeof adminUpdateFeedbackInputSchema>

// ---------------------------------------------------------------------------
// 3. Notifications Center (Broadcast Announcements + Personal Inbox)
// ---------------------------------------------------------------------------

export const notificationScopes = ['broadcast', 'user'] as const
export type NotificationScope = typeof notificationScopes[number]
export const notificationScopeSchema = z.enum(notificationScopes)

export const notificationKinds = ['announcement', 'release', 'feedback_reply', 'billing', 'system'] as const
export type NotificationKind = typeof notificationKinds[number]
export const notificationKindSchema = z.enum(notificationKinds)

export const notificationActionTypes = ['none', 'open_update', 'open_feedback', 'open_ai_settings', 'open_url'] as const
export type NotificationActionType = typeof notificationActionTypes[number]
export const notificationActionTypeSchema = z.enum(notificationActionTypes)

export const notificationStatuses = ['active', 'recalled'] as const
export type NotificationStatus = typeof notificationStatuses[number]
export const notificationStatusSchema = z.enum(notificationStatuses)

export const notificationItemSchema = z.object({
  id: z.uuidv7(),
  scope: notificationScopeSchema,
  kind: notificationKindSchema,
  title: safeLine.min(1).max(120),
  body: safeText.max(4_000),
  actionType: notificationActionTypeSchema,
  actionPayload: safeLine.max(500).nullable(),
  read: z.boolean(),
  readAt: timestamp.nullable(),
  createdAt: timestamp,
  expiresAt: timestamp.nullable()
})
export type NotificationItem = z.infer<typeof notificationItemSchema>

export const notificationInboxResponseSchema = z.object({
  items: z.array(notificationItemSchema),
  unreadCount: count
})
export type NotificationInboxResponse = z.infer<typeof notificationInboxResponseSchema>

export const adminCreateNotificationInputSchema = z.strictObject({
  scope: notificationScopeSchema,
  targetUserId: z.uuidv7().optional(),
  kind: notificationKindSchema.default('announcement'),
  title: safeLine.min(2, '请填写 2 至 120 字的通知标题').max(120),
  body: safeText.trim().min(2, '请填写通知内容').max(4_000),
  actionType: notificationActionTypeSchema.default('none'),
  actionPayload: safeLine.max(500).nullable().optional(),
  expiresInDays: z.int().min(1).max(365).nullable().optional()
}).refine(
  input => input.scope !== 'user' || Boolean(input.targetUserId),
  '定向站内信必须指定目标用户'
).refine(
  input => input.actionType !== 'open_url' || Boolean(input.actionPayload && /^https?:\/\//i.test(input.actionPayload)),
  '外部链接动作必须提供有效的 HTTP(S) 链接'
)
export type AdminCreateNotificationInput = z.infer<typeof adminCreateNotificationInputSchema>

export const adminNotificationRowSchema = z.object({
  id: z.uuidv7(),
  scope: notificationScopeSchema,
  targetUserId: z.uuidv7().nullable(),
  targetUserEmail: safeLine.max(320).nullable(),
  kind: notificationKindSchema,
  title: safeLine.min(1).max(120),
  body: safeText.max(4_000),
  actionType: notificationActionTypeSchema,
  actionPayload: safeLine.max(500).nullable(),
  status: notificationStatusSchema,
  readCount: count,
  createdAt: timestamp,
  expiresAt: timestamp.nullable()
})
export type AdminNotificationRow = z.infer<typeof adminNotificationRowSchema>

export const adminNotificationListResponseSchema = z.object({
  items: z.array(adminNotificationRowSchema),
  total: count
})
export type AdminNotificationListResponse = z.infer<typeof adminNotificationListResponseSchema>

// ---------------------------------------------------------------------------
// 4. Desktop IPC Contract (`window.hjmnote.community`)
// ---------------------------------------------------------------------------

export const pickedFeedbackImageSchema = z.object({
  filename: safeLine.min(1).max(200),
  mimeType: z.enum(FEEDBACK_ALLOWED_MIME_TYPES),
  sizeBytes: count,
  dataBase64: z.string().min(1)
})
export type PickedFeedbackImage = z.infer<typeof pickedFeedbackImageSchema>

export interface CommunityIpcContract {
  'community:listNotifications': () => NotificationInboxResponse
  'community:markNotificationRead': (id: string) => { ok: true }
  'community:markAllNotificationsRead': () => { ok: true; markedCount: number }
  'community:listMyFeedback': () => FeedbackListResponse
  'community:submitFeedback': (input: CreateFeedbackInput) => FeedbackTicket
  'community:pickFeedbackImages': () => PickedFeedbackImage[]
  'community:getFeedbackAttachmentDataUrl': (attachmentId: string) => string | null
  'community:getDiagnostics': () => FeedbackDiagnostics
}

export type CommunityChannel = keyof CommunityIpcContract
export type CommunityApi = {
  [K in CommunityChannel as K extends `community:${infer Method}` ? Method : never]:
    (...args: Parameters<CommunityIpcContract[K]>) => Promise<ReturnType<CommunityIpcContract[K]>>
}

const emptyTuple = z.tuple([])
export const communityArgValidators = {
  'community:listNotifications': emptyTuple,
  'community:markNotificationRead': z.tuple([z.uuidv7()]),
  'community:markAllNotificationsRead': emptyTuple,
  'community:listMyFeedback': emptyTuple,
  'community:submitFeedback': z.tuple([createFeedbackInputSchema]),
  'community:pickFeedbackImages': emptyTuple,
  'community:getFeedbackAttachmentDataUrl': z.tuple([z.uuidv7()]),
  'community:getDiagnostics': emptyTuple
} satisfies { [K in CommunityChannel]: z.ZodType<Parameters<CommunityIpcContract[K]>> }
