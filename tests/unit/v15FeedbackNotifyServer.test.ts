import { randomUUIDv7 } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudEnv, CloudServer, CreateCloudServer } from '../../server/src/types.js'
import {
  adminFeedbackListResponseSchema, adminNotificationListResponseSchema, adminNotificationRowSchema,
  feedbackListResponseSchema, feedbackTicketSchema, MAX_FEEDBACK_IMAGE_BYTES, notificationInboxResponseSchema,
  type AdminCreateNotificationInput, type AdminNotificationRow, type AdminUpdateFeedbackInput,
  type CreateFeedbackInput, type FeedbackImageUpload,
  type FeedbackTicket, type NotificationKind
} from '../../src/shared/contracts/community.js'

// Load the separately compiled server exactly as the v1.3/v1.4 suites do.
type Services = { db: DatabaseSync; now: () => number; config: { jwtSecret: string } }
type Mount<T> = (api: Hono<CloudEnv>, services: Services, service: T) => void
interface Notifications {
  notifySystemEvent(input: { userId: string; kind: NotificationKind; title: string; body: string }): AdminNotificationRow
}
interface Feedback {
  submit(userId: string, input: CreateFeedbackInput): FeedbackTicket
  adminUpdate(id: string, input: AdminUpdateFeedbackInput, actorId: string): FeedbackTicket
}
const { createCloudServer } = await vi.importActual<{ createCloudServer: CreateCloudServer }>('../../server/src/app.js')
const { issueAccess } = await vi.importActual<{
  issueAccess(id: string, device: string, role: string, time: number, secret: string): { accessToken: string }
}>('../../server/src/auth/credentials.js')
const { NotificationService, notificationRoutes, adminNotificationRoutes } = await vi.importActual<{
  NotificationService: new (db: DatabaseSync, now: () => number) => Notifications
  notificationRoutes: Mount<Notifications>
  adminNotificationRoutes: Mount<Notifications>
}>('../../server/src/notifications/index.js')
const { FeedbackService, feedbackRoutes, adminFeedbackRoutes } = await vi.importActual<{
  FeedbackService: new (db: DatabaseSync, dir: string, now: () => number, notifications: Notifications) => Feedback
  feedbackRoutes: Mount<Feedback>
  adminFeedbackRoutes: Mount<Feedback>
}>('../../server/src/feedback/index.js')

const secret = 'v15-test-only-feedback-notification-secret'
const prefix = '/api/v1'
const base: CreateFeedbackInput = { category: 'bug', title: '排版异常', description: '导出 PDF 后标题被截断' }
const diagnostics = { appVersion: '1.5.0', platform: 'darwin', osRelease: '25.2.0', arch: 'arm64' }
const broadcast = { scope: 'broadcast', title: '维护公告', body: '维护时间已确定' }
// Complete, decodable images: 2x2 PNG and JPEG, 1x1 WebP.
const png: FeedbackImageUpload = {
  filename: '../../截图.png', mimeType: 'image/png',
  dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAABAAAAAQBPJcTWAAAADklEQVR4nGNkAAMWCAUAADgABkRoBWYAAAAASUVORK5CYII='
}
const jpeg: FeedbackImageUpload = {
  filename: 'C:\\fakepath\\test.jpg', mimeType: 'image/jpeg',
  dataBase64: '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYyLjI4LjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAIAAgMBIgACEQADEQD/2gAMAwEAAhEDEQA/AJ/AB//Z'
}
const webp: FeedbackImageUpload = {
  filename: 'preview.webp', mimeType: 'image/webp', dataBase64: 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'
}

let dir: string
let cloud: CloudServer
let time: number
let db: DatabaseSync
let notifications: Notifications
let feedback: Feedback
let admin: Account
let alice: Account
let bob: Account
type Account = { id: string; email: string; role: 'user' | 'admin'; device: string }

function open() {
  cloud?.close()
  cloud = createCloudServer({ env: { DATA_DIR: dir, JWT_SECRET: secret }, now: () => time })
  db = cloud.db
}

