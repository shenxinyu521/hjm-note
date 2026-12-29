import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CloudEnv, CloudServer, CreateCloudServer } from '../../server/src/types.js'
import {
  DEFAULT_CLOUD_UPDATE_FEED_URL, DEFAULT_GITHUB_RELEASE_REPO, adminClearUpdateCacheResultSchema,
  adminUpdatesStatusSchema, updatePolicySchema, type ClientVersionDistribution
} from '../../src/shared/contracts/community.js'

// As in the other cloud tests, the server implementation has its own composite TS boundary.
type Dependencies = Pick<CloudServer, 'db'> & { config: { dataDir: string }; now(): number; fetchImpl: typeof fetch }
type Gateway = { getClientVersions(): ClientVersionDistribution[] }
type Mount = (api: Hono<CloudEnv>, services: Dependencies, updates: Gateway) => void
type Options = { repo?: string; apiBase?: string; feedUrl?: string; token?: string; cacheTtlMs?: number }
const { createCloudServer } = await vi.importActual<{ createCloudServer: CreateCloudServer }>('../../server/src/app')
const { UpdateGovernanceService, publicUpdateRoutes, adminUpdateRoutes, rewriteLatestMacYaml } = await vi.importActual<{
  UpdateGovernanceService: new (services: Dependencies, options?: Options) => Gateway
  publicUpdateRoutes: Mount
  adminUpdateRoutes: Mount
  rewriteLatestMacYaml: (source: string, tag: string) => string
}>('../../server/src/updates/index')

const latest = 'v1.5.0'
const previous = '1.4.0'
const zip = (tag: string) => `HJM-NOTE-${tag.replace(/^v/, '')}-mac-universal.zip`
const contents = Buffer.from('0123456789中文更新包\x00\xff')
const manifest = (tag: string) => [
  `version: ${tag.replace(/^v/, '')}`, 'files:', `  - url: "${zip(tag)}"  # universal`,
  '    sha512: 0+/z==', `    size: ${contents.length}`, '  - url: update.dmg', '    sha512: dGhlcmU=',
  `path: '${zip(tag)}'`, 'sha512: 0+/z==', "releaseDate: '2026-12-28T16:00:00.000Z'",
  'releaseNotes: |', '  url: 示例不会被替换', ''
].join('\r\n')
const origin = (tag: string, name: string) => `https://github.com/${DEFAULT_GITHUB_RELEASE_REPO}/releases/download/${tag}/${name}`
const asset = (tag: string, name: string) => ({
  name, size: name === 'latest-mac.yml' ? Buffer.byteLength(manifest(tag)) : contents.length,
  browser_download_url: origin(tag, name), updated_at: '2026-12-28T16:00:00Z'
})
function release(tag: string, published = 1) {
  return {
    tag_name: tag, name: '发布 ' + tag, body: '变更日志', draft: false, prerelease: false,
    published_at: new Date(Date.UTC(2026, 11, published)).toISOString(),
    html_url: `https://github.com/${DEFAULT_GITHUB_RELEASE_REPO}/releases/tag/${tag}`,
    assets: ['latest-mac.yml', zip(tag), zip(tag) + '.blockmap', 'update.dmg'].map(name => asset(tag, name))
  }
}

let dir: string
let root: string
let time: number
let cloud: CloudServer
let services: Dependencies
let updates: Gateway
let app: Hono<CloudEnv>
let releases: ReturnType<typeof release>[]
const fetchImpl = vi.fn<typeof fetch>()
const email = 'updates@example.com'
const prefix = '/api/v1/updates'
const adminPath = '/api/v1/admin/updates'

function mount(options: Options = {}) {
  services = { db: cloud.db, config: { dataDir: dir }, now: () => time, fetchImpl }
  updates = new UpdateGovernanceService(services, options)
  const api = new Hono<CloudEnv>()
  publicUpdateRoutes(api, services, updates)
  const adminApi = new Hono<CloudEnv>()
  adminApi.use('*', async (c, next) => {
    if (c.req.header('authorization') !== 'Bearer admin') return c.json({ error: '需要管理员权限' }, 403)
    c.set('principal', { email, userId: 'admin', deviceId: 'mac', role: 'admin' })
    await next()
  })
  adminUpdateRoutes(adminApi, services, updates)
  api.route('/admin', adminApi)
  app = new Hono<CloudEnv>().route('/api/v1', api)
}

