import { Hono, type Context } from 'hono'
import { adminUpdateGovernancePatchSchema } from '../../../src/shared/contracts/community.js'
import { transaction } from '../db/schema.js'
import { ApiError, jsonBody } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'
import type { UpdateGovernanceService } from './service.js'

function updateRouter(): Hono<CloudEnv> {
  const router = new Hono<CloudEnv>()
  router.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ error: error.message }, error.status)
    throw error
  })
  return router
}

/** Register before authRoutes installs its catch-all login middleware. */
export function publicUpdateRoutes(api: Hono<CloudEnv>, _services: Services, updateService: UpdateGovernanceService): void {
  const routes = updateRouter()
  routes.get('/policy', async c => {
    c.header('Cache-Control', 'no-store')
    return c.json(await updateService.getPolicy())
  })
  routes.get('/latest-mac.yml', async c => {
    c.header('Cache-Control', 'no-store')
    c.header('Content-Type', 'text/yaml; charset=utf-8')
    return c.body(await updateService.latestMacYaml())
  })
  // Hono dispatches HEAD to GET with the original request method.
  routes.get('/files/:tag/:filename', c =>
    updateService.download(c.req.param('tag'), c.req.param('filename'), c.req.raw))
  api.route('/updates', routes)
}

/** The parent admin router has already authenticated and authorized the principal. */
export function adminUpdateRoutes(adminApi: Hono<CloudEnv>, services: Services, updateService: UpdateGovernanceService): void {
  const routes = updateRouter()
  const { db, now } = services
  function audit(c: Context<CloudEnv>, action: 'updates.policy' | 'updates.cache_clear', detail: string): void {
    const time = now()
    db.prepare(`INSERT INTO audit_logs (actor_email, action, target_type, target_id, detail, created_at, updated_at)
      VALUES (?, ?, 'updates', NULL, ?, ?, ?)`).run(c.get('principal').email, action, detail, time, time)
  }

  routes.get('/', async c => c.json(await updateService.getStatus()))
  routes.post('/sync', async c => c.json(await updateService.syncNow()))
  routes.patch('/policy', async c => {
    const patch = await jsonBody(c, adminUpdateGovernancePatchSchema)
    transaction(db, () => {
      updateService.patchPolicy(patch)
      audit(c, 'updates.policy', Object.keys(patch).join(', '))
    })
    return c.json(await updateService.getStatus())
  })
  routes.post('/cache/clear', c => {
    const result = updateService.clearCache()
    audit(c, 'updates.cache_clear', JSON.stringify(result))
    return c.json(result)
  })
  adminApi.route('/updates', routes)
}
