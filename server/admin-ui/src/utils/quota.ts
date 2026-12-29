import { adminUpdateUserSchema, type AdminUpdateUserInput, type AdminUserRow } from '../../../../src/shared/contracts/sync'
import { MB } from './format'

export function quotaFields(row: AdminUserRow) {
  return {
    storage: String(row.storageQuotaBytes / MB),
    creditBalance: String(row.aiCreditBalance ?? 0),
    creditDelta: '',
    unlimited: row.aiUnlimited ?? false
  }
}

export function quotaChanges(row: AdminUserRow, draft: ReturnType<typeof quotaFields>) {
  const storage = Math.round(Number(draft.storage) * MB)
  const deltaText = draft.creditDelta.trim()
  const delta = deltaText ? Number(deltaText) : 0
  const schema = adminUpdateUserSchema.shape
  const validDelta = (!deltaText || /^[+-]?\d+(?:\.\d{1,4})?$/.test(deltaText)) &&
    schema.aiCreditBalanceDelta.safeParse(delta).success
  const rawAfter = Number(((row.aiCreditBalance ?? 0) + delta).toFixed(6))
  const balanceAfter = validDelta ? Math.max(0, rawAfter) : null
  let error = ''
  if (!validDelta) {
    error = '余额调整量应为 -1,000,000 至 1,000,000 之间的数字（最多 4 位小数）'
  } else if (!draft.storage.trim() || Number(draft.storage) < 0 || !schema.storageQuotaBytes.safeParse(storage).success) {
    error = '存储配额应在 0 MB 至 500 GB 之间'
  }

  const patch: AdminUpdateUserInput = {}
  if (!error) {
    if (storage !== row.storageQuotaBytes) patch.storageQuotaBytes = storage
    if (draft.unlimited !== (row.aiUnlimited ?? false)) patch.aiUnlimited = draft.unlimited
    if (delta !== 0) patch.aiCreditBalanceDelta = delta
  }
  return { patch, error, balanceAfter, clamped: validDelta && rawAfter < 0 }
}
