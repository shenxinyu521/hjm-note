import type { Hono } from 'hono'
import { z } from 'zod'
import {
  adminCreateNotificationInputSchema, notificationScopeSchema, notificationStatusSchema
} from '../../../src/shared/contracts/community.js'
import { authenticate } from '../auth/accounts.js'
import { jsonBody, parse } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'
import { adminId, pagination } from './admin.js'
import type { NotificationService } from './service.js'

const listQuery = z.strictObject({
  ...pagination,
  scope: notificationScopeSchema.optional(),
  status: notificationStatusSchema.optional()
})

export function notificationRoutes(api: Hono<CloudEnv>, s: Services, svc: NotificationService): void {
  api.get('/notifications', c => c.json(svc.listInbox(authenticate(c, s).userId)))
  api.post('/notifications/:id/read', c => c.json(svc.markRead(authenticate(c, s).userId, c.req.param('id'))))
  api.post('/notifications/read-all', c => c.json(svc.markAllRead(authenticate(c, s).userId)))
}

export function adminNotificationRoutes(admin: Hono<CloudEnv>, s: Services, svc: NotificationService): void {
  admin.get('/notifications', c => {
    adminId(c, s)
    return c.json(svc.adminList(parse(listQuery, c.req.query())))
  })
  admin.post('/notifications', async c => {
    adminId(c, s)
    const input = await jsonBody(c, adminCreateNotificationInputSchema)
    return c.json(svc.create(input, adminId(c, s)))
  })
  admin.post('/notifications/:id/recall', c => c.json(svc.adminRecall(c.req.param('id'), adminId(c, s))))
}
