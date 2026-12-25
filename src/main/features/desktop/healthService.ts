import { lstatSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { VaultHealthReport, VaultMaintenanceResult } from '../../../shared/contracts/desktop'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { liveLinks, pageLookup, syncDocumentLinks } from '../knowledge/linkRepo'

// Compare relative paths, never resolve a path supplied by a database row.
// Ignore symlinks, macOS metadata and incomplete attachment writes.
function orphanCount(root: string, registered: Set<string>) {
  const pending = ['assets']
  let unregistered = 0
  while (pending.length) {
    const relative = pending.pop()!
    const directory = join(root, relative)
    if (!lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) continue
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name.endsWith('.tmp')) continue
      const path = relative + '/' + entry.name
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile() && !registered.delete(path)) unregistered++
    }
  }
  // Also surface dangling records whose backing file has gone missing.
  return unregistered + registered.size
}

function databaseSize(manager: VaultManager) {
  return statSync(join(manager.vaultRoot, '.hjmnote', 'vault.db')).size
}

function integrityOk(db: Connection) {
  const results = db.all<{ integrity_check: string }>('PRAGMA integrity_check')
  return results.length === 1 && results[0]?.integrity_check === 'ok'
}

export function checkVaultHealth(manager: VaultManager): VaultHealthReport {
  const { db, vaultRoot } = manager
  const assets = db.all<{ path: string }>('SELECT rel_path AS path FROM assets WHERE deleted_at IS NULL')
  const counts = db.get<Pick<VaultHealthReport, 'documentCount' | 'blockCount' | 'linkCount'>>(`SELECT
    (SELECT count(*) FROM documents WHERE deleted_at IS NULL) AS documentCount,
    (SELECT count(*) FROM blocks b JOIN documents d ON d.id=b.doc_id
      WHERE b.deleted_at IS NULL AND d.deleted_at IS NULL) AS blockCount,
    (SELECT count(*) ${liveLinks}) AS linkCount`)!
  return {
    integrityOk: integrityOk(db), sqliteEngine: db.engine, ...counts, assetCount: assets.length,
    orphanedAssets: orphanCount(vaultRoot, new Set(assets.map(asset => asset.path))),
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
}
