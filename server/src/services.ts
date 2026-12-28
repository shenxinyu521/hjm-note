import type { DatabaseSync } from 'node:sqlite'
import type { Passwords } from './auth/passwords.js'
import type { ServerConfig } from './config.js'
import type { RuntimeConfig } from './db/runtime.js'

export interface Services {
  db: DatabaseSync
  config: ServerConfig
  passwords: Passwords
  runtime: RuntimeConfig
  now: () => number
  fetchImpl: typeof fetch
  startedAt: number
}