// Install only the exported routes on the real server, before the first request.
function mount() {
  const now = () => time
  const services = { db, now, config: { jwtSecret: secret } }
  notifications = new NotificationService(db, now)
  feedback = new FeedbackService(db, dir, now, notifications)
  const api = new Hono<CloudEnv>()
  const ops = new Hono<CloudEnv>()
  notificationRoutes(api, services, notifications)
  feedbackRoutes(api, services, feedback)
  adminNotificationRoutes(ops, services, notifications)
  adminFeedbackRoutes(ops, services, feedback)
  api.route('/admin', ops)
  cloud.app.route(prefix, api)
}

function device(userId: string): string {
  const row = db.prepare(`INSERT INTO devices
    (user_id, name, platform, refresh_token_hash, last_seen_at, created_at, updated_at)
    VALUES (?, 'Mac', 'darwin', ?, ?, ?, ?) RETURNING id`).get(userId, randomUUIDv7(), time, time, time)!
  return String(row.id)
}

function account(name: string, role: Account['role'] = 'user'): Account {
  const email = name + '@example.com'
  const row = db.prepare(`INSERT INTO users
    (email, password_hash, display_name, role, storage_quota_bytes, ai_daily_quota, created_at, updated_at)
    VALUES (?, 'test', ?, ?, 0, 10, ?, ?) RETURNING id`).get(email, name, role, time, time)!
  const id = String(row.id)
  return { id, email, role, device: device(id) }
}

beforeEach(() => {
  time = Date.parse('2026-12-29T00:00:00Z')
  dir = mkdtempSync(join(tmpdir(), 'hjm-v15-community-'))
  open()
  admin = account('admin', 'admin')
  alice = account('alice')
  bob = account('bob')
  mount()
})
afterEach(() => {
  cloud?.close()
  rmSync(dir, { recursive: true, force: true })
})

async function request(path: string, user?: Account, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  const token = user && issueAccess(user.id, user.device, user.role, time, secret).accessToken
  return cloud.app.request(prefix + path, {
    method, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) }
  })
}
async function json(response: Promise<Response>, status = 200): Promise<unknown> {
  const res = await response
  const data: unknown = await res.json()
  expect(res.status, JSON.stringify(data).slice(0, 200)).toBe(status)
  return data
}
const submit = async (input: Partial<CreateFeedbackInput> = {}, user = alice) =>
  feedbackTicketSchema.parse(await json(request('/feedback', user, { ...base, ...input })))
const mine = async (user = alice) => feedbackListResponseSchema.parse(await json(request('/feedback/mine', user)))
const update = async (id: string, input: AdminUpdateFeedbackInput) =>
  feedbackTicketSchema.parse(await json(request('/admin/feedback/' + id, admin, input, 'PATCH')))
const triage = async (query = '') => adminFeedbackListResponseSchema.parse(await json(request('/admin/feedback' + query, admin)))
const publish = async (options: Partial<AdminCreateNotificationInput> = {}) =>
  adminNotificationRowSchema.parse(await json(request('/admin/notifications', admin, { ...broadcast, ...options })))
const inbox = async (user = alice) => notificationInboxResponseSchema.parse(await json(request('/notifications', user)))
const history = async (query = '') =>
  adminNotificationListResponseSchema.parse(await json(request('/admin/notifications' + query, admin)))
const read = (id: string, user = alice) => request('/notifications/' + id + '/read', user, undefined, 'POST')
const all = (user = alice) => json(request('/notifications/read-all', user, undefined, 'POST'))
const version = () => db.prepare('PRAGMA user_version').get()?.user_version

// Restore the previous layout only on the per-test disposable database.
function restoreV4() {
  db.exec(`DROP TABLE notification_reads; DROP TABLE notifications;
    DROP TABLE feedback_attachments; DROP TABLE feedback_tickets;
    ALTER TABLE devices DROP COLUMN app_version; PRAGMA user_version = 4`)
}

