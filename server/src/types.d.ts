import type { DatabaseSync } from 'node:sqlite'
import type { Hono } from 'hono'
import type { UserRole } from '../../src/shared/contracts/sync.js'

export type Principal = { userId: string; deviceId: string; email: string; role: UserRole }
export type CloudEnv = {
  Bindings: { incoming?: { socket: { remoteAddress?: string } } }
  Variables: { principal: Principal }
}

export type RateScope = 'register' | 'login' | 'refresh' | 'sync' | 'assets' | 'ai'
export interface CloudOptions {
  env?: NodeJS.ProcessEnv
  now?: () => number
  fetchImpl?: typeof fetch
  rateLimits?: Partial<Record<RateScope, { limit: number; windowMs: number }>>
}

export interface CloudServer {
  app: Hono<CloudEnv>
  db: DatabaseSync
  port: number
  bindHost: string
  close(): void
}

export type CreateCloudServer = (options?: CloudOptions) => CloudServer
