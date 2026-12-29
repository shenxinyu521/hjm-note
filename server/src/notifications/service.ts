import type { DatabaseSync } from 'node:sqlite'
import {
  adminCreateNotificationInputSchema, adminNotificationRowSchema, notificationItemSchema,
  type AdminCreateNotificationInput, type AdminNotificationListResponse, type AdminNotificationRow,
  type NotificationActionType, type NotificationInboxResponse, type NotificationKind,
  type NotificationScope, type NotificationStatus
} from '../../../src/shared/contracts/community.js'
import { dayMs } from '../db/runtime.js'
import { enableCommunity, transaction } from '../db/schema.js'
import { ApiError, parse } from '../middleware/http.js'
import { audit } from './admin.js'

interface SystemEvent {
  userId: string
  kind: NotificationKind
  title: string
  body: string
  actionType?: NotificationActionType
  actionPayload?: string | null
  actorUserId?: string | null
}

interface AdminFilter {
  scope?: NotificationScope
  status?: NotificationStatus
  page?: number
  pageSize?: number
}

const fields = `n.id, n.scope, n.kind, n.title, n.body, n.action_type AS actionType,
  n.action_payload AS actionPayload, n.created_at AS createdAt, n.expires_at AS expiresAt`
const adminSelect = `SELECT ${fields}, n.status, n.target_user_id AS targetUserId, u.email AS targetUserEmail,
  (SELECT count(*) FROM notification_reads r WHERE r.notification_id = n.id AND r.deleted_at IS NULL) AS readCount
  FROM notifications n LEFT JOIN users u ON n.target_user_id = u.id`

// Use exactly the same audience and expiry boundary for listing and both read operations.
const visible = `n.status = 'active' AND n.deleted_at IS NULL
  AND (n.scope = 'broadcast' OR n.target_user_id = $userId)
  AND (n.expires_at IS NULL OR n.expires_at > $now)`
const userReads = `LEFT JOIN notification_reads r ON r.notification_id = n.id
  AND r.user_id = $userId AND r.deleted_at IS NULL`

