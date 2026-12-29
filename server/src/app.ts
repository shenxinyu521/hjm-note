import { Hono } from 'hono'
import { adminRoutes } from './admin/routes.js'
import { serveAdmin } from './admin/static.js'
import { aiRoutes } from './ai/routes.js'
import { assetRoutes } from './assets/routes.js'
import { Passwords } from './auth/passwords.js'
import { authRoutes } from './auth/routes.js'
import { loadConfig } from './config.js'
import { RuntimeConfig } from './db/runtime.js'
import { openDatabase } from './db/schema.js'
import { FeedbackService, feedbackRoutes } from './feedback/index.js'
import { ApiError } from './middleware/http.js'
import { rateLimit } from './middleware/rateLimit.js'
import { NotificationService, notificationRoutes } from './notifications/index.js'
import type { Services } from './services.js'
import { syncRoutes } from './sync/routes.js'
import type { CloudEnv, CreateCloudServer } from './types.js'
import { publicUpdateRoutes, UpdateGovernanceService } from './updates/index.js'

export const createCloudServer: CreateCloudServer = (options = {}) => {
  const env = options.env ?? process.env
  const config = loadConfig(env)
  const now = options.now ?? Date.now
  const startedAt = now()
  const db = openDatabase(config, startedAt)
  const passwords = new Passwords()
  try {
    const notifications = new NotificationService(db, now)
    const feedback = new FeedbackService(db, config.dataDir, now, notifications)
    const services: Services = {
      db, config, now, startedAt, passwords, fetchImpl: options.fetchImpl ?? fetch,
      runtime: new RuntimeConfig(db, config, startedAt),
      notifications,
      feedback
    }
    const updates = new UpdateGovernanceService(services, {
      repo: env.UPDATE_GITHUB_REPO,
      apiBase: env.UPDATE_GITHUB_API_BASE,
      feedUrl: env.UPDATE_PUBLIC_FEED_URL,
      token: env.UPDATE_GITHUB_TOKEN
    })
    services.updates = updates
    const app = new Hono<CloudEnv>()
    app.use('*', async (c, next) => {
      c.header('X-Content-Type-Options', 'nosniff')
      c.header('Cache-Control', 'no-store')
      await next()
    })
    app.notFound(c => c.json({ error: '未找到所请求的资源' }, 404))
    app.onError((error, c) => {
      if (error instanceof ApiError) return c.json({ error: error.message, message: error.message }, error.status)
      // Avoid logging request bodies, credentials or upstream response text.
      console.error('HJM·Cloud', c.req.method, error.name, 'code' in error ? error.code : '')
      return c.json({ error: '服务器暂时无法处理请求' }, 500)
    })

    const api = new Hono<CloudEnv>()
    // Public update gateway endpoints must mount before authRoutes registers catch-all requireLogin.
    publicUpdateRoutes(api, services, updates)
    authRoutes(api, services, options.rateLimits)
    for (const scope of ['sync', 'assets', 'ai'] as const) {
      api.use(`/${scope}/*`, rateLimit(scope, now, options.rateLimits))
    }
    syncRoutes(api, services)
    assetRoutes(api, services)
    aiRoutes(api, services)
    feedbackRoutes(api, services, feedback)
    notificationRoutes(api, services, notifications)
    adminRoutes(api, services)
    app.route('/api/v1', api)
    serveAdmin(app, config)

    return {
      app, db, port: config.port, bindHost: config.bindHost,
      close() {
        passwords.close()
        if (db.isOpen) db.close()
      }
    }
  } catch (error) {
    db.close()
    throw error
  }
}
