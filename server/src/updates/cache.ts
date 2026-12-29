import { randomUUIDv7 } from 'node:crypto'
import { constants, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { AdminClearUpdateCacheResult } from '../../../src/shared/contracts/community.js'
import { ApiError } from '../middleware/http.js'
import type { GitHubReleases, ReleaseAsset } from './github.js'
import { validFilename, validTag } from './manifest.js'

function directory(path: string): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw new ApiError(400, '更新缓存目录无效')
  return !!stat
}

export class UpdateCache {
  private readonly root: string
  private readonly pending = new Map<string, Promise<void>>()
  private readonly writing = new Set<string>()

  constructor(dataDir: string, private readonly github: GitHubReleases, private readonly activeTag: () => string | null) {
    this.root = join(dataDir, 'updates-cache')
    if (!directory(this.root)) mkdirSync(this.root, { recursive: true, mode: 0o700 })
  }

  private path({ tag, name }: ReleaseAsset): string {
    if (!validTag(tag) || !validFilename(name)) throw new ApiError(400, '更新文件路径无效')
    return join(this.root, tag, name)
  }

  isCached(asset: ReleaseAsset): boolean {
    const path = this.path(asset)
    if (!directory(this.root) || !directory(join(this.root, asset.tag))) return false
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) throw new ApiError(400, '更新缓存文件无效')
    return stat?.size === asset.size &&
      (asset.updatedAt === null || Math.abs(stat.mtimeMs - asset.updatedAt) < 1)
  }

  async open(asset: ReleaseAsset): Promise<number> {
    const path = this.path(asset)
    if (!this.isCached(asset)) {
      const pending = this.pending.get(path)
      if (pending) {
        await pending
        // Sync may have replaced the same tag/name while the earlier transfer was running.
        return this.open(asset)
      }
      const transfer = this.store(asset, path).finally(() => this.pending.delete(path))
      this.pending.set(path, transfer)
      await transfer
    }
    // Open before yielding control so pruning/clearing cannot interrupt an existing reader.
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  }

  private async store(asset: ReleaseAsset, path: string): Promise<void> {
    // Stage outside version directories so pruning never removes another download's temp file.
    const temp = join(this.root, '.tmp-' + randomUUIDv7())
    this.writing.add(temp)
    try {
      const file = await open(temp, 'wx', 0o600)
      try {
        const response = await this.github.download(asset)
        let bytes = 0
        for await (const chunk of response.body!) {
          bytes += chunk.byteLength
          if (bytes > asset.size) throw new ApiError(502, '更新文件大小不匹配')
          await file.writeFile(chunk)
        }
        if (bytes !== asset.size) throw new ApiError(502, '更新文件下载不完整')
        // Match same-size re-uploads across restarts without sidecar files. Directory mtime
        // still records local publication order for pruning.
        if (asset.updatedAt !== null) await file.utimes(new Date(), new Date(asset.updatedAt))
        await file.sync()
      } finally {
        await file.close()
      }
      const dir = join(this.root, asset.tag)
      if (!directory(dir)) mkdirSync(dir, { mode: 0o700 })
      renameSync(temp, path)
      this.prune(asset.tag)
    } catch (error) {
      if (error instanceof ApiError) throw error
      throw new ApiError(502, '无法缓存更新文件')
    } finally {
      this.writing.delete(temp)
      rmSync(temp, { force: true })
    }
  }

  private prune(writtenTag: string): void {
    const active = this.activeTag()
    const dirs = readdirSync(this.root, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && validTag(entry.name))
      .map(({ name }) => ({ name, mtime: lstatSync(join(this.root, name)).mtimeMs }))
    // Reserve one of the two slots for a pinned release, even when it has the oldest mtime.
    dirs.sort((a, b) => Number(b.name === active) - Number(a.name === active) ||
      b.mtime - a.mtime || Number(b.name === writtenTag) - Number(a.name === writtenTag))
    for (const dir of dirs.slice(2)) rmSync(join(this.root, dir.name), { recursive: true, force: true })
  }

  stats(): { cacheFilesCount: number; cacheBytes: number } {
    let cacheFilesCount = 0
    let cacheBytes = 0
    // Recursive readdir may descend through symlinks. Only visit actual child directories.
    const dirs = directory(this.root) ? [this.root] : []
    for (const dir of dirs) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) dirs.push(path)
        if (!entry.isFile() || this.writing.has(path)) continue
        cacheFilesCount++
        cacheBytes += lstatSync(path).size
      }
    }
    return { cacheFilesCount, cacheBytes }
  }

  clearCache(): AdminClearUpdateCacheResult {
    const { cacheFilesCount, cacheBytes } = this.stats()
    if (directory(this.root)) {
      for (const name of readdirSync(this.root)) {
        const path = join(this.root, name)
        if (!this.writing.has(path)) rmSync(path, { recursive: true, force: true })
      }
    }
    return { removedFiles: cacheFilesCount, reclaimedBytes: cacheBytes }
  }
}
