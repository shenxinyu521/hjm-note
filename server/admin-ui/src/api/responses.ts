import { z } from 'zod'
import { formatAuditEntry } from '../utils/audit'
import {
  adminAiProviderConfigSchema, adminUpdateRuntimeConfigSchema, aiBillingCurrencies, aiCloudModelOptionSchema,
  devicePlatforms, registrationModes, userRoles, userStatuses,
  type AdminAuditEntry, type AdminBackupResult, type AdminGcResult,
  type AdminInviteCode, type AdminOverviewStats, type AdminRuntimeConfig, type AdminTopAiConsumer,
  type AdminUserRow, type AuthSessionResponse, type CloudDevice, type CloudUserProfile
} from '../../../../src/shared/contracts/sync'
export {
  adminClearUpdateCacheResultSchema as clearedUpdateCache,
  adminFeedbackListResponseSchema as feedbackList,
  adminNotificationListResponseSchema as notificationList,
  adminNotificationRowSchema as notification,
  adminUpdatesStatusSchema as updatesStatus,
  feedbackTicketSchema as feedbackTicket
} from '../../../../src/shared/contracts/community'

// Validate the JSON boundary and strip fields that the console must never display or retain.
const count = z.number().nonnegative()
const tokens = z.int().nonnegative()
// Unavailable readings can be absent or JSON null. Keep all other values validated.
const reading = <T extends z.ZodType>(schema: T) => schema.nullable().transform(value => value ?? undefined).optional()
const tokenReading = reading(tokens)
const costReading = reading(count)
const currencyReading = reading(z.enum(aiBillingCurrencies))
const text = z.string()
const id = text.min(1)
const user = z.object({
  id, email: id, displayName: text, role: z.enum(userRoles), status: z.enum(userStatuses),
  storageUsedBytes: count, storageQuotaBytes: count, aiDailyUsed: count, aiDailyQuota: count, createdAt: count,
  aiBillingCurrency: currencyReading, aiCreditBalance: costReading, aiCreditSpentTotal: costReading,
  aiDailyTokenQuota: tokenReading, aiDailyTokensUsed: tokenReading,
  aiBonusTokens: tokenReading, aiUnlimited: reading(z.boolean())
}) satisfies z.ZodType<CloudUserProfile>

const device = z.object({
  id, name: text, platform: z.enum(devicePlatforms), lastSeenAt: count, createdAt: count, isCurrent: z.boolean().optional()
}) satisfies z.ZodType<CloudDevice>

export const identity = z.object({ user, device })
export const session = identity.extend({
  accessToken: id, refreshToken: id, expiresAt: count
}) satisfies z.ZodType<AuthSessionResponse>

const consumer = z.object({
  userId: id, email: id, displayName: text, inputTokens: tokens, cachedInputTokens: tokenReading,
  outputTokens: tokens, billedTokens: tokens, estimatedCostCny: count, requestCount: count
}) satisfies z.ZodType<AdminTopAiConsumer>

export const overview = z.object({
  totalUsers: count, activeUsers7d: count, bannedUsers: count, totalDevices: count, totalSyncedEntities: count,
  totalAssetsCount: count, totalStorageUsedBytes: count, deduplicatedBlobBytes: count,
  diskFreeBytes: count.nullable(), diskTotalBytes: count.nullable(), aiRequestsToday: count, aiRequests7d: count,
  aiBillingCurrency: currencyReading,
  aiInputTokensToday: tokenReading, aiCachedInputTokensToday: tokenReading, aiOutputTokensToday: tokenReading,
  aiBilledTokensToday: tokenReading, aiEstimatedCostCnyToday: costReading,
  aiInputTokens7d: tokenReading, aiCachedInputTokens7d: tokenReading, aiOutputTokens7d: tokenReading,
  aiBilledTokens7d: tokenReading, aiEstimatedCostCny7d: costReading,
  aiTopConsumers7d: reading(z.array(consumer)),
  uptimeSeconds: count, dbSizeBytes: count
}) satisfies z.ZodType<AdminOverviewStats>

export const row = user.extend({
  deviceCount: count, entityCount: count, lastActiveAt: count.nullable(),
  aiInputTokensToday: tokenReading, aiCachedInputTokensToday: tokenReading,
  aiOutputTokensToday: tokenReading, aiEstimatedCostCny7d: costReading
}) satisfies z.ZodType<AdminUserRow>
export const users = z.object({ items: z.array(row), total: count })

const runtime = adminUpdateRuntimeConfigSchema.shape
export const config = z.object({
  aiBillingCurrency: reading(runtime.aiBillingCurrency),
  aiDefaultCreditBalance: reading(runtime.aiDefaultCreditBalance),
  aiDefaultDailyTokenQuota: reading(runtime.aiDefaultDailyTokenQuota),
  aiOutputTokenWeight: reading(runtime.aiOutputTokenWeight),
  aiInputPricePerMillionCny: reading(runtime.aiInputPricePerMillionCny),
  aiCacheHitPricePerMillion: reading(runtime.aiCacheHitPricePerMillion),
  aiOutputPricePerMillionCny: reading(runtime.aiOutputPricePerMillionCny),
  aiMaxStepsPerRun: reading(runtime.aiMaxStepsPerRun),
  aiProviders: reading(z.array(adminAiProviderConfigSchema)),
  aiModels: reading(z.array(aiCloudModelOptionSchema)),
  registrationMode: z.enum(registrationModes), defaultStorageQuotaBytes: count, maxAssetSizeBytes: count,
  aiProxyEnabled: z.boolean(), aiUpstreamBaseUrl: text, aiUpstreamModel: text,
  aiUpstreamApiKeyConfigured: z.boolean(), aiDefaultDailyQuota: count
}) satisfies z.ZodType<AdminRuntimeConfig>

const invite = z.object({
  code: id, createdBy: text, maxUses: count, usedCount: count, expiresAt: count.nullable(),
  revokedAt: count.nullable(), createdAt: count
}) satisfies z.ZodType<AdminInviteCode>

const entry = z.object({
  id, actorEmail: text, action: text, targetType: text, targetId: text.nullable(), detail: text, createdAt: count
}).transform(formatAuditEntry) satisfies z.ZodType<AdminAuditEntry>

export const devices = z.array(device)
export const invites = z.array(invite)
export const audit = z.array(entry)
export const backup = z.object({ filename: id, sizeBytes: count, createdAt: count }) satisfies z.ZodType<AdminBackupResult>
export const gc = z.object({ removedBlobs: count, reclaimedBytes: count }) satisfies z.ZodType<AdminGcResult>