describe('cloud.db v5', () => {
  it('preserves populated v4 accounts, devices, configuration and sync records and repairs partial upgrades', async () => {
    expect(version()).toBe(5)
    db.prepare(`INSERT INTO sync_counters (user_id, vault_id, last_seq, created_at, updated_at)
      VALUES (?, 'vault', 19, ?, ?)`).run(alice.id, time, time)
    restoreV4()
    db.exec('PRAGMA application_id = 12345')
    const snapshot = () => ['users', 'runtime_config', 'sync_counters'].map(table =>
      db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
    const saved = snapshot()
    const devices = db.prepare('SELECT * FROM devices ORDER BY rowid').all()
    open()
    expect(version()).toBe(5)
    expect(db.prepare('PRAGMA application_id').get()?.application_id).toBe(12345)
    expect(snapshot()).toEqual(saved)
    expect(db.prepare('SELECT * FROM devices ORDER BY rowid').all()).toEqual(devices.map(d => ({ ...d, app_version: null })))
    const tables = ['feedback_tickets', 'feedback_attachments', 'notifications', 'notification_reads']
    for (const table of tables) {
      expect(db.prepare('SELECT strict FROM pragma_table_list WHERE name = ?').get(table)?.strict).toBe(1)
      expect(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name))
        .toEqual(expect.arrayContaining(['id', 'created_at', 'updated_at', 'deleted_at', 'revision']))
    }
    mount()
    const ticket = await submit({ attachments: [png] })
    const notice = await publish()
    await json(read(notice.id))
    db.exec(`UPDATE devices SET app_version = '1.5.0'; DROP INDEX feedback_by_user;
      DROP INDEX notifications_active; PRAGMA user_version = 4`)
    for (let i = 0; i < 2; i++) {
      open()
      expect(version()).toBe(5)
      expect(snapshot()).toEqual(saved)
      expect(db.prepare("SELECT count(*) AS n FROM devices WHERE app_version = '1.5.0'").get()?.n).toBe(3)
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index'").all().map(row => row.name))
        .toEqual(expect.arrayContaining(['feedback_by_user', 'feedback_by_status', 'feedback_attachments_by_ticket',
          'notifications_active', 'notifications_by_user']))
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      mount()
      expect((await mine()).items).toEqual([ticket])
      expect((await inbox()).items[0]).toMatchObject({ id: notice.id, read: true })
    }
  })

  it('leaves the v4 schema and version intact if DDL fails and allows a clean retry', () => {
    restoreV4()
    db.exec('CREATE VIEW notifications AS SELECT id FROM users')
    expect(open).toThrow()
    const restored = new DatabaseSync(join(dir, 'cloud.db'))
    try {
      expect(restored.prepare('PRAGMA user_version').get()?.user_version).toBe(4)
      expect(restored.prepare('PRAGMA table_info(devices)').all().map(c => c.name)).not.toContain('app_version')
      expect(restored.prepare('PRAGMA table_info(feedback_tickets)').all()).toEqual([])
      expect(restored.prepare('SELECT count(*) AS n FROM users').get()?.n).toBe(3)
      restored.exec('DROP VIEW notifications')
    } finally {
      restored.close()
    }
    open()
    expect(version()).toBe(5)
  })

  it('re-enables community features after a pre-v4 restore and refuses unsupported future versions', async () => {
    const ticket = await submit()
    db.exec('DROP TABLE ai_usage_ledger; ALTER TABLE users DROP COLUMN ai_unlimited; PRAGMA user_version = 1')
    open()
    expect(version()).toBe(5)
    mount()
    expect(version()).toBe(5)
    expect(db.prepare('PRAGMA application_id').get()?.application_id).toBe(0)
    open()
    expect(version()).toBe(5)
    mount()
    expect((await mine()).items).toEqual([ticket])
    db.exec('PRAGMA user_version = 6')
    expect(open).toThrow(/不兼容/)
  })
})

