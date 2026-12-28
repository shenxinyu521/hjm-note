import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { directory, stat } from '../../../desktop/extensionFiles'

/** All user data stays in the current vault. Never follow imported links out of it. */
export function openAgentDatabase(vaultRoot: string) {
  const file = join(directory(vaultRoot, '.hjmnote', true), 'agent-sessions.db')
  for (const suffix of ['', '-shm', '-wal', '-journal']) {
    const entry = stat(file + suffix)
    if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error('Agent 会话库必须是独立的本地文件')
  }
  if (!stat(file)) closeSync(openSync(file, 'wx', 0o600))
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA trusted_schema = OFF; PRAGMA journal_mode = WAL;')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

// Keep the lock inside a single synchronous turn, including when writes are serialized asynchronously.
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

export const entityColumns = `
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)`
