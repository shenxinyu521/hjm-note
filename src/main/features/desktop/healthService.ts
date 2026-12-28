import { lstatSync, readdirSync, statSync, unlinkSync, type Stats } from 'node:fs'
import { join, posix } from 'node:path'
import type { VaultHealthReport, VaultMaintenanceResult } from '../../../shared/contracts/desktop'
import type { OrphanCleanupResult, StorageBreakdown } from '../../../shared/contracts/organization'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { liveLinks, pageLookup, syncDocumentLinks } from '../knowledge/linkRepo'

interface DiskFile { path: string; stat: Stats }
interface AssetRow { id: string; path: string; deletedAt: number | null }

// Compare vault-relative names, including on case-insensitive, decomposing macOS filesystems.
// Never open a path from a database row. An inaccessible subtree is not evidence of a missing file.
const key = (path: string) => path.normalize('NFC').toLowerCase()
const protectedName = (name: string) => !name || name.startsWith('.') || name.toLowerCase().endsWith('.tmp') ||
  /[\\:\0]/.test(name)
const inspect = (path: string) => lstatSync(path, { throwIfNoEntry: false })

function diskUsage(root: string, area: 'assets' | 'backups', visit?: (file: DiskFile) => void) {
  const pending: string[] = [area]
  let bytes = 0
  while (pending.length) {
    const relative = pending.pop()!
    const dir = join(root, relative)
    if (!inspect(dir)?.isDirectory()) continue
    for (const name of readdirSync(dir)) {
      const path = relative + '/' + name
      const file = inspect(join(root, path))
      if (file?.isDirectory()) pending.push(path)
      else if (file?.isFile()) {
        // Incomplete and hidden files occupy disk space but are never cleanup candidates.
        bytes += file.size
        visit?.({ path, stat: file })
      }
    }
  }
  return bytes
}

// A symlink or non-directory in the path makes it ineligible, even if
// the final file appears absent. The root itself must be a real asset directory.
function assetStatus(root: string, path: string) {
  const [area, ...parts] = path.split('/')
  if (area !== 'assets' || !parts.length || parts.some(protectedName)) return
  let current = join(root, 'assets')
  if (!inspect(current)?.isDirectory()) return
  for (const [index, part] of parts.entries()) {
    current = join(current, part)
    const file = inspect(current)
    if (!file) return 'missing'
    if (index === parts.length - 1) return file.isFile() ? file : undefined
    if (!file.isDirectory()) return
  }
}

function inspectAssets(manager: VaultManager) {
  const { db, vaultRoot } = manager
  const records = db.all<AssetRow>('SELECT id,rel_path AS path,deleted_at AS deletedAt FROM assets')
  // Normalize legacy relative names for comparison only, never for opening files.
  const registered = new Set(records.map(row => key(posix.normalize(row.path.replaceAll('\\', '/')))))
  const seen = new Set<string>()
  const candidates: DiskFile[] = []
  const bytes = diskUsage(vaultRoot, 'assets', file => {
    const name = key(file.path)
    seen.add(name)
    if (!registered.has(name) && file.stat.nlink === 1 && !file.path.split('/').some(protectedName)) {
      candidates.push(file)
    }
  })
  const active = records.filter(row => row.deletedAt === null)
  const missing = active.filter(row => !seen.has(key(row.path)) && assetStatus(vaultRoot, row.path) === 'missing')

  const referenced = assetReferences(db, candidates, missing)
  const orphans = candidates.filter(({ path }) => !referenced.has(key(path)))
  return { bytes, orphans, missing, referenced, assetCount: active.length }
}

