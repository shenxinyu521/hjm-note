import { readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { AdminGcResult } from '../../../src/shared/contracts/sync.js'
import { transaction } from '../db/schema.js'

// Resolve references per owner across all vaults. Hashes also occur in nested,
// serialized editor JSON and in hjm-asset:// URLs, not just in "sha256" fields.
function dropUnreferenced(db: DatabaseSync): void {
  db.exec('CREATE TEMP TABLE live_assets (user_id TEXT, sha256 TEXT, PRIMARY KEY (user_id, sha256)) WITHOUT ROWID')
  const mark = db.prepare('INSERT OR IGNORE INTO live_assets VALUES (?, ?)')
  const rows = db.prepare('SELECT user_id, payload_json FROM sync_entities WHERE deleted_at IS NULL')
  for (const row of rows.iterate()) {
    for (const match of String(row.payload_json).matchAll(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g)) {
      mark.run(String(row.user_id), match[0])
    }
  }
  db.exec(`DELETE FROM user_assets WHERE NOT EXISTS (
      SELECT 1 FROM live_assets WHERE user_id = user_assets.user_id AND sha256 = user_assets.sha256);
    DROP TABLE live_assets;
    DELETE FROM blobs WHERE NOT EXISTS (SELECT 1 FROM user_assets WHERE sha256 = blobs.sha256);`)
}

export function collectBlobs(db: DatabaseSync, dataDir: string): AdminGcResult {
  // Commit the ownership changes before unlink. If interrupted, the next scan
  // can recover disk space without leaving a live DB reference to a deleted file.
  transaction(db, () => dropUnreferenced(db))
  const root = join(dataDir, 'blobs')
  const retained = db.prepare('SELECT 1 FROM blobs WHERE sha256 = ?')
  const result: AdminGcResult = { removedBlobs: 0, reclaimedBytes: 0 }
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^[0-9a-f]{2}$/.test(dir.name)) continue
    const folder = join(root, dir.name)
    for (const file of readdirSync(folder, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.startsWith(dir.name) || !/^[0-9a-f]{64}$/.test(file.name)) continue
      if (retained.get(file.name)) continue
      const path = join(folder, file.name)
      const bytes = statSync(path).size
      unlinkSync(path)
      result.removedBlobs++
      result.reclaimedBytes += bytes
    }
  }
  return result
}