describe('feedback routes and private media', () => {
  it('requires a live session on every route and a current admin role on operations routes', async () => {
    const id = randomUUIDv7()
    for (const [path, method] of [
      ['/feedback', 'POST'], ['/feedback/mine', 'GET'], ['/feedback/attachments/' + id, 'GET'],
      ['/notifications', 'GET'], ['/notifications/read-all', 'POST'], ['/notifications/' + id + '/read', 'POST'],
      ['/admin/feedback', 'GET'], ['/admin/feedback/' + id, 'PATCH'], ['/admin/notifications', 'GET'],
      ['/admin/notifications', 'POST'], ['/admin/notifications/' + id + '/recall', 'POST']
    ] as const) {
      expect((await request(path, undefined, undefined, method)).status).toBe(401)
      if (path.startsWith('/admin/')) expect((await request(path, alice, undefined, method)).status).toBe(403)
    }
    db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(admin.id)
    expect((await request('/admin/notifications', admin, broadcast)).status).toBe(403)
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run(time, alice.device)
    expect((await request('/feedback', alice, base)).status).toBe(401)
  })

  it('serves real PNG, JPEG and WebP only to the owner and admins, outside the zero-byte asset quota', async () => {
    const attachments = [png, jpeg, webp]
    const ticket = await submit({ attachments, diagnostics })
    expect(ticket).toMatchObject({
      ...base, userId: alice.id, status: 'open', clientVersion: '1.5.0', osInfo: 'darwin 25.2.0 (arm64)',
      adminReply: null, repliedAt: null, createdAt: time, updatedAt: time
    })
    expect(ticket).not.toHaveProperty('userEmail')
    expect(ticket.attachments.map(a => a.filename)).toEqual(['截图.png', 'test.jpg', 'preview.webp'])
    const media = join(dir, 'feedback-media')
    const names = readdirSync(media)
    expect(names).toHaveLength(3)
    for (const [i, file] of ticket.attachments.entries()) {
      const source = attachments[i]!
      const bytes = Buffer.from(source.dataBase64, 'base64')
      const name = file.id + '.' + ['png', 'jpg', 'webp'][i]
      expect(names).toContain(name)
      expect(statSync(join(media, name)).mode & 0o777).toBe(0o600)
      expect(readFileSync(join(media, name))).toEqual(bytes)
      expect(file).toMatchObject({ url: prefix + '/feedback/attachments/' + file.id, sizeBytes: bytes.length, mimeType: source.mimeType })
      const path = file.url.slice(prefix.length)
      expect((await request(path, bob)).status).toBe(403)
      for (const viewer of [alice, admin]) {
        const response = await request(path, viewer)
        expect(response.status).toBe(200)
        expect(response.headers.get('content-type')).toBe(source.mimeType)
        expect(response.headers.get('cache-control')).toBe('private, max-age=3600')
        expect(response.headers.get('x-content-type-options')).toBe('nosniff')
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
      }
    }
    expect(db.prepare('SELECT count(*) AS n FROM user_assets').get()?.n).toBe(0)
    expect(db.prepare('SELECT count(*) AS n FROM blobs').get()?.n).toBe(0)
    expect((await mine(bob)).items).toEqual([])
    expect((await mine()).items).toEqual([ticket])
    const hidden = await submit({ includeDiagnostics: false, diagnostics })
    expect(hidden).toMatchObject({ clientVersion: null, osInfo: null })
    expect(await submit({ diagnostics: { ...diagnostics, osRelease: '/Users/private/note' } }))
      .toMatchObject({ osInfo: 'darwin (arm64)' })
    const file = ticket.attachments[0]!
    const local = join(media, file.id + '.png')
    rmSync(local)
    expect((await request(file.url.slice(prefix.length), alice)).status).toBe(404)
    symlinkSync(join(media, ticket.attachments[1]!.id + '.jpg'), local)
    expect((await request(file.url.slice(prefix.length), admin)).status).toBe(404)
  })

  it('rejects forged signatures, malformed Base64, unsupported MIME, oversized files and a fourth image', async () => {
    const invalid = [
      { ...png, mimeType: 'image/gif' }, { ...png, dataBase64: '' }, { ...png, dataBase64: png.dataBase64 + '!!' },
      { ...jpeg, dataBase64: png.dataBase64 }, { ...png, dataBase64: webp.dataBase64 },
      { ...webp, dataBase64: Buffer.from('RIFF1234NOTP').toString('base64') },
      { ...webp, dataBase64: Buffer.from('ZZZZ1234WEBP').toString('base64') },
      { ...jpeg, dataBase64: Buffer.from([255, 216, 1]).toString('base64') }
    ]
    for (const image of invalid) {
      expect(await json(request('/feedback', alice, { ...base, attachments: [png, image] }), 400))
        .toMatchObject({ error: '截图格式无效，仅支持 PNG、JPEG 或 WebP 图片' })
    }
    await json(request('/feedback', alice, { ...base, attachments: [png, png, png, png] }), 400)
    await json(request('/feedback', alice, { ...base, userId: bob.id }), 400)
    const bytes = Buffer.alloc(MAX_FEEDBACK_IMAGE_BYTES + 1)
    Buffer.from(png.dataBase64, 'base64').copy(bytes)
    await json(request('/feedback', alice, { ...base, attachments: [{ ...png, dataBase64: bytes.toString('base64') }] }), 400)
    expect((await mine()).items).toHaveLength(0)
    const max = { ...png, dataBase64: bytes.subarray(0, -1).toString('base64') }
    const ticket = await submit({ attachments: [max, max, max] })
    expect(ticket.attachments.map(a => a.sizeBytes)).toEqual(Array(3).fill(MAX_FEEDBACK_IMAGE_BYTES))
  })

  it('checks the shared input contract before writing media even when invoked directly', () => {
    for (const bad of [{ title: 'x' }, { description: '  ' }, { attachments: [png, jpeg, webp, png] }]) {
      expect(() => feedback.submit(alice.id, { ...base, attachments: [png], ...bad })).toThrow(
        expect.objectContaining({ status: 400 })
      )
    }
    expect(db.prepare('SELECT count(*) AS n FROM feedback_tickets').get()?.n).toBe(0)
    expect(readdirSync(dir)).not.toContain('feedback-media')
  })

  it('rolls back all rows and files on a failure after writing the second screenshot', () => {
    db.exec(`CREATE TRIGGER stop_second BEFORE INSERT ON feedback_attachments
      WHEN NEW.mime_type = 'image/jpeg' BEGIN SELECT RAISE(ABORT, 'second failed'); END`)
    expect(() => feedback.submit(alice.id, { ...base, attachments: [png, jpeg] })).toThrow(/second failed/)
    expect(db.prepare('SELECT count(*) AS n FROM feedback_tickets').get()?.n).toBe(0)
    expect(db.prepare('SELECT count(*) AS n FROM feedback_attachments').get()?.n).toBe(0)
    expect(readdirSync(join(dir, 'feedback-media'))).toEqual([])
  })

  it('hides soft-deleted screenshots and tickets from both users and administrators', async () => {
    const ticket = await submit({ attachments: [png, jpeg] })
    const [first, second] = ticket.attachments
    db.prepare('UPDATE feedback_attachments SET deleted_at = ? WHERE id = ?').run(time, first!.id)
    expect((await mine()).items[0]?.attachments).toEqual([second])
    expect((await request(first!.url.slice(prefix.length), admin)).status).toBe(404)
    db.prepare('UPDATE feedback_tickets SET deleted_at = ? WHERE id = ?').run(time, ticket.id)
    expect((await mine()).items).toEqual([])
    expect(await triage()).toEqual({ items: [], total: 0, openCount: 0 })
    expect((await request(second!.url.slice(prefix.length), alice)).status).toBe(404)
    await json(request('/admin/feedback/' + ticket.id, admin, { status: 'resolved' }, 'PATCH'), 404)
    expect((await inbox()).items).toEqual([])
  })

  it('enforces a rolling five-ticket hour across concurrent uploads, devices and restarts', async () => {
    const second = { ...alice, device: device(alice.id) }
    const start = time
    await submit()
    time += 10_000
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => request('/feedback', i % 2 ? second : alice, base)))
    expect(results.map(r => r.status).sort()).toEqual([200, 200, 200, 200, 429, 429])
    await submit({}, bob)
    open()
    mount()
    time = start + 3_600_000 - 1
    await json(request('/feedback', second, base), 429)
    time++
    await submit()
    await json(request('/feedback', second, base), 429)
    expect((await mine()).items).toHaveLength(6)
  })

  it('limits history to the 100 newest live tickets of the current user', async () => {
    const insert = db.prepare(`INSERT INTO feedback_tickets
      (user_id, category, title, description, created_at, updated_at) VALUES (?, 'bug', ?, 'test data', ?, ?)`)
    for (let i = 0; i < 102; i++) insert.run(alice.id, 'Ticket ' + i, time + i, time + i)
    db.exec("UPDATE feedback_tickets SET deleted_at = 1 WHERE title = 'Ticket 101'")
    const { items } = await mine()
    expect(items).toHaveLength(100)
    expect(items[0]?.title).toBe('Ticket 100')
    expect(items.at(-1)?.title).toBe('Ticket 1')
    expect((await mine(bob)).items).toEqual([])
  })
})

