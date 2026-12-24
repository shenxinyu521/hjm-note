import { createRequire } from 'node:module'

type Value = number | string | null
interface Statement {
  run(...values: Value[]): { changes: number | bigint }
  get(...values: Value[]): unknown
  all(...values: Value[]): unknown[]
}
interface Driver {
  exec(sql: string): void
  prepare(sql: string): Statement
  close(): void
}
type DriverConstructor = new (path: string) => Driver

const loadDriver = createRequire(import.meta.url)

function builtinDriver(): DriverConstructor | undefined {
  return process.getBuiltinModule?.('node:sqlite')?.DatabaseSync
}

/** Both SQLite drivers implement this small synchronous, positional-parameter API. */
export class Connection {
  readonly engine: 'node:sqlite' | 'better-sqlite3'
  private readonly db: Driver
  private depth = 0

  constructor(path: string, builtin = builtinDriver) {
    const native = builtin()
    this.engine = native ? 'node:sqlite' : 'better-sqlite3'
    // Fall back only for an absent module. A failed file open must surface to the caller.
    const Database = native ?? (loadDriver('better-sqlite3') as DriverConstructor)
    this.db = new Database(path)
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  exec(sql: string) { this.db.exec(sql) }
  prepare(sql: string) { return this.db.prepare(sql) }
  run(sql: string, ...args: Value[]) { return this.prepare(sql).run(...args) }
  get<T>(sql: string, ...args: Value[]) { return this.prepare(sql).get(...args) as T | undefined }
  all<T>(sql: string, ...args: Value[]) { return this.prepare(sql).all(...args) as T[] }
  close() { this.db.close() }

  transaction<T>(operation: () => T): T {
    const nested = this.depth > 0
    const savepoint = 'hjm_' + this.depth
    this.exec(nested ? 'SAVEPOINT ' + savepoint : 'BEGIN IMMEDIATE')
    this.depth++
    try {
      const value = operation()
      if (value instanceof Promise) throw new TypeError('数据库事务必须同步执行')
      this.exec(nested ? 'RELEASE ' + savepoint : 'COMMIT')
      return value
    } catch (error) {
      this.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK')
      throw error
    } finally {
      this.depth--
    }
  }
}
