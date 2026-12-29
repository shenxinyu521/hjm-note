import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import {
  adminUpdateFeedbackInputSchema, feedbackTicketSchema,
  type AdminFeedbackListResponse, type AdminUpdateFeedbackInput, type CreateFeedbackInput,
  type FeedbackCategory, type FeedbackDiagnostics, type FeedbackListResponse, type FeedbackStatus, type FeedbackTicket
} from '../../../src/shared/contracts/community.js'
import { transaction } from '../db/schema.js'
import { ApiError, parse } from '../middleware/http.js'
import { audit } from '../notifications/admin.js'
import type { NotificationService } from '../notifications/service.js'
import type { Principal } from '../types.js'
import { decodeImage, readImage, validateSubmission, writeImage } from './media.js'

interface AdminFilter {
  status?: FeedbackStatus
  category?: FeedbackCategory
  q?: string
  page?: number
  pageSize?: number
}

const fields = `t.id, t.user_id AS userId, t.category, t.title, t.description, t.status,
  t.client_version AS clientVersion, t.os_info AS osInfo, t.admin_reply AS adminReply,
  t.replied_at AS repliedAt, t.created_at AS createdAt, t.updated_at AS updatedAt`
const adminFields = `${fields}, u.email AS userEmail, u.display_name AS userDisplayName`
const adminFrom = ' FROM feedback_tickets t JOIN users u ON u.id = t.user_id WHERE t.deleted_at IS NULL'

function osInfo(diagnostics?: FeedbackDiagnostics): string | null {
  if (!diagnostics) return null
  // Keep only OS identifiers. Reject accidental paths, email addresses and free-form environment dumps.
  const identifier = (value?: string) => value && /^[\w.+-]+$/.test(value) ? value : ''
  const platform = identifier(diagnostics.platform)
  const release = identifier(diagnostics.osRelease)
  const arch = identifier(diagnostics.arch)
  return [platform, release, arch && `(${arch})`].filter(Boolean).join(' ').slice(0, 200) || null
}

type Row = Record<string, SQLOutputValue>

export class FeedbackService {
  private readonly mediaDir: string

  constructor(private readonly db: DatabaseSync, dataDir: string, private readonly now: () => number,
    private readonly notifications: NotificationService) {
    this.mediaDir = join(dataDir, 'feedback-media')
  }

  // Fetch all screenshots for the page in one query, preserving submission order.
  private tickets(rows: Row[]): FeedbackTicket[] {
    if (!rows.length) return []
    const ids = rows.map(row => String(row.id))
    const attachments = this.db.prepare(`SELECT ticket_id, id, filename, mime_type AS mimeType, size_bytes AS sizeBytes
      FROM feedback_attachments WHERE deleted_at IS NULL AND ticket_id IN (${ids.map(() => '?').join(',')})
      ORDER BY rowid`).all(...ids)
    const byTicket = new Map<string, Row[]>()
    for (const attachment of attachments) {
      const id = String(attachment.ticket_id)
      const list = byTicket.get(id) ?? []
      list.push({ ...attachment, url: '/api/v1/feedback/attachments/' + attachment.id })
      byTicket.set(id, list)
    }
    return rows.map(row => {
      // Older profiles may contain line breaks, whereas the community contract requires a single line.
      if (typeof row.userDisplayName === 'string') row.userDisplayName = row.userDisplayName.replace(/\p{Cc}/gu, ' ')
      return feedbackTicketSchema.parse({ ...row, attachments: byTicket.get(String(row.id)) ?? [] })
    })
  }

  checkRateLimit(userId: string, time = this.now()): void {
    const fifth = this.db.prepare(`SELECT 1 FROM feedback_tickets WHERE user_id = ? AND created_at > ?
      ORDER BY created_at DESC LIMIT 1 OFFSET 4`).get(userId, time - 3_600_000)
    if (fifth) throw new ApiError(429, '每小时最多提交 5 条反馈，请稍后再试')
  }