describe('admin triage and delivery', () => {
  it('filters and paginates with global open counts, then notifies only on new replies and resolution', async () => {
    db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run('小\n纸', alice.id)
    const ticket = await submit({ attachments: [webp] })
    const other = await submit({ title: '增加颜色', category: 'feature', description: '增加自定义主题色' }, bob)
    const path = '/admin/feedback/' + ticket.id
    await json(request(path, admin, {}, 'PATCH'), 400)
    await json(request('/admin/feedback/' + randomUUIDv7(), admin, { status: 'closed' }, 'PATCH'), 404)
    await json(request('/admin/feedback?pageSize=500', admin), 400)
    await update(ticket.id, { status: 'in_progress' })
    expect((await inbox()).unreadCount).toBe(0)
    const filtered = await triage('?status=in_progress&category=bug&q=pdf')
    expect(filtered).toMatchObject({ total: 1, openCount: 2, items: [{
      id: ticket.id, status: 'in_progress', userEmail: alice.email, userDisplayName: '小 纸', attachments: ticket.attachments
    }] })
    expect(await triage('?q=ALICE%40EXAMPLE')).toMatchObject({ total: 1 })
    expect(await triage('?category=bug&q=%25')).toMatchObject({ total: 0, openCount: 2 })
    expect(await triage('?pageSize=1&page=2')).toMatchObject({ total: 2, items: [{ id: ticket.id }] })
    await update(other.id, { status: 'closed' })
    time++
    const answered = await update(ticket.id, { adminReply: '  已确认，正在修复  ' })
    expect(answered).toMatchObject({ adminReply: '已确认，正在修复', repliedAt: time, status: 'in_progress' })
    expect(db.prepare('SELECT replied_by FROM feedback_tickets WHERE id = ?').get(ticket.id)?.replied_by).toBe(admin.id)
    expect((await inbox()).items).toMatchObject([{
      scope: 'user', kind: 'feedback_reply', actionType: 'open_feedback', actionPayload: ticket.id,
      body: expect.stringContaining('已确认，正在修复'), read: false
    }])
    time++
    const resolved = await update(ticket.id, { status: 'resolved' })
    expect(resolved).toMatchObject({ repliedAt: answered.repliedAt, status: 'resolved', adminReply: answered.adminReply })
    await update(ticket.id, { status: 'resolved', adminReply: answered.adminReply })
    expect(await inbox()).toMatchObject({ unreadCount: 2, items: [
      { actionPayload: ticket.id, title: expect.stringContaining('已解决') }, { actionPayload: ticket.id }
    ] })
    expect((await inbox(bob)).unreadCount).toBe(0)
    expect(await triage('?status=resolved')).toMatchObject({ total: 1, openCount: 0 })
    expect((await mine()).items[0]).toMatchObject({ status: 'resolved', adminReply: answered.adminReply })
    expect(await update(ticket.id, { adminReply: '   ' })).toMatchObject({ adminReply: null, repliedAt: null })
    expect((await inbox()).unreadCount).toBe(2)
    const audit = db.prepare('SELECT actor_email, action, detail FROM audit_logs WHERE target_id = ?').all(ticket.id)
    expect(audit).toHaveLength(5)
    expect(audit.every(row => row.action === 'feedback.update' && row.actor_email === admin.email)).toBe(true)
    expect(JSON.stringify(audit)).not.toContain(answered.adminReply)
  })

  it('sends a single bounded message for a simultaneous resolution and long reply', async () => {
    const ticket = await submit({ title: '问'.repeat(120) })
    const reply = '答'.repeat(5_000)
    expect((await update(ticket.id, { status: 'resolved', adminReply: reply })).adminReply).toBe(reply)
    const { items } = await inbox()
    expect(items).toHaveLength(1)
    expect(items[0]?.body.length).toBeLessThanOrEqual(4_000)
    expect(items[0]?.actionPayload).toBe(ticket.id)
    expect((await history()).items[0]).toMatchObject({ targetUserId: alice.id, targetUserEmail: alice.email })
  })

  it('rolls back the ticket, audit log and automatic notification together when delivery fails', async () => {
    const ticket = await submit()
    db.exec(`CREATE TRIGGER block_audit BEFORE INSERT ON audit_logs WHEN NEW.action = 'notification.create'
      BEGIN SELECT RAISE(ABORT, 'audit failed'); END`)
    expect(() => feedback.adminUpdate(ticket.id, { status: 'resolved', adminReply: '已修复' }, admin.id)).toThrow(/audit failed/)
    expect((await mine()).items).toEqual([ticket])
    expect((await history()).total).toBe(0)
    expect(db.prepare('SELECT count(*) AS n FROM audit_logs').get()?.n).toBe(0)
  })
})

