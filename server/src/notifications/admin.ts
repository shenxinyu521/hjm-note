import type { DatabaseSync } from 'node:sqlite'
import type { Context } from 'hono'
import { z } from 'zod'
import { authenticate } from '../auth/accounts.js'
import { ApiError } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'

export const pagination = {
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20)
}

export function adminId(c: Context<CloudEnv>, services: Services): string {
  const actor = authenticate(c, services)
  if (actor.role !== 'admin') throw new ApiError(403, '该账号没有管理员权限')
  return actor.userId
}

// Called inside the mutation transaction. Don't copy ticket text or private messages into the audit log.
export function audit(db: DatabaseSync, actorId: string,
  action: 'notification.create' | 'notification.recall' | 'feedback.update',
  id: string, detail: string, time: number): void {
  const { changes } = db.prepare(`INSERT INTO audit_logs
    (actor_email, action, target_type, target_id, detail, created_at, updated_at)
    SELECT email, ?, ?, ?, ?, ?, ? FROM users
    WHERE id = ? AND role = 'admin' AND status = 'active' AND deleted_at IS NULL`)
    .run(action, action.split('.')[0]!, id, detail, time, time, actorId)
  if (!changes) throw new ApiError(403, '该账号没有管理员权限')
}
