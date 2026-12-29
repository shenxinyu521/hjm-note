import type { Hono } from 'hono'
import { z } from 'zod'
import {
  adminUpdateFeedbackInputSchema, feedbackCategorySchema, feedbackStatusSchema,
  MAX_FEEDBACK_ATTACHMENTS, MAX_FEEDBACK_IMAGE_BYTES
} from '../../../src/shared/contracts/community.js'
import { authenticate } from '../auth/accounts.js'
import { jsonBody, parse } from '../middleware/http.js'
import { adminId, pagination } from '../notifications/admin.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'
import { validateSubmission } from './media.js'
import type { FeedbackService } from './service.js'

const listQuery = z.strictObject({
  ...pagination,
  status: feedbackStatusSchema.optional(),
  category: feedbackCategorySchema.optional(),
  q: z.string().trim().max(180).optional()
})
// Three full-sized Base64 images plus JSON metadata and an escaped 10,000-character description.
const bodyLimit = MAX_FEEDBACK_ATTACHMENTS * 4 * Math.ceil(MAX_FEEDBACK_IMAGE_BYTES / 3) + 128 * 1024

export function feedbackRoutes(api: Hono<CloudEnv>, s: Services, svc: FeedbackService): void {
  api.post('/feedback', async c => {
    svc.checkRateLimit(authenticate(c, s).userId)
    const input = validateSubmission(await jsonBody(c, z.unknown(), bodyLimit))
    return c.json(svc.submit(authenticate(c, s).userId, input))
  })
  api.get('/feedback/mine', c => c.json(svc.listMine(authenticate(c, s).userId)))
  api.get('/feedback/attachments/:id', c => {
    const { bytes, mimeType } = svc.getAttachment(c.req.param('id'), authenticate(c, s))
    c.header('Content-Type', mimeType)
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Cache-Control', 'private, max-age=3600')
    c.header('Vary', 'Authorization')
    c.header('Content-Security-Policy', "default-src 'none'; sandbox")
    return c.body(bytes)
  })
}

export function adminFeedbackRoutes(admin: Hono<CloudEnv>, s: Services, svc: FeedbackService): void {
  admin.get('/feedback', c => {
    adminId(c, s)
    return c.json(svc.adminList(parse(listQuery, c.req.query())))
  })
  admin.patch('/feedback/:id', async c => {
    adminId(c, s)
    const input = await jsonBody(c, adminUpdateFeedbackInputSchema)
    return c.json(svc.adminUpdate(c.req.param('id'), input, adminId(c, s)))
  })
}