function start() {
  cloud?.close()
  cloud = createCloudServer({ env: { DATA_DIR: dir, JWT_SECRET: 'v15-test-only' }, now: () => time, fetchImpl })
  mount()
}

beforeEach(() => {
  for (const key of ['UPDATE_GITHUB_REPO', 'UPDATE_GITHUB_API_BASE', 'UPDATE_PUBLIC_FEED_URL', 'UPDATE_GITHUB_TOKEN']) {
    vi.stubEnv(key, undefined)
  }
  dir = mkdtempSync(join(tmpdir(), 'hjm-v15-updates-'))
  root = join(dir, 'updates-cache')
  time = Date.parse('2026-12-29T12:00:00Z')
  releases = [release(latest, 28), release(previous, 18), release('v1.3.0', 8)]
  fetchImpl.mockReset().mockImplementation(async input => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/releases')) return Response.json(releases)
    const tag = url.pathname.split('/').at(-2)!
    if (url.pathname.endsWith('/latest-mac.yml')) return new Response(manifest(tag))
    return new Response(new Uint8Array(contents))
  })
  start()
})

afterEach(() => {
  cloud.close()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const admin = (path = '', method = 'GET', body?: unknown) => app.request(adminPath + path, {
  method, headers: { authorization: 'Bearer admin', 'content-type': 'application/json' }, body: JSON.stringify(body)
})
const getManifest = () => app.request(prefix + '/latest-mac.yml')
const file = (tag = latest, name = zip(tag), range?: string, method = 'GET') =>
  app.request(`${prefix}/files/${tag}/${name}`, { method, headers: range ? { range } : {} })
const getBytes = async (response: Response) => Buffer.from(await response.arrayBuffer())
const calls = (url: string) => fetchImpl.mock.calls.filter(([input]) => String(input) === url)
async function status(patch?: unknown) {
  const response = await (patch ? admin('/policy', 'PATCH', patch) : admin())
  expect(response.status).toBe(200)
  return adminUpdatesStatusSchema.parse(await response.json())
}

describe('release sync and public manifest', () => {
  it('filters and sorts the latest ten stable releases, sharing a 10-minute snapshot until forced sync', async () => {
    releases.push(
      { ...release('v3.0.0', 31), draft: true }, { ...release('v2.0.0', 30), prerelease: true },
      { ...release('v1.9.0', 29), assets: [asset('v1.9.0', 'other.yml')] }, release('bad/tag', 31),
      ...Array.from({ length: 9 }, (_, i) => release('v1.0.' + i, i + 1))
    )
    releases.reverse()
    expect((await app.request(adminPath)).status).toBe(403)
    const [response, first] = await Promise.all([app.request(prefix + '/policy'), status()])
    expect(response.headers.get('cache-control')).toBe('no-store')
    const policy = updatePolicySchema.parse(await response.json())
    expect(policy).toMatchObject({ latestVersion: '1.5.0', paused: false, pinnedTag: null, syncedAt: time })
    expect(first).toMatchObject({ repo: DEFAULT_GITHUB_RELEASE_REPO, feedUrl: DEFAULT_CLOUD_UPDATE_FEED_URL, policy })
    expect(first.availableReleases).toHaveLength(10)
    expect(first.availableReleases.slice(0, 2).map(r => r.tag)).toEqual([latest, previous])
    expect(first.availableReleases.map(r => r.tag)).not.toContain('v1.0.0')
    expect(first.activeRelease).toEqual(first.availableReleases[0])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('https://api.github.com/repos/shenxinyu521/hjm-note/releases')
    releases = [release('v1.6.0')]
    time += 599_999
    expect((await status()).policy.latestVersion).toBe('1.5.0')
    time++
    expect((await status()).policy.latestVersion).toBe('1.6.0')
    releases = []
    const forced = await admin('/sync', 'POST')
    expect(adminUpdatesStatusSchema.parse(await forced.json())).toMatchObject({ activeRelease: null, availableReleases: [] })
    expect((await getManifest()).status).toBe(404)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('rewrites only filename scalars and keeps the original manifest on disk', async () => {
    const raw = manifest(latest)
    const expected = raw.replaceAll(zip(latest), `files/${latest}/${zip(latest)}`)
      .replace('url: update.dmg', `url: files/${latest}/update.dmg`)
    const response = await getManifest()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/yaml; charset=utf-8')
    expect(await response.text()).toBe(expected)
    expect(readFileSync(join(root, latest, 'latest-mac.yml'), 'utf8')).toBe(raw)
    expect(await (await getManifest()).text()).toBe(expected)
    expect(calls(origin(latest, 'latest-mac.yml'))).toHaveLength(1)
    for (const value of ['../evil.zip', String.raw`a\b.zip`, 'a..zip', '.secret.zip', 'https://bad.test/a.zip', '%2Ffoo.zip', 'x.exe']) {
      expect(() => rewriteLatestMacYaml(`files:\n  - url: ${value}`, latest)).toThrow()
      expect(() => rewriteLatestMacYaml(`path: '${value}'`, latest)).toThrow()
    }
    expect(() => rewriteLatestMacYaml('path: app.zip', '../tag')).toThrow()
    for (const unsafe of [
      'files: [{url: ../evil.zip}]', 'files:\n  - <<: {url: ../evil.zip}',
      'files:\n  - "u\\x72l": ../evil.zip', 'path: good.zip\n   /../../evil.zip',
      'files: # note: |\n  - url: ../evil.zip'
    ]) expect(() => rewriteLatestMacYaml(unsafe, latest)).toThrow()
  })

  it('sends the token only to the configured API, checks CDN redirects, and hides upstream failures', async () => {
    const token = 'github-test-credential'
    vi.stubEnv('UPDATE_GITHUB_TOKEN', token)
    vi.stubEnv('UPDATE_GITHUB_REPO', 'org/repo')
    vi.stubEnv('UPDATE_GITHUB_API_BASE', 'http://127.0.0.1:9200/')
    vi.stubEnv('UPDATE_PUBLIC_FEED_URL', 'https://updates.example/api/v1/updates')
    releases[0]!.body = '代理错误回显 Bearer ' + token
    mount()
    const result = await admin()
    const raw = await result.text()
    expect(raw).not.toContain(token)
    expect(raw).not.toContain('browser_download_url')
    expect(JSON.parse(raw)).toMatchObject({ repo: 'org/repo', feedUrl: 'https://updates.example/api/v1/updates' })
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(String(url)).toContain('http://127.0.0.1:9200/repos/org/repo/releases')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + token)
    expect(init?.redirect).toBe('error')
    fetchImpl.mockResolvedValueOnce(Response.redirect('https://release-assets.githubusercontent.com/package?signature=123'))
    expect(await getBytes(await file())).toEqual(contents)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    for (const [, request] of fetchImpl.mock.calls.slice(1)) {
      expect(request?.redirect).toBe('manual')
      expect(new Headers(request?.headers).has('authorization')).toBe(false)
      expect(new Headers(request?.headers).get('accept-encoding')).toBe('identity')
    }
    fetchImpl.mockRejectedValueOnce(new Error('Bearer ' + token))
    const failed = await admin('/sync', 'POST')
    expect(failed.status).toBe(502)
    expect(await failed.text()).not.toContain(token)
    expect((await status()).activeRelease?.tag).toBe(latest)
  })
})

describe('atomic asset cache', () => {
  it('publishes one complete file for ten simultaneous requests and reuses it after restart', async () => {
    await status()
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    fetchImpl.mockImplementationOnce(async () => {
      started.resolve()
      await finish.promise
      return new Response(new Uint8Array(contents))
    })
    const readers = Promise.all(Array.from({ length: 10 }, async () => getBytes(await file())))
    await started.promise
    try {
      expect(readdirSync(root)).toEqual([expect.stringMatching(/^\.tmp-/)])
      expect((await status()).cacheFilesCount).toBe(0)
    } finally {
      finish.resolve()
    }
    for (const payload of await readers) expect(payload).toEqual(contents)
    expect(readdirSync(root)).toEqual([latest])
    expect(readFileSync(join(root, latest, zip(latest)))).toEqual(contents)
    expect(await getBytes(await file())).toEqual(contents)
    start()
    expect(await getBytes(await file())).toEqual(contents)
    expect(calls(origin(latest, zip(latest)))).toHaveLength(1)
    const cached = await status()
    expect(cached).toMatchObject({ cacheFilesCount: 1, cacheBytes: contents.length })
    expect(cached.activeRelease?.assets.filter(a => a.cached)).toEqual([
      { name: zip(latest), size: contents.length, cached: true }
    ])
  })

  it('removes partial writes on error, retries and repairs a truncated cache entry', async () => {
    await status()
    const broken = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Uint8Array.of(1)) },
      pull(controller) { controller.error(new Error('interrupted')) }
    })
    for (const response of [new Response(broken), new Response('too short'), new Response(contents.toString().repeat(2))]) {
      fetchImpl.mockResolvedValueOnce(response)
      expect((await file()).status).toBe(502)
      expect(readdirSync(root)).toEqual([])
    }
    expect(await getBytes(await file())).toEqual(contents)
    writeFileSync(join(root, latest, zip(latest)), 'corrupt')
    expect(await getBytes(await file())).toEqual(contents)
    expect(calls(origin(latest, zip(latest)))).toHaveLength(5)
  })

  it('refreshes a republished asset of identical length and keeps the replacement across restarts', async () => {
    const first = await file()
    const etag = first.headers.get('etag')
    expect(await getBytes(first)).toEqual(contents)
    releases[0]!.assets.find(a => a.name === zip(latest))!.updated_at = '2026-12-29T06:00:00Z'
    const synced = adminUpdatesStatusSchema.parse(await (await admin('/sync', 'POST')).json())
    expect(synced.activeRelease?.assets.find(a => a.name === zip(latest))?.cached).toBe(false)
    const replacement = Buffer.from(contents).reverse()
    fetchImpl.mockResolvedValueOnce(new Response(new Uint8Array(replacement)))
    const updated = await file()
    expect(updated.headers.get('etag')).not.toBe(etag)
    expect(await getBytes(updated)).toEqual(replacement)
    start()
    expect(await getBytes(await file())).toEqual(replacement)
    expect(calls(origin(latest, zip(latest)))).toHaveLength(2)
  })

  it('evicts by directory mtime but reserves a slot for an older pinned release', async () => {
    const old = 'v1.3.0'
    await getBytes(await file(old))
    utimesSync(join(root, old), 1, 1)
    await getBytes(await file(previous))
    await getBytes(await file())
    expect(readdirSync(root).sort()).toEqual([previous, latest])
    await status({ pinnedTag: 'v' + previous })
    utimesSync(join(root, previous), 1, 1)
    await getBytes(await file(old))
    expect(readdirSync(root).sort()).toEqual([previous, old])
    expect((await status()).activeRelease?.tag).toBe(previous)
  })

  it('counts and clears files without following symlinks or breaking an open download', async () => {
    const reader = await file()
    await getBytes(await file(latest, zip(latest) + '.blockmap'))
    await (await getManifest()).text()
    const bytes = contents.length * 2 + Buffer.byteLength(manifest(latest))
    const outside = join(dir, 'unrelated')
    mkdirSync(outside)
    writeFileSync(join(outside, 'file.zip'), 'keep')
    symlinkSync(outside, join(root, 'symlink'))
    expect(await status()).toMatchObject({ cacheFilesCount: 3, cacheBytes: bytes })
    const clear = async () => adminClearUpdateCacheResultSchema.parse(await (await admin('/cache/clear', 'POST')).json())
    expect(await clear()).toEqual({ removedFiles: 3, reclaimedBytes: bytes })
    expect(readdirSync(root)).toEqual([])
    expect(await getBytes(reader)).toEqual(contents)
    expect(readFileSync(join(outside, 'file.zip'), 'utf8')).toBe('keep')
    expect(await clear()).toEqual({ removedFiles: 0, reclaimedBytes: 0 })
    expect(cloud.db.prepare('SELECT actor_email, action, detail FROM audit_logs ORDER BY rowid').get()).toMatchObject({
      actor_email: email, action: 'updates.cache_clear', detail: JSON.stringify({ removedFiles: 3, reclaimedBytes: bytes })
    })
  })
})