// Scan once per table, in bounded batches, instead of scanning the entire
// vault again for every orphan. Keep recoverable versions and trash protected.
function assetReferences(db: Connection, candidates: DiskFile[], missing: AssetRow[]) {
  const referenced = new Set<string>()
  if (!candidates.length && !missing.length) return referenced
  const ids = new Set(missing.map(row => key(row.id)))
  const paths = new Set([...candidates, ...missing].map(file => key(file.path)))
  const lengths = [...new Set([...paths].map(path => path.length))]
  const sources = {
    documents: 'title, plain_text, content_json, cover, icon', blocks: 'content_json, plain_text',
    snapshots: 'title, content_json, plain_text', canvases: 'icon', canvas_nodes: 'data_json',
    databases: 'icon, description', database_properties: 'config_json', database_views: 'config_json',
    database_rows: 'values_json'
  }
  for (const [table, fields] of Object.entries(sources)) {
    let after = 0
    for (;;) {
      const batch = db.all<Record<string, string | number | null> & { cursor: number }>(
        `SELECT rowid AS cursor, ${fields} FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT 32`, after)
      for (const row of batch) {
        after = row.cursor
        for (const value of Object.values(row)) {
          if (typeof value !== 'string') continue
          if (ids.size) {
            for (const [id] of value.matchAll(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi)) {
              if (ids.has(key(id))) referenced.add(key(id))
            }
          }
          if (!/assets|%/i.test(value)) continue
          // Markdown often escapes just the space in a non-ASCII filename.
          const decoded = value.replace(/(?:%[\da-f]{2})+/gi, encoded => {
            try { return decodeURIComponent(encoded) } catch { return encoded }
          })
          for (const text of new Set([value, decoded])) {
            // Account for JSON-escaped separators, Windows imports and
            // Markdown escapes in filenames such as "photo (2).png".
            const body = key(text.replace(/\\+(?=[ ()[\]#])/g, '').replace(/[\\/]+/g, '/').replace(/\/(?:\.\/)+/g, '/'))
            for (const hit of body.matchAll(/assets\//g)) {
              for (const length of lengths) {
                const path = body.slice(hit.index, hit.index + length)
                if (paths.has(path)) referenced.add(path)
              }
            }
          }
        }
      }
      if (batch.length < 32) break
    }
  }
  return referenced
}

export function getStorageBreakdown(manager: VaultManager): StorageBreakdown {
  const { bytes: assetsBytes, orphans, missing } = inspectAssets(manager)
  const dbBytes = databaseSize(manager)
  const backupsBytes = diskUsage(manager.vaultRoot, 'backups')
  return {
    dbBytes, assetsBytes, backupsBytes, totalBytes: dbBytes + assetsBytes + backupsBytes,
    orphanedFiles: orphans.map(file => file.path).sort(),
    orphanedBytes: orphans.reduce((total, file) => total + file.stat.size, 0),
    danglingRecords: missing.length
  }
}

export function cleanOrphanedAssets(manager: VaultManager): OrphanCleanupResult {
  const { db, vaultRoot } = manager
  return db.transaction(() => {
    if (!integrityOk(db)) throw new Error('知识库完整性检查未通过，已取消清理')
    // Re-scan under the writer lock. Never accept file paths from the renderer
    // and never rely on the user's potentially stale preview.
    const { orphans, missing, referenced } = inspectAssets(manager)
    const result = { removedFiles: 0, removedRecords: 0, reclaimedBytes: 0 }
    const remove = db.prepare('DELETE FROM assets WHERE id=? AND rel_path=? AND deleted_at IS NULL')
    for (const row of missing) {
      if (referenced.has(key(row.id)) || referenced.has(key(row.path)) ||
        assetStatus(vaultRoot, row.path) !== 'missing') continue
      result.removedRecords += Number(remove.run(row.id, row.path).changes)
    }
    for (const { path, stat } of orphans) {
      const current = assetStatus(vaultRoot, path)
      if (!current || current === 'missing' || current.dev !== stat.dev || current.ino !== stat.ino ||
        current.nlink !== 1 || current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) continue
      unlinkSync(join(vaultRoot, path))
      result.removedFiles++
      result.reclaimedBytes += current.size
    }
    return result
  })
}

function databaseSize(manager: VaultManager) {
  return statSync(join(manager.vaultRoot, '.hjmnote', 'vault.db')).size
}

function integrityOk(db: Connection) {
  const results = db.all<{ integrity_check: string }>('PRAGMA integrity_check')
  return results.length === 1 && results[0]?.integrity_check === 'ok'
}

export function checkVaultHealth(manager: VaultManager): VaultHealthReport {
  const { db } = manager
  const { assetCount, orphans, missing } = inspectAssets(manager)
  const counts = db.get<Pick<VaultHealthReport, 'documentCount' | 'blockCount' | 'linkCount'>>(`SELECT
    (SELECT count(*) FROM documents WHERE deleted_at IS NULL) AS documentCount,
    (SELECT count(*) FROM blocks b JOIN documents d ON d.id=b.doc_id
      WHERE b.deleted_at IS NULL AND d.deleted_at IS NULL) AS blockCount,
    (SELECT count(*) ${liveLinks}) AS linkCount`)!
  return {
    integrityOk: integrityOk(db), sqliteEngine: db.engine, ...counts, assetCount,
    orphanedAssets: orphans.length + missing.length,
    dbSizeBytes: databaseSize(manager), checkedAt: Date.now()
  }
}

function checkpoint(db: Connection) {
  if (db.get<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)')?.busy) {
    throw new Error('知识库正在被其他窗口读取，请稍后重试')
  }
}

export function runVaultMaintenance(manager: VaultManager): VaultMaintenanceResult {
  const { db } = manager
  if (!integrityOk(db)) throw new Error('数据库完整性检查未通过，请先从备份恢复')
  // Compare like-for-like main file sizes, excluding the transient WAL and SHM.
  checkpoint(db)
  const before = databaseSize(manager)
  const count = db.transaction(() => {
    const pages = db.all<{ id: string; title: string }>(
      'SELECT id, title FROM documents WHERE deleted_at IS NULL ORDER BY id')
    const lookup = pageLookup(pages)
    for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
      // FTS5's own "rebuild" would only re-index its possibly stale content.
      db.exec(`DELETE FROM ${table};
        INSERT INTO ${table}(rowid, doc_id, title, plain_text)
        SELECT search_rowid, id, title, plain_text FROM documents WHERE deleted_at IS NULL`)
    }
    for (const page of pages) syncDocumentLinks(db, page.id, lookup)
    return pages.length
  })
  // Neither checkpoint nor VACUUM is legal inside a write transaction.
  checkpoint(db)
  db.exec('VACUUM')
  checkpoint(db)
  const health = checkVaultHealth(manager)
  return {
    rebuiltFtsDocs: count, resyncedLinkDocs: count,
    reclaimedBytes: Math.max(0, before - health.dbSizeBytes), health
  }
}

export class HealthService {
  constructor(private readonly manager: VaultManager) {}
  checkVaultHealth() { return checkVaultHealth(this.manager) }
  runVaultMaintenance() { return runVaultMaintenance(this.manager) }
  getStorageBreakdown() { return getStorageBreakdown(this.manager) }
  cleanOrphanedAssets() { return cleanOrphanedAssets(this.manager) }
}
