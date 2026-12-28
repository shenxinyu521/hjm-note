import { createHash, randomUUIDv7 } from 'node:crypto'
import { createReadStream, lstatSync, renameSync, type Stats } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { Hono } from 'hono'
import { assetCheckRequestSchema, sha256HexSchema, type AssetCheckResponse } from '../../../src/shared/contracts/sync.js'
import { authenticate, profile } from '../auth/accounts.js'
import { transaction } from '../db/schema.js'
import { ApiError, jsonBody, parse } from '../middleware/http.js'
import type { Services } from '../services.js'
import type { CloudEnv } from '../types.js'

function blobPath(dir: string, hash: string): string {
  return join(dir, 'blobs', hash.slice(0, 2), hash)
}

function onDisk(path: string, size: number): boolean {
  const stat: Stats | undefined = lstatSync(path, { throwIfNoEntry: false })
  return !!stat?.isFile() && stat.size === size
}

function safeFilename(raw: string | undefined, hash: string): string {
  if (!raw) return hash
  try {
    const name = decodeURIComponent(raw).trim()
    if (name && name.length <= 255 && !/[\0-\x1f\x7f/\\]/.test(name)) return name
  } catch {
    // An invalid optional name never becomes part of the storage path.
  }
  return hash
}

const tooLarge = () => new ApiError(413, '附件超过单文件大小上限')

async function receive(request: Request, temp: string, hash: string, maxSize: number): Promise<number> {
  const file = await open(temp, 'wx', 0o600)
  const digest = createHash('sha256')
  let size = 0
  try {
    if (request.body) {
      for await (const chunk of request.body) {
        size += chunk.byteLength
        if (size > maxSize) throw tooLarge()
        digest.update(chunk)
        await file.writeFile(chunk)
      }
    }
    if (digest.digest('hex') !== hash) throw new ApiError(400, '附件 SHA-256 与实际内容不符')
    await file.sync()
    return size
  } finally {
    await file.close()
  }
}

export function assetRoutes(api: Hono<CloudEnv>, s: Services): void {
  const { db, config, runtime, now } = s
  const owned = db.prepare(`SELECT a.filename, a.size_bytes, a.mime_type FROM user_assets a
    JOIN blobs b ON a.sha256 = b.sha256 WHERE a.user_id = ? AND a.sha256 = ?`)

  api.post('/assets/check', async c => {
    const { hashes } = await jsonBody(c, assetCheckRequestSchema)
    const { userId } = authenticate(c, s)
    const result: AssetCheckResponse = { existing: [], missing: [] }
    for (const hash of hashes) {
      const row = owned.get(userId, hash)
      const exists = row && onDisk(blobPath(config.dataDir, hash), Number(row.size_bytes))
      result[exists ? 'existing' : 'missing'].push(hash)
    }
    return c.json(result)
  })

  api.put('/assets/:sha256', async c => {
    const hash = parse(sha256HexSchema, c.req.param('sha256'))
    const maxSize = runtime.read().maxAssetSizeBytes
    if (Number(c.req.header('content-length')) > maxSize) throw tooLarge()
    const path = blobPath(config.dataDir, hash)
    const temp = join(dirname(path), '.upload-' + randomUUIDv7())
    const name = safeFilename(c.req.header('x-filename') ?? c.req.header('x-file-name'), hash)
    const mime = c.req.header('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    const type = mime && /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/.test(mime) ? mime : 'application/octet-stream'
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    try {
      const size = await receive(c.req.raw, temp, hash, maxSize)
      // The body may have taken minutes. Recheck the session, current limit and usage at commit.
      transaction(db, () => {
        const { userId } = authenticate(c, s)
        const time = now()
        if (size > runtime.read().maxAssetSizeBytes) throw tooLarge()
        const existing = owned.get(userId, hash)
        if (!existing) {
          const user = profile(db, userId, time)
          if (user.storageUsedBytes + size > user.storageQuotaBytes) {
            throw new ApiError(413, '账号存储配额不足，请清理附件或联系管理员')
          }
        }
        db.prepare(`INSERT INTO blobs (sha256, size_bytes, mime_type, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT(sha256) DO NOTHING`).run(hash, size, type, time, time)
        if (!existing) {
          db.prepare(`INSERT INTO user_assets (user_id, sha256, filename, size_bytes, mime_type, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(userId, hash, name, size, type, time, time)
        }
        // The verified file also repairs a damaged same-size copy. Only one
        // pathname per digest survives, irrespective of the number of owners.
        renameSync(temp, path)
      })
      return c.json({ ok: true, sha256: hash, sizeBytes: size })
    } finally {
      await rm(temp, { force: true })
    }
  })

  api.get('/assets/:sha256', c => {
    const hash = parse(sha256HexSchema, c.req.param('sha256'))
    const row = owned.get(c.get('principal').userId, hash)
    const path = blobPath(config.dataDir, hash)
    if (!row || !onDisk(path, Number(row.size_bytes))) throw new ApiError(404, '未找到该附件')
    const etag = `"${hash}"`
    c.header('ETag', etag)
    c.header('Cache-Control', 'private, max-age=31536000, immutable')
    c.header('Vary', 'Authorization')
    if (c.req.header('if-none-match') === etag) return c.body(null, 304)
    c.header('Content-Type', String(row.mime_type))
    c.header('Content-Length', String(row.size_bytes))
    c.header('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(String(row.filename)))
    c.header('Content-Security-Policy', "default-src 'none'; sandbox")
    return c.body(Readable.toWeb(createReadStream(path)))
  })
}
