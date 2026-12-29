import { closeSync, readFileSync } from 'node:fs'
import type {
  AdminClearUpdateCacheResult, AdminUpdateGovernancePatch, AdminUpdatesStatus, ClientVersionDistribution,
  UpdatePolicy, UpdateReleaseSummary
} from '../../../src/shared/contracts/community.js'
import { ApiError } from '../middleware/http.js'
import type { Services } from '../services.js'
import { UpdateCache } from './cache.js'
import { GitHubReleases, type Release, type UpdateGovernanceOptions } from './github.js'
import { rewriteLatestMacYaml, validFilename, validTag } from './manifest.js'
import { fileResponse } from './range.js'

export { rewriteLatestMacYaml } from './manifest.js'
export type { UpdateGovernanceOptions } from './github.js'

type Governance = Pick<UpdatePolicy, 'paused' | 'pinnedTag' | 'minRequiredVersion' | 'customNotes'>
type Dependencies = Pick<Services, 'db' | 'now' | 'fetchImpl'> & { config: Pick<Services['config'], 'dataDir'> }

export class UpdateGovernanceService {
  private readonly github: GitHubReleases
  private readonly cache: UpdateCache
  private readonly cacheTtlMs: number
  private releases: Release[] = []
  private syncedAt: number | null = null
  private refreshing?: Promise<void>

  constructor(private readonly services: Dependencies, options: UpdateGovernanceOptions = {}) {
    const { db, config, fetchImpl, now } = services
    this.github = new GitHubReleases(fetchImpl, options)
    this.cacheTtlMs = options.cacheTtlMs ?? 10 * 60_000
    this.cache = new UpdateCache(config.dataDir, this.github, () => this.selected(this.governance())?.tag ?? null)
    db.exec(`CREATE TABLE IF NOT EXISTS update_governance (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
      pinned_tag TEXT, min_required_version TEXT, custom_notes TEXT,
      updated_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
    ) STRICT`)
    db.prepare('INSERT INTO update_governance (id, updated_at) VALUES (1, ?) ON CONFLICT(id) DO NOTHING').run(now())
  }

  private governance(): Governance {
    const row = this.services.db.prepare(`SELECT paused, pinned_tag, min_required_version, custom_notes
      FROM update_governance WHERE id = 1`).get()!
    return {
      paused: Boolean(row.paused), pinnedTag: row.pinned_tag as string | null,
      minRequiredVersion: row.min_required_version as string | null, customNotes: row.custom_notes as string | null
    }
  }

  patchPolicy(patch: AdminUpdateGovernancePatch): void {
    const next = { ...this.governance(), ...patch }
    this.services.db.prepare(`UPDATE update_governance SET paused = ?, pinned_tag = ?, min_required_version = ?,
      custom_notes = ?, updated_at = ?, revision = revision + 1 WHERE id = 1`)
      .run(Number(next.paused), next.pinnedTag, next.minRequiredVersion, next.customNotes, this.services.now())
  }

  getClientVersions(): ClientVersionDistribution[] {
    const { db, now } = this.services
    const columns = db.prepare('PRAGMA table_info(devices)').all().map(row => row.name)
    if (!columns.includes('app_version')) return []
    return db.prepare(`SELECT COALESCE(NULLIF(TRIM(app_version), ''), '未知版本') AS version,
      COUNT(*) AS devices, COUNT(*) FILTER (WHERE last_seen_at >= ?) AS active7d
      FROM devices WHERE revoked_at IS NULL ${columns.includes('deleted_at') ? 'AND deleted_at IS NULL' : ''}
      GROUP BY 1 ORDER BY devices DESC, active7d DESC, version`)
      .all(now() - 7 * 86_400_000)
      .map(row => ({ version: String(row.version), devices: Number(row.devices), active7d: Number(row.active7d) }))
  }

  private async refresh(force = false): Promise<void> {
    if (!force && this.syncedAt !== null && this.services.now() - this.syncedAt < this.cacheTtlMs) return
    this.refreshing ??= this.github.list().then(releases => {
      this.releases = releases
      this.syncedAt = this.services.now()
    }).finally(() => { this.refreshing = undefined })
    try {
      await this.refreshing
    } catch (error) {
      // A transient outage must not discard the last good snapshot or block local policy changes.
      if (force) throw error
    }
  }

  private selected({ pinnedTag }: Governance): Release | undefined {
    if (!pinnedTag) return this.releases[0]
    return this.releases.find(release => release.tag === pinnedTag) ??
      this.releases.find(release => release.version === pinnedTag.replace(/^v/, ''))
  }

  private policy(): UpdatePolicy {
    const settings = this.governance()
    const active = this.selected(settings)
    return {
      ...settings, latestVersion: active?.version ?? null, releaseUrl: active?.htmlUrl ?? null,
      publishedAt: active?.publishedAt ?? null, syncedAt: this.syncedAt
    }
  }

  async getPolicy(): Promise<UpdatePolicy> {
    await this.refresh()
    return this.policy()
  }

  async getStatus(force = false): Promise<AdminUpdatesStatus> {
    await this.refresh(force)
    const policy = this.policy()
    const active = this.selected(policy)
    const availableReleases = this.releases.map(({ assets, ...release }): UpdateReleaseSummary => ({
      ...release, assets: assets.map(asset => ({
        name: asset.name, size: asset.size, cached: this.cache.isCached(asset)
      }))
    }))
    return {
      repo: this.github.repo, feedUrl: this.github.feedUrl, policy, availableReleases,
      activeRelease: availableReleases.find(release => release.tag === active?.tag) ?? null,
      ...this.cache.stats(), clientVersions: this.getClientVersions()
    }
  }

  syncNow(): Promise<AdminUpdatesStatus> {
    return this.getStatus(true)
  }

  private requireActive(): Release {
    const settings = this.governance()
    if (settings.paused) throw new ApiError(404, '当前已暂停推送更新')
    if (this.syncedAt === null) throw new ApiError(502, '无法同步 GitHub 发布列表')
    const release = this.selected(settings)
    if (!release) throw new ApiError(404, '未找到可用的更新版本')
    return release
  }

  async latestMacYaml(): Promise<string> {
    if (!this.governance().paused) await this.refresh()
    const release = this.requireActive()
    const manifest = release.assets.find(asset => asset.name === 'latest-mac.yml')!
    if (manifest.size > 1024 * 1024) throw new ApiError(502, '更新清单过大')
    const fd = await this.cache.open(manifest)
    try {
      // A pause or rollback may have happened while waiting for the origin.
      if (this.requireActive().tag !== release.tag) throw new ApiError(404, '更新版本已切换')
      return rewriteLatestMacYaml(readFileSync(fd, 'utf8'), release.tag)
    } finally {
      closeSync(fd)
    }
  }

  async download(tag: string, filename: string, request: Request): Promise<Response> {
    if (!validTag(tag) || !validFilename(filename)) throw new ApiError(400, '更新文件路径无效')
    await this.refresh()
    if (this.syncedAt === null) throw new ApiError(502, '无法同步 GitHub 发布列表')
    const release = this.releases.find(item => item.tag === tag)
    const asset = release?.assets.find(item => item.name === filename)
    if (!asset) throw new ApiError(404, '未找到更新文件')
    return fileResponse(request, asset, this.cache)
  }

  clearCache(): AdminClearUpdateCacheResult {
    return this.cache.clearCache()
  }
}
