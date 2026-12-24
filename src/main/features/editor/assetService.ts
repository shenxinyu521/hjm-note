import { createHash } from 'node:crypto'
import { linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  assetExtension, assetRecordSchema, saveAssetInputSchema, type AssetRecord, type SaveAssetInput
} from '../../../shared/contracts/editor'
import { uuidv7 } from '../../../shared/ids'
import type { VaultManager } from '../../vault/vaultManager'

const projection = `id, sha256, filename, mime_type AS mimeType, size_bytes AS sizeBytes,
  rel_path AS relPath, 'hjm-asset://' || id AS url, created_at AS createdAt`
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')

/** Never follow a symlink, even in a vault received from someone else. */
function directory(root: string, sha256: string, create: boolean) {
  let path = root
  for (const name of ['assets', sha256.slice(0, 2)]) {
    path = join(path, name)
    if (create && !lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return null
  }
  return path
}

export function resolveAssetFilePath(manager: VaultManager, assetId: string): {
  filePath: string; mimeType: string
} | null {
  const record = new AssetService(manager).get(assetId)
  if (!record || !directory(manager.vaultRoot, record.sha256, false)) return null
  const filePath = join(manager.vaultRoot, record.relPath)
  const file = lstatSync(filePath, { throwIfNoEntry: false })
  return file?.isFile() && file.size === record.sizeBytes ? { filePath, mimeType: record.mimeType } : null
}

export class AssetService {
  constructor(private readonly manager: VaultManager) {}

  get(assetId: string): AssetRecord | null {
    const row = this.manager.db.get(`SELECT ${projection} FROM assets WHERE id=? AND deleted_at IS NULL`, assetId)
    return assetRecordSchema.safeParse(row).data ?? null
  }

  list(): AssetRecord[] {
    return this.manager.db.all(`SELECT ${projection} FROM assets WHERE deleted_at IS NULL
      ORDER BY created_at DESC, id DESC`).map(row => assetRecordSchema.parse(row))
  }

  save(input: SaveAssetInput): AssetRecord {
    const { filename, mimeType, base64Data } = saveAssetInputSchema.parse(input)
    const bytes = Buffer.from(base64Data, 'base64')
    const sha256 = digest(bytes)
    const { db, vaultRoot } = this.manager
    let published: string | undefined
    try {
      return db.transaction(() => {
        const now = Date.now()
        const row = db.get<AssetRecord & { deletedAt: number | null }>(
          `SELECT ${projection}, deleted_at AS deletedAt FROM assets WHERE sha256=?`, sha256)
        const id = row?.id ?? uuidv7()
        const name = sha256 + '.' + assetExtension(filename, mimeType)
        const record = assetRecordSchema.parse({
          id, sha256, filename: row?.filename ?? filename, mimeType: row?.mimeType ?? mimeType,
          sizeBytes: bytes.length, relPath: row?.relPath ?? `assets/${sha256.slice(0, 2)}/${name}`,
          url: 'hjm-asset://' + id, createdAt: row?.createdAt ?? now
        })
        const folder = directory(vaultRoot, sha256, true)
        if (!folder) throw new Error('附件目录无效')
        const file = join(vaultRoot, record.relPath)
        const existing = lstatSync(file, { throwIfNoEntry: false })
        if (existing) {
          if (!existing.isFile() || existing.size !== bytes.length || digest(readFileSync(file)) !== sha256) {
            throw new Error('附件文件已损坏或路径无效')
          }
        } else {
          // Publish an entire file without ever replacing a pre-existing destination.
          const temp = join(folder, uuidv7() + '.tmp')
          try {
            writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
            linkSync(temp, file)
            published = file
          } finally {
            if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp)
          }
        }
        if (!row) {
          db.run(`INSERT INTO assets (id, sha256, filename, mime_type, size_bytes, rel_path, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, sha256, filename, mimeType, bytes.length, record.relPath, now, now)
        } else if (row.deletedAt !== null) {
          db.run('UPDATE assets SET deleted_at=NULL, updated_at=?, revision=revision+1 WHERE id=?', now, id)
        }
        return record
      })
    } catch (error) {
      if (published) unlinkSync(published)
      throw error
    }
  }
}