describe('notification inbox and administration', () => {
  it('tracks independent idempotent reads, exact expiration and recall with historical counts', async () => {
    const first = await publish({ expiresInDays: 1, kind: 'release', actionType: 'open_update' })
    const expiry = time + 86_400_000
    expect(first).toMatchObject({ expiresAt: expiry, status: 'active', readCount: 0, targetUserId: null })
    const second = await publish()
    expect(second).toMatchObject({ kind: 'announcement', actionType: 'none', expiresAt: null })
    expect((await inbox()).items.map(n => n.id)).toEqual([second.id, first.id])
    const readAt = time
    expect(await json(read(first.id))).toEqual({ ok: true })
    time++
    await json(read(first.id))
    expect(await inbox()).toMatchObject({ unreadCount: 1, items: [{ read: false }, { read: true, readAt }] })
    expect((await inbox(bob)).unreadCount).toBe(2)
    expect(await all(bob)).toEqual({ ok: true, markedCount: 2 })
    expect(await all(bob)).toEqual({ ok: true, markedCount: 0 })
    expect((await history()).items).toMatchObject([{ id: second.id, readCount: 1 }, { id: first.id, readCount: 2 }])
    time = expiry - 1
    expect((await inbox()).items).toHaveLength(2)
    time++
    expect((await inbox()).items.map(n => n.id)).toEqual([second.id])
    await json(read(first.id), 404)
    expect(await all(admin)).toEqual({ ok: true, markedCount: 1 })
    const recall = '/admin/notifications/' + second.id + '/recall'
    const recalled = adminNotificationRowSchema.parse(await json(request(recall, admin, undefined, 'POST')))
    expect(recalled).toMatchObject({ id: second.id, status: 'recalled', readCount: 2 })
    expect(await inbox()).toEqual({ items: [], unreadCount: 0 })
    await json(read(second.id), 404)
    await json(read(randomUUIDv7()), 404)
    expect(await history('?scope=broadcast&status=recalled')).toEqual({ items: [recalled], total: 1 })
    expect(await history('?page=2&pageSize=1')).toMatchObject({ total: 2, items: [{ id: first.id }] })
    expect(db.prepare('SELECT action, target_id, actor_email FROM audit_logs ORDER BY rowid').all()).toEqual([
      { action: 'notification.create', target_id: first.id, actor_email: admin.email },
      { action: 'notification.create', target_id: second.id, actor_email: admin.email },
      { action: 'notification.recall', target_id: second.id, actor_email: admin.email }
    ])
  })

  it('isolates private messages and system events and rejects invalid or deleted recipients', async () => {
    const target = { ...broadcast, scope: 'user' }
    await json(request('/admin/notifications', admin, target), 400)
    await json(request('/admin/notifications', admin, { ...target, targetUserId: randomUUIDv7() }), 404)
    for (const actionPayload of ['file:///a', 'https://']) {
      await json(request('/admin/notifications', admin, { ...broadcast, actionType: 'open_url', actionPayload }), 400)
    }
    await json(request('/admin/notifications?scope=other', admin), 400)
    const direct = await publish({ scope: 'user', targetUserId: alice.id, kind: 'system' })
    expect(direct).toMatchObject({ targetUserEmail: alice.email, targetUserId: alice.id, readCount: 0 })
    const billing = notifications.notifySystemEvent({ userId: bob.id, kind: 'billing', title: '余额更新', body: '充值到账' })
    expect((await inbox()).items.map(n => n.id)).toEqual([direct.id])
    expect((await inbox(bob)).items.map(n => n.id)).toEqual([billing.id])
    expect((await inbox(admin)).items).toEqual([])
    await json(read(direct.id, bob), 404)
    await json(read(billing.id), 404)
    expect(await all()).toEqual({ ok: true, markedCount: 1 })
    expect(await history('?scope=user')).toMatchObject({ total: 2, items: [
      { id: billing.id, readCount: 0, targetUserEmail: bob.email }, { id: direct.id, readCount: 1 }
    ] })
    db.prepare('UPDATE notifications SET deleted_at = ? WHERE id = ?').run(time, billing.id)
    await json(read(billing.id, bob), 404)
    expect(await all(bob)).toEqual({ ok: true, markedCount: 0 })
    expect((await history()).total).toBe(1)
    db.prepare('UPDATE users SET deleted_at = ? WHERE id = ?').run(time, bob.id)
    await json(request('/admin/notifications', admin, { ...target, targetUserId: bob.id }), 404)
    expect(db.prepare("SELECT count(*) AS n FROM audit_logs WHERE action = 'notification.create'").get()?.n).toBe(1)
  })

  it('reactivates a soft-deleted read without duplicating its identity or overcounting readers', async () => {
    const notice = await publish({ actionType: 'open_url', actionPayload: 'https://example.com/notes' })
    await json(read(notice.id))
    const original = db.prepare('SELECT id FROM notification_reads').get()!
    db.prepare('UPDATE notification_reads SET deleted_at = ?').run(time)
    expect((await inbox()).unreadCount).toBe(1)
    expect((await history()).items[0]?.readCount).toBe(0)
    time++
    expect(await all()).toEqual({ ok: true, markedCount: 1 })
    expect(db.prepare('SELECT id, read_at, deleted_at, revision FROM notification_reads').all())
      .toEqual([{ id: original.id, read_at: time, deleted_at: null, revision: 2 }])
    expect((await history()).items[0]?.readCount).toBe(1)
  })

  it('counts and marks every visible message beyond the 50-item inbox window', async () => {
    for (let i = 1; i <= 57; i++) {
      notifications.notifySystemEvent({ userId: alice.id, kind: 'system', title: '系统通知 ' + i, body: '更新完成' })
    }
    const { items, unreadCount } = await inbox()
    expect(unreadCount).toBe(57)
    expect(items).toHaveLength(50)
    expect(items[0]?.title).toBe('系统通知 57')
    expect(items.at(-1)?.title).toBe('系统通知 8')
    await json(read(items[0]!.id))
    expect((await inbox()).unreadCount).toBe(56)
    expect(await all()).toEqual({ ok: true, markedCount: 56 })
    expect((await inbox()).unreadCount).toBe(0)
    expect(await all()).toEqual({ ok: true, markedCount: 0 })
    expect((await history('?pageSize=100')).items.every(row => row.readCount === 1)).toBe(true)
  })
})
