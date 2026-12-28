import { adminUpdateUserSchema, type AdminUpdateUserInput, type AdminUserRow } from '../../../../src/shared/contracts/sync'
import { MB } from './format'

export function quotaFields(row: AdminUserRow) {
  return {
    storage: String(row.storageQuotaBytes / MB),
    dailyTokens: String(row.aiDailyTokenQuota ?? 0),
    unlimited: row.aiUnlimited ?? false,
    delta: ''
  }
}

export function quotaChanges(row: AdminUserRow, draft: ReturnType<typeof quotaFields>) {
  const storage = Math.round(Number(draft.storage) * MB)
  const daily = Number(draft.dailyTokens)
  const change = draft.delta.trim()
  const delta = Number(change)
  const schema = adminUpdateUserSchema.shape
  const validDelta = (!change || /^[+-]?\d+$/.test(change)) && schema.aiBonusTokensDelta.safeParse(delta).success
  const balance = (row.aiBonusTokens ?? 0) + delta
  const bonusAfter = validDelta ? Math.max(0, balance) : null
  let error = ''
  if (!draft.dailyTokens.trim() || !schema.aiDailyTokenQuota.safeParse(daily).success) {
    error = '每日 Token 额度应为 0 至 500,000,000 之间的整数'
  } else if (!validDelta) {
    error = '加油包调整量应为 -1,000,000,000 至 1,000,000,000 之间的整数'
  } else if (!draft.storage.trim() || Number(draft.storage) < 0 || !schema.storageQuotaBytes.safeParse(storage).success) {
    error = '存储配额应在 0 MB 至 500 GB 之间'
  }

  // Only send edits. In particular a preview is never an absolute balance write.
  const patch: AdminUpdateUserInput = {}
  if (!error) {
    if (storage !== row.storageQuotaBytes) patch.storageQuotaBytes = storage
    if (daily !== (row.aiDailyTokenQuota ?? 0)) patch.aiDailyTokenQuota = daily
    if (draft.unlimited !== (row.aiUnlimited ?? false)) patch.aiUnlimited = draft.unlimited
    if (delta !== 0) patch.aiBonusTokensDelta = delta
  }
  return { patch, error, bonusAfter, clamped: validDelta && balance < 0 }
}