export class NotificationService {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number) {
    enableCommunity(db)
  }

  private adminRow(id: string): AdminNotificationRow {
    const row = this.db.prepare(`${adminSelect} WHERE n.id = ? AND n.deleted_at IS NULL`).get(id)
    if (!row) throw new ApiError(404, '通知不存在')
    return adminNotificationRowSchema.parse(row)
  }

  create(input: AdminCreateNotificationInput, actorUserId: string | null): AdminNotificationRow {
    const value = parse(adminCreateNotificationInputSchema, input)
    if (value.actionType === 'open_url' && !URL.canParse(value.actionPayload!)) {
      throw new ApiError(400, '外部链接动作必须提供有效的 HTTP(S) 链接')
    }
    const insert = () => {
      const target = value.scope === 'user' ? value.targetUserId! : null
      if (target && !this.db.prepare('SELECT 1 FROM users WHERE id = ? AND deleted_at IS NULL').get(target)) {
        throw new ApiError(404, '目标用户不存在')
      }
      const time = this.now()
      const expiresAt = value.expiresInDays ? time + value.expiresInDays * dayMs : null
      const row = this.db.prepare(`INSERT INTO notifications
        (scope, target_user_id, kind, title, body, action_type, action_payload, expires_at, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
        .get(value.scope, target, value.kind, value.title, value.body, value.actionType,
          value.actionPayload ?? null, expiresAt, actorUserId, time, time)!
      const id = String(row.id)
      if (actorUserId !== null) {
        audit(this.db, actorUserId, 'notification.create', id, `${value.scope} / ${value.kind}`, time)
      }
      return this.adminRow(id)
    }
    // Feedback replies and billing events share their caller's transaction.
    return this.db.isTransaction ? insert() : transaction(this.db, insert)
  }

  notifySystemEvent(event: SystemEvent): AdminNotificationRow {
    return this.create({
      scope: 'user', targetUserId: event.userId, kind: event.kind, title: event.title, body: event.body,
      actionType: event.actionType ?? 'none', actionPayload: event.actionPayload ?? null
    }, event.actorUserId ?? null)
  }

  listInbox(userId: string): NotificationInboxResponse {
    // Count before limiting, but keep large message bodies out of the window and sort.
    const rows = this.db.prepare(`WITH page AS (
        SELECT n.rowid AS rid, n.created_at, r.read_at AS readAt,
          count(*) FILTER (WHERE r.read_at IS NULL) OVER () AS unreadCount
        FROM notifications n ${userReads} WHERE ${visible}
        ORDER BY n.created_at DESC, n.rowid DESC LIMIT 50
      )
      SELECT ${fields}, page.readAt, page.unreadCount
      FROM page JOIN notifications n ON n.rowid = page.rid
      ORDER BY page.created_at DESC, page.rid DESC`).all({ userId, now: this.now() })
    return {
      items: rows.map(row => notificationItemSchema.parse({ ...row, read: row.readAt !== null })),
      unreadCount: Number(rows[0]?.unreadCount ?? 0)
    }
  }

  private recordReads(userId: string, now: number, id?: string): number {
    const { changes } = this.db.prepare(`INSERT OR IGNORE INTO notification_reads
      (user_id, notification_id, read_at, created_at, updated_at)
      SELECT $userId, n.id, $now, $now, $now FROM notifications n ${userReads}
      WHERE ${visible} AND r.read_at IS NULL ${id === undefined ? '' : 'AND n.id = $id'}
      ON CONFLICT(user_id, notification_id) DO UPDATE SET deleted_at = NULL,
        read_at = excluded.read_at, updated_at = excluded.updated_at, revision = revision + 1
      WHERE notification_reads.deleted_at IS NOT NULL`)
      .run(id === undefined ? { userId, now } : { userId, now, id })
    return Number(changes)
  }

  markRead(userId: string, notificationId: string): { ok: true } {
    return transaction(this.db, () => {
      const now = this.now()
      const found = this.db.prepare(`SELECT 1 FROM notifications n WHERE n.id = $id AND ${visible}`)
        .get({ id: notificationId, userId, now })
      if (!found) throw new ApiError(404, '通知不存在或已失效')
      this.recordReads(userId, now, notificationId)
      return { ok: true }
    })
  }

  markAllRead(userId: string): { ok: true; markedCount: number } {
    return { ok: true, markedCount: this.recordReads(userId, this.now()) }
  }

  adminList({ scope, status, page = 1, pageSize = 20 }: AdminFilter = {}): AdminNotificationListResponse {
    let where = ' WHERE n.deleted_at IS NULL'
    const params: string[] = []
    if (scope) {
      where += ' AND n.scope = ?'
      params.push(scope)
    }
    if (status) {
      where += ' AND n.status = ?'
      params.push(status)
    }
    const total = this.db.prepare('SELECT count(*) AS n FROM notifications n' + where).get(...params)!
    const rows = this.db.prepare(adminSelect + where + ' ORDER BY n.created_at DESC, n.rowid DESC LIMIT ? OFFSET ?')
      .all(...params, pageSize, (page - 1) * pageSize)
    return { items: rows.map(row => adminNotificationRowSchema.parse(row)), total: Number(total.n) }
  }

  adminRecall(id: string, actorUserId: string): AdminNotificationRow {
    return transaction(this.db, () => {
      const time = this.now()
      const result = this.db.prepare(`UPDATE notifications SET status = 'recalled', updated_at = ?, revision = revision + 1
        WHERE id = ? AND status = 'active' AND deleted_at IS NULL`).run(time, id)
      if (result.changes) audit(this.db, actorUserId, 'notification.recall', id, '撤回站内通知', time)
      return this.adminRow(id)
    })
  }
}