describe('byte serving', () => {
  it('serves binary GET and HEAD with stable ETags and inclusive, clamped, open and suffix ranges', async () => {
    const head = await file(latest, zip(latest), undefined, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()
    expect(head.headers.get('content-length')).toBe(String(contents.length))
    expect(head.headers.get('accept-ranges')).toBe('bytes')
    const etag = head.headers.get('etag')
    expect(etag).toBeTruthy()
    expect(calls(origin(latest, zip(latest)))).toHaveLength(0)
    const full = await file()
    expect(full.status).toBe(200)
    expect(full.headers.get('content-length')).toBe(String(contents.length))
    expect(await getBytes(full)).toEqual(contents)
    const last = contents.length - 1
    for (const [range, start, end] of [
      ['bytes=0-0', 0, 0], ['bytes=5-13', 5, 13], ['bytes=15-', 15, last],
      ['bytes=-7', last - 6, last], ['bytes=4-999', 4, last], ['bytes=-999', 0, last]
    ] as const) {
      const response = await file(latest, zip(latest), range)
      expect(response.status).toBe(206)
      expect(response.headers.get('etag')).toBe(etag)
      expect(response.headers.get('content-range')).toBe(`bytes ${start}-${end}/${contents.length}`)
      expect(response.headers.get('content-length')).toBe(String(end + 1 - start))
      expect(await getBytes(response)).toEqual(contents.subarray(start, end + 1))
    }
    const partialHead = await file(latest, zip(latest), 'bytes=2-4', 'HEAD')
    expect(partialHead.status).toBe(206)
    expect(partialHead.headers.get('content-length')).toBe('3')
    expect(partialHead.body).toBeNull()
    const stale = await app.request(`${prefix}/files/${latest}/${zip(latest)}`, {
      headers: { range: 'bytes=2-4', 'if-range': '"previous-etag"' }
    })
    expect(stale.status).toBe(200)
    expect(await getBytes(stale)).toEqual(contents)
    expect(calls(origin(latest, zip(latest)))).toHaveLength(1)
  })

  it('rejects invalid, overlapping and unsatisfiable requests without warming the cache', async () => {
    for (const range of ['bytes=999-1000', 'bytes=3-1', 'bytes=-0', 'bytes=-', 'bytes=1--2',
      'bytes=0-8,4-10', 'bytes=0-1,', 'items=0-1', 'bytes=-1.5', `bytes=${contents.length}-`]) {
      const response = await file(latest, zip(latest), range)
      expect(response.status, range).toBe(416)
      expect(response.headers.get('content-range')).toBe(`bytes */${contents.length}`)
      expect(response.headers.get('content-length')).toBe('0')
      expect(await response.text()).toBe('')
    }
    expect(calls(origin(latest, zip(latest)))).toHaveLength(0)
  })

  it('streams electron-updater multipart ranges with exact framing and Content-Length', async () => {
    const response = await file(latest, zip(latest), 'bytes=1-3, 10-15')
    expect(response.status).toBe(206)
    const type = response.headers.get('content-type')!
    expect(type).toMatch(/^multipart\/byteranges; boundary=/)
    const boundary = type.split('boundary=')[1]!
    const expected = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/zip\r\nContent-Range: bytes 1-3/${contents.length}\r\n\r\n`),
      contents.subarray(1, 4),
      Buffer.from(`\r\n--${boundary}\r\nContent-Type: application/zip\r\nContent-Range: bytes 10-15/${contents.length}\r\n\r\n`),
      contents.subarray(10, 16), Buffer.from(`\r\n--${boundary}--\r\n`)
    ])
    expect(response.headers.get('content-length')).toBe(String(expected.length))
    expect(await getBytes(response)).toEqual(expected)
  })
})

describe('origin and path boundaries', () => {
  it('rejects invalid repo settings, path traversal and unlisted files before contacting an asset host', async () => {
    for (const repo of ['../repo', 'org/.', 'org/sub/repo', 'org\\repo', 'org/repo?x', 'bad name/repo']) {
      expect(() => new UpdateGovernanceService(services, { repo })).toThrow()
    }
    for (const base of ['file:///etc', 'http://public.example', 'https://key@api.github.com']) {
      expect(() => new UpdateGovernanceService(services, { apiBase: base })).toThrow()
    }
    releases[0]!.assets.push(asset(latest, 'bad.exe'), asset(latest, 'x..y.zip'), asset(latest, '.hidden.zip'))
    for (const name of ['..%2Fsecret.zip', '%2Fetc%2Fpasswd.zip', 'dir%5Capp.zip', 'bad.exe', 'x..y.zip', '.hidden.zip']) {
      expect((await file(latest, name)).status, name).toBe(400)
    }
    for (const tag of ['v1.2', 'dev', '%20v1.5.0', '..%2Flatest']) {
      expect((await file(tag, 'app.zip')).status).toBe(400)
    }
    expect(fetchImpl).not.toHaveBeenCalled()
    expect((await file(latest, zip(previous))).status).toBe(404)
    expect((await file('v9.9.9')).status).toBe(404)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(readdirSync(root)).toEqual([])
  })

  it('checks synchronized membership and every redirect even for previously cached packages', async () => {
    await getBytes(await file())
    vi.stubEnv('NODE_ENV', 'production')
    mount()
    for (const [index, url] of [
      'https://github.com.evil.test/file', 'https://evil.test@github.com/file',
      'http://github.com/file', 'https://github.com:8888/file', 'file:///tmp/file',
      'http://127.0.0.1:8080/file', 'https://localhost/file', 'https://untrusted.example/file'
    ].entries()) {
      releases[0]!.assets.push({ ...asset(latest, `bad-${index}.zip`), browser_download_url: url })
    }
    releases[0]!.assets.find(item => item.name === zip(latest))!.browser_download_url = 'https://evil.test/zip'
    expect((await file()).status).toBe(404)
    for (let i = 0; i < 8; i++) expect((await file(latest, `bad-${i}.zip`)).status).toBe(404)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    fetchImpl.mockResolvedValueOnce(Response.redirect('https://objects.githubusercontent.com/allowed'))
      .mockResolvedValueOnce(Response.redirect('http://169.254.169.254/private'))
    expect((await file(latest, 'update.dmg')).status).toBe(404)
    expect(fetchImpl).toHaveBeenCalledTimes(5)
    expect(existsSync(join(root, latest, 'update.dmg'))).toBe(false)
    const local = 'http://127.0.0.1:8080/file'
    releases[0]!.assets.push({ ...asset(latest, 'local.zip'), browser_download_url: local })
    mount({ apiBase: 'http://localhost:9001' })
    expect(await getBytes(await file(latest, 'local.zip'))).toEqual(contents)
    expect(calls(local)).toHaveLength(1)
  })

  it('does not serve symlinked tags or files, or follow a replaced cache root when clearing', async () => {
    const outside = join(dir, 'outside')
    mkdirSync(outside)
    const target = join(outside, zip(latest))
    writeFileSync(target, contents)
    symlinkSync(outside, join(root, latest))
    expect((await file()).status).toBe(400)
    rmSync(join(root, latest))
    mkdirSync(join(root, latest))
    symlinkSync(target, join(root, latest, zip(latest)))
    expect((await file()).status).toBe(400)
    rmSync(root, { recursive: true })
    symlinkSync(outside, root)
    expect((await admin('/cache/clear', 'POST')).status).toBe(400)
    expect(readFileSync(target)).toEqual(contents)
    expect(calls(origin(latest, zip(latest)))).toHaveLength(0)
  })
})

describe('governance and telemetry', () => {
  it('validates and audits partial patches, persists across restart and resolves pins in either spelling', async () => {
    const { db } = cloud
    expect(db.prepare("PRAGMA table_list('update_governance')").get()?.strict).toBe(1)
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(5)
    for (const patch of [{ pinnedTag: 'main' }, { paused: 1 }, { minRequiredVersion: '1' },
      { customNotes: 'x'.repeat(16_001) }, { other: 'field' }]) {
      expect((await admin('/policy', 'PATCH', patch)).status).toBe(400)
    }
    expect(db.prepare('SELECT * FROM audit_logs').all()).toHaveLength(0)
    const patch = { paused: true, pinnedTag: 'v1.4.0', minRequiredVersion: '1.3.1', customNotes: '升级说明\n请及时更新' }
    expect((await status(patch)).policy).toMatchObject(patch)
    expect(db.prepare('SELECT actor_email, action, detail FROM audit_logs').get()).toEqual({
      actor_email: email, action: 'updates.policy', detail: 'paused, pinnedTag, minRequiredVersion, customNotes'
    })
    start()
    const callsBefore = fetchImpl.mock.calls.length
    const paused = await getManifest()
    expect(paused.status).toBe(404)
    expect(await paused.json()).toEqual({ error: '当前已暂停推送更新' })
    expect(fetchImpl).toHaveBeenCalledTimes(callsBefore)
    expect(updatePolicySchema.parse(await (await app.request(prefix + '/policy')).json())).toMatchObject(patch)
    const resumed = await status({ paused: false })
    expect(resumed.policy).toMatchObject({ ...patch, paused: false, latestVersion: previous })
    expect(resumed.activeRelease?.tag).toBe(previous)
    expect(await (await getManifest()).text()).toContain(`files/${previous}/${zip(previous)}`)
    expect(cloud.db.prepare('SELECT id, revision FROM update_governance').all()).toEqual([{ id: 1, revision: 3 }])
    expect((await status({ pinnedTag: '1.5.0' })).activeRelease?.tag).toBe(latest)
    expect((await status({ pinnedTag: 'v7.9.0' })).activeRelease).toBeNull()
    expect((await getManifest()).status).toBe(404)
    expect((await status({ pinnedTag: null, minRequiredVersion: null, customNotes: null })).policy)
      .toMatchObject({ pinnedTag: null, minRequiredVersion: null, customNotes: null, latestVersion: '1.5.0' })
  })

  it('applies a pause that arrives while a manifest download is in flight', async () => {
    await status()
    const started = Promise.withResolvers<void>()
    const response = Promise.withResolvers<Response>()
    fetchImpl.mockImplementationOnce(() => {
      started.resolve()
      return response.promise
    })
    const pending = getManifest()
    await started.promise
    await status({ paused: true })
    response.resolve(new Response(manifest(latest)))
    expect((await pending).status).toBe(404)
  })

  it('supports unmigrated devices and groups trimmed, unknown and active versions at the inclusive 7-day cutoff', async () => {
    const { db } = cloud
    db.exec('ALTER TABLE devices DROP COLUMN app_version')
    expect(updates.getClientVersions()).toEqual([])
    db.exec(`ALTER TABLE devices ADD COLUMN app_version TEXT;
      PRAGMA user_version = 5;
      INSERT INTO users (email, password_hash, display_name, role, storage_quota_bytes, ai_daily_quota, created_at, updated_at)
        VALUES ('device@example.com', 'test', 'Mac', 'user', 0, 0, 0, 0)`)
    mount()
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(5)
    const insert = db.prepare(`INSERT INTO devices (user_id, name, platform, refresh_token_hash, app_version,
      last_seen_at, revoked_at, created_at, updated_at) VALUES ((SELECT id FROM users LIMIT 1), 'Mac', 'darwin',
      uuidv7(), ?, ?, ?, 0, 0)`)
    const cutoff = time - 7 * 86_400_000
    insert.run(' 1.5.0 ', cutoff, null)
    insert.run('1.5.0', cutoff - 1, null)
    insert.run('1.5.0', time, null)
    insert.run('1.4.0', time, time)
    insert.run('1.3.0', cutoff - 1, null)
    insert.run(null, time, null)
    insert.run('   ', cutoff - 1, null)
    expect((await status()).clientVersions).toEqual([
      { version: '1.5.0', devices: 3, active7d: 2 },
      { version: '未知版本', devices: 2, active7d: 1 },
      { version: '1.3.0', devices: 1, active7d: 0 }
    ])
  })
})