  submit(userId: string, request: CreateFeedbackInput): FeedbackTicket {
    const input = validateSubmission(request)
    const images = input.attachments?.map(decodeImage) ?? []
    const diagnostics = input.includeDiagnostics === false ? undefined : input.diagnostics
    const created: string[] = []
    try {
      // Finish file I/O before taking SQLite's writer lock. The UUID paths are private
      // and are only reachable via an attachment row after commit.
      for (const image of images) writeImage(this.mediaDir, image, created)
      return transaction(this.db, () => {
        const time = this.now()
        // Recheck under the writer lock in case concurrent uploads passed the early HTTP check.
        this.checkRateLimit(userId, time)
        const row = this.db.prepare(`INSERT INTO feedback_tickets
          (user_id, category, title, description, client_version, os_info, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`)
          .get(userId, input.category, input.title, input.description, diagnostics?.appVersion ?? null,
            osInfo(diagnostics), time, time)!
        const id = String(row.id)
        if (images.length) {
          const attach = this.db.prepare(`INSERT INTO feedback_attachments
            (id, ticket_id, user_id, filename, mime_type, size_bytes, storage_name, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          for (const image of images) {
            attach.run(image.id, id, userId, image.filename, image.mimeType, image.bytes.length, image.storageName, time, time)
          }
        }
        return this.tickets(this.db.prepare(`SELECT ${fields} FROM feedback_tickets t WHERE t.id = ?`).all(id))[0]!
      })
    } catch (error) {
      for (const file of created) rmSync(file, { force: true })
      throw error
    }
  }

  listMine(userId: string): FeedbackListResponse {
    const rows = this.db.prepare(`SELECT ${fields} FROM feedback_tickets t
      WHERE t.user_id = ? AND t.deleted_at IS NULL ORDER BY t.created_at DESC, t.rowid DESC LIMIT 100`).all(userId)
    return { items: this.tickets(rows) }
  }

  getAttachment(attachmentId: string, principal: Pick<Principal, 'userId' | 'role'>) {
    const row = this.db.prepare(`SELECT a.storage_name, a.mime_type, a.filename, a.size_bytes, t.user_id
      FROM feedback_attachments a JOIN feedback_tickets t ON t.id = a.ticket_id AND t.user_id = a.user_id
      WHERE a.id = ? AND a.deleted_at IS NULL AND t.deleted_at IS NULL`).get(attachmentId)
    if (!row) throw new ApiError(404, '未找到该截图')
    if (row.user_id !== principal.userId && principal.role !== 'admin') throw new ApiError(403, '无权查看该截图')
    const image = readImage(this.mediaDir, attachmentId, String(row.storage_name), row.mime_type, Number(row.size_bytes))
    return { ...image, filename: String(row.filename) }
  }

  adminList({ status, category, q, page = 1, pageSize = 20 }: AdminFilter = {}): AdminFeedbackListResponse {
    let from = adminFrom
    const params: string[] = []
    if (status) {
      from += ' AND t.status = ?'
      params.push(status)
    }
    if (category) {
      from += ' AND t.category = ?'
      params.push(category)
    }
    if (q) {
      from += ` AND (instr(lower(t.title), lower(?)) OR instr(lower(t.description), lower(?))
        OR instr(lower(u.email), lower(?)) OR instr(lower(u.display_name), lower(?)))`
      params.push(q, q, q, q)
    }
    const total = this.db.prepare('SELECT count(*) AS n' + from).get(...params)!
    const open = this.db.prepare(`SELECT count(*) AS n FROM feedback_tickets
      WHERE deleted_at IS NULL AND status IN ('open', 'in_progress')`).get()!
    const rows = this.db.prepare(`SELECT ${adminFields}${from} ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ? OFFSET ?`)
      .all(...params, pageSize, (page - 1) * pageSize)
    return { items: this.tickets(rows), total: Number(total.n), openCount: Number(open.n) }
  }

  adminUpdate(ticketId: string, input: AdminUpdateFeedbackInput, adminUserId: string): FeedbackTicket {
    const patch = parse(adminUpdateFeedbackInputSchema, input)
    return transaction(this.db, () => {
      const before = this.db.prepare(`SELECT status, admin_reply FROM feedback_tickets
        WHERE id = ? AND deleted_at IS NULL`).get(ticketId)
      if (!before) throw new ApiError(404, '反馈工单不存在')
      const time = this.now()
      const reply = patch.adminReply || null
      const changed = patch.adminReply !== undefined && reply !== before.admin_reply
      const resolved = patch.status === 'resolved' && before.status !== 'resolved'
      const replyFields = changed ? ', admin_reply = ?, replied_by = ?, replied_at = ?' : ''
      const replyValues = changed ? [reply, reply ? adminUserId : null, reply ? time : null] : []
      this.db.prepare(`UPDATE feedback_tickets SET status = coalesce(?, status), updated_at = ?,
        revision = revision + 1 ${replyFields} WHERE id = ?`)
        .run(patch.status ?? null, time, ...replyValues, ticketId)
      audit(this.db, adminUserId, 'feedback.update', ticketId, Object.keys(patch).join(', '), time)
      const ticket = this.tickets(this.db.prepare(`SELECT ${adminFields}${adminFrom} AND t.id = ?`).all(ticketId))[0]!
      if ((changed && ticket.adminReply) || resolved) {
        const body = changed && ticket.adminReply
          ? `「${ticket.title}」\n${ticket.adminReply}`
          : `「${ticket.title}」已解决。`
        this.notifications.notifySystemEvent({
          userId: ticket.userId, kind: 'feedback_reply', title: resolved ? '你的反馈已解决' : '你的反馈有新回复',
          body: body.slice(0, 4_000).toWellFormed(), actionType: 'open_feedback',
          actionPayload: ticket.id, actorUserId: adminUserId
        })
      }
      return ticket
    })
  }
}
