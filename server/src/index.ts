import { serve } from '@hono/node-server'
import { createCloudServer } from './app.js'

process.umask(0o077)
const cloud = createCloudServer()
const server = serve({
  fetch: cloud.app.fetch,
  hostname: cloud.bindHost,
  port: cloud.port,
  serverOptions: { headersTimeout: 15_000, requestTimeout: 180_000 }
}, info => console.log(`HJM·Cloud Server 1.4.0 listening on ${info.address}:${info.port}`))

function shutdown() {
  server.close(() => cloud.close())
  setTimeout(() => process.exit(1), 25_000).unref()
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
