import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  DEFAULT_CLOUD_UPDATE_FEED_URL, DEFAULT_GITHUB_RELEASE_REPO, type UpdateReleaseSummary
} from '../../../src/shared/contracts/community.js'
import { validUpstream } from '../config.js'
import { ApiError } from '../middleware/http.js'
import { validFilename, validTag } from './manifest.js'

const defaultApi = 'https://api.github.com'
const assetHosts = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])
const releaseSchema = z.object({
  tag_name: z.string().refine(validTag),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
  name: z.string().nullish(),
  body: z.string().nullish(),
  published_at: z.string().nullish(),
  html_url: z.string().optional(),
  assets: z.array(z.unknown())
})
const assetSchema = z.object({
  name: z.string().refine(validFilename),
  size: z.int().nonnegative(),
  browser_download_url: z.string(),
  id: z.int().optional(),
  updated_at: z.string().optional()
})

export interface UpdateGovernanceOptions {
  repo?: string
  apiBase?: string
  token?: string
  feedUrl?: string
  cacheTtlMs?: number
}

export interface ReleaseAsset {
  tag: string
  name: string
  size: number
  url: string
  etag: string
  updatedAt: number | null
}

export type Release = Omit<UpdateReleaseSummary, 'assets'> & { assets: ReleaseAsset[] }

export class GitHubReleases {
  readonly repo: string
  readonly feedUrl: string
  readonly #token: string
  private readonly apiBase: string
  private readonly allowLocal: boolean

  constructor(private readonly fetchImpl: typeof fetch, options: UpdateGovernanceOptions) {
    this.repo = options.repo ?? process.env.UPDATE_GITHUB_REPO ?? DEFAULT_GITHUB_RELEASE_REPO
    this.apiBase = (options.apiBase ?? process.env.UPDATE_GITHUB_API_BASE ?? defaultApi).replace(/\/+$/, '')
    this.feedUrl = options.feedUrl ?? process.env.UPDATE_PUBLIC_FEED_URL ?? DEFAULT_CLOUD_UPDATE_FEED_URL
    this.#token = (options.token ?? process.env.UPDATE_GITHUB_TOKEN ?? '').trim()
    this.allowLocal = process.env.NODE_ENV === 'test' || this.apiBase !== defaultApi
    if (this.repo.length > 160 || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(this.repo) ||
        this.repo.split('/').some(part => part === '.' || part === '..')) throw new Error('更新仓库名无效')
    if (!this.apiBase || !validUpstream(this.apiBase)) throw new Error('更新 API 地址无效')
    if (!this.feedUrl || this.feedUrl.length > 500 || !validUpstream(this.feedUrl)) throw new Error('更新源地址无效')
  }

  private trusted(raw: string): boolean {
    if (/[\p{Cc}\s\\]/u.test(raw) || !URL.canParse(raw)) return false
    const url = new URL(raw)
    if (url.username || url.password) return false
    if (this.allowLocal && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) {
      return url.protocol === 'http:' || url.protocol === 'https:'
    }
    return url.protocol === 'https:' && assetHosts.has(url.host)
  }

  private parseRelease(item: unknown): Release | null {
    const parsed = releaseSchema.safeParse(item)
    if (!parsed.success || parsed.data.draft || parsed.data.prerelease) return null
    const { tag_name: tag, name, body, published_at, html_url } = parsed.data
    const assets: ReleaseAsset[] = []
    for (const raw of parsed.data.assets) {
      const asset = assetSchema.safeParse(raw)
      if (!asset.success || !this.trusted(asset.data.browser_download_url)) continue
      const { name, size, browser_download_url: url, id, updated_at } = asset.data
      const identity = JSON.stringify([tag, name, size, id, updated_at])
      const etag = '"' + createHash('sha256').update(identity).digest('hex') + '"'
      const timestamp = Date.parse(updated_at ?? '')
      assets.push({ tag, name, size, url, etag, updatedAt: Number.isFinite(timestamp) ? timestamp : null })
    }
    if (!assets.some(asset => asset.name === 'latest-mac.yml')) return null
    const htmlUrl = html_url && html_url.length <= 500 && this.trusted(html_url)
      ? html_url : `https://github.com/${this.repo}/releases/tag/${tag}`
    return {
      tag, version: tag.replace(/^v/, ''), htmlUrl, assets,
      name: (name || tag).replace(/\p{Cc}/gu, ' ').trim().slice(0, 200),
      notes: (body ?? '').replaceAll('\0', '').slice(0, 32_000),
      publishedAt: published_at && published_at.length <= 64 && !/\p{Cc}/u.test(published_at) ? published_at : null
    }
  }

  async list(): Promise<Release[]> {
    try {
      const headers = new Headers({ Accept: 'application/vnd.github+json' })
      if (this.#token) headers.set('Authorization', 'Bearer ' + this.#token)
      const response = await this.fetchImpl(`${this.apiBase}/repos/${this.repo}/releases?per_page=100`, {
        headers, redirect: 'error', signal: AbortSignal.timeout(15_000)
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error()
      }
      // A configured API proxy may accidentally echo the credential in release metadata.
      const data: unknown = JSON.parse(await response.text(), (_, value: unknown) =>
        this.#token && typeof value === 'string' ? value.replaceAll(this.#token, '[已隐藏]') : value)
      if (!Array.isArray(data)) throw new Error()
      const releases = data.map(item => this.parseRelease(item)).filter(release => release !== null)
      const published = (release: Release) => Date.parse(release.publishedAt ?? '') || 0
      return releases.sort((a, b) => published(b) - published(a)).slice(0, 10)
    } catch {
      // Never propagate upstream response text, request headers or fetch errors.
      throw new ApiError(502, '无法同步 GitHub 发布列表')
    }
  }

  async download(asset: ReleaseAsset): Promise<Response> {
    // GitHub normally redirects to a signed CDN URL. Check every hop, without the API token.
    const signal = AbortSignal.timeout(15 * 60_000)
    let url = asset.url
    for (let hop = 0; hop <= 5; hop++) {
      if (!this.trusted(url)) throw new ApiError(404, '未找到更新文件')
      const response = await this.fetchImpl(url, {
        headers: { 'Accept-Encoding': 'identity' }, redirect: 'manual', signal
      })
      if (response.status === 200 && response.body) return response
      await response.body?.cancel()
      if (response.status === 404) throw new ApiError(404, '未找到更新文件')
      const location = response.headers.get('location')
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) break
      if (!URL.canParse(location, url)) throw new ApiError(404, '更新文件地址无效')
      url = new URL(location, url).href
    }
    throw new ApiError(502, '无法下载更新文件')
  }
}
