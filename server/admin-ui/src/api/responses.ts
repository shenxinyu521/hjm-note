import { z } from 'zod'
import { formatAuditDetail } from '../utils/audit'
import {
  devicePlatforms, registrationModes, userRoles, userStatuses,
  type AdminAuditEntry, type AdminBackupResult, type AdminGcResult, type AdminInviteCode,
  type AdminOverviewStats, type AdminRuntimeConfig, type AdminUserRow, type AuthSessionResponse,
  type CloudDevice, type CloudUserProfile
} from '../../../../src/shared/contracts/sync'

// Validate the JSON boundary and strip fields that the console must never display or retain.
const count = z.number().nonnegative()
const text = z.string()
const id = text.min(1)
const user = z.object({
  id, email: id, displayName: text, role: z.enum(userRoles), status: z.enum(userStatuses),
  storageUsedBytes: count, storageQuotaBytes: count, aiDailyUsed: count, aiDailyQuota: count, createdAt: count
}) satisfies z.ZodType<CloudUserProfile>

const device = z.object({
  id, name: text, platform: z.enum(devicePlatforms), lastSeenAt: count, createdAt: count, isCurrent: z.boolean().optional()
}) satisfies z.ZodType<CloudDevice>

export const identity = z.object({ user, device })
export const session = identity.extend({
  accessToken: id, refreshToken: id, expiresAt: count
}) satisfies z.ZodType<AuthSessionResponse>

export const overview = z.object({
  totalUsers: count, activeUsers7d: count, bannedUsers: count, totalDevices: count, totalSyncedEntities: count,
  totalAssetsCount: count, totalStorageUsedBytes: count, deduplicatedBlobBytes: count,
  diskFreeBytes: count.nullable(), diskTotalBytes: count.nullable(), aiRequestsToday: count, aiRequests7d: count,
  uptimeSeconds: count, dbSizeBytes: count
}) satisfies z.ZodType<AdminOverviewStats>

const row = user.extend({
  deviceCount: count, entityCount: count, lastActiveAt: count.nullable()
}) satisfies z.ZodType<AdminUserRow>
export const users = z.object({ items: z.array(row), total: count })

export const config = z.object({
  registrationMode: z.enum(registrationModes), defaultStorageQuotaBytes: count, maxAssetSizeBytes: count,
  aiProxyEnabled: z.boolean(), aiUpstreamBaseUrl: text, aiUpstreamModel: text,
  aiUpstreamApiKeyConfigured: z.boolean(), aiDefaultDailyQuota: count
}) satisfies z.ZodType<AdminRuntimeConfig>

const invite = z.object({
  code: id, createdBy: text, maxUses: count, usedCount: count, expiresAt: count.nullable(),
  revokedAt: count.nullable(), createdAt: count
}) satisfies z.ZodType<AdminInviteCode>

const entry = z.object({
  id, actorEmail: text, action: text, targetType: text, targetId: text.nullable(), detail: text.transform(formatAuditDetail), createdAt: count
}) satisfies z.ZodType<AdminAuditEntry>

export const devices = z.array(device)
export const invites = z.array(invite)
export const audit = z.array(entry)
export const backup = z.object({ filename: id, sizeBytes: count, createdAt: count }) satisfies z.ZodType<AdminBackupResult>
export const gc = z.object({ removedBlobs: count, reclaimedBytes: count }) satisfies z.ZodType<AdminGcResult>
