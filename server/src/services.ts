import type { DatabaseSync } from 'node:sqlite'
import type { Passwords } from './auth/passwords.js'
import type { ServerConfig } from './config.js'
import type { RuntimeConfig } from './db/runtime.js'
import type { FeedbackService } from './feedback/service.js'
import type { NotificationService } from './notifications/service.js'
import type { UpdateGovernanceService } from './updates/service.js'

export interface Services {
  db: DatabaseSync
  config: ServerConfig
  passwords: Passwords
  runtime: RuntimeConfig
  now: () => number
  fetchImpl: typeof fetch
  startedAt: number
  notifications?: NotificationService
  feedback?: FeedbackService
  updates?: UpdateGovernanceService
}
