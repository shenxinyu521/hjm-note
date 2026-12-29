import { EventEmitter, once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommunityService, createCommunityHandlers } from '../../src/main/features/community'
import { createDesktopHandlers, installDesktopRuntime } from '../../src/main/features/desktop'
import { compareSemver, UpdateService, type UpdateDriver } from '../../src/main/features/desktop/updateService'
import { VaultManager } from '../../src/main/vault/vaultManager'
import {
  communityArgValidators, DEFAULT_CLOUD_UPDATE_FEED_URL, MAX_FEEDBACK_IMAGE_BYTES,
  type CommunityChannel, type CreateFeedbackInput, type FeedbackTicket, type NotificationInboxResponse,
  type PickedFeedbackImage, type UpdatePolicy, type UpdateSourceMode
} from '../../src/shared/contracts/community'
import { updateStateSchema, type UpdateState } from '../../src/shared/contracts/desktop'
import { uuidv7 } from '../../src/shared/ids'
import { appEvents, type HjmNoteApi } from '../../src/shared/ipc'

const appVersion = '1.5.0'
const showOpenDialog = vi.fn<() => Promise<{ canceled: boolean; filePaths: string[] }>>()
const native = {
  app: Object.assign(new EventEmitter(), { isPackaged: false, getVersion: () => appVersion }),
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showOpenDialog }
}
vi.mock('../../src/main/features/desktop/electron', () => ({ electron: () => native }))

afterEach(() => {
  vi.restoreAllMocks()
  showOpenDialog.mockReset()
})

class Driver extends EventEmitter implements UpdateDriver {
  autoDownload = true
  autoInstallOnAppQuit = false
  requestHeaders: Record<string, string> = { Accept: 'application/octet-stream' }
  setFeedURL = vi.fn<NonNullable<UpdateDriver['setFeedURL']>>()
  checkForUpdates = vi.fn(async () => {
    this.emit('checking-for-update')
    this.emit('update-available', { version: '1.6.0', releaseNotes: '<p>上游公告</p>' })
  })
  downloadUpdate = vi.fn(async () => { this.emit('update-downloaded', { version: '1.6.0' }) })
  quitAndInstall = vi.fn()
}

const policy: UpdatePolicy = {
  paused: false, latestVersion: '1.6.0', pinnedTag: null, minRequiredVersion: 'v1.5.1', customNotes: '请升级到最新版本',
  releaseUrl: null, publishedAt: null, syncedAt: 1
}
const packaged = { currentVersion: appVersion, isPackaged: true, feedConfigured: true }
const github = { provider: 'github', owner: 'shenxinyu521', repo: 'hjm-note' }

describe('desktop update sources', () => {
  it.each([
    ['v1.5.0', '1.5.0', 0], ['2.0.0', 'v1.99.99', 1], ['1.9.12', '1.10.0', -1],
    ['v1.5.12', '1.5.9', 1], ['1.5.0-rc.2', '1.5.0-rc.11', -1], ['1.5.0', '1.5.0-beta', 1],
    ['1.5.0-alpha', '1.5.0-alpha.1', -1], ['1.0.0-1', '1.0.0-rc', -1],
    ['1.0.9007199254740993', '1.0.9007199254740992', 1],
    ['', '1.0.0', 0], ['bad', '1.2.3', 0], ['1.5', '1.5.1', 0], ['1.5.1', 'v2.0.x', 0]
  ] as const)('compares %s with %s without enforcing malformed versions', (a, b, order) => {
    expect(compareSemver(a, b)).toBe(order)
    expect(compareSemver(b, a)).toBe(order === 0 ? 0 : -order)
  })

  it('keeps the signed and notarized macOS configuration on the default cloud feed', () => {
    const yaml = readFileSync('src/main/features/desktop/electron-builder.yml', 'utf8')
    expect(yaml).toContain('publish:\n  - provider: generic\n    url: ' + DEFAULT_CLOUD_UPDATE_FEED_URL + '\n')
    expect(yaml).toContain('forceCodeSigning: true')
    expect(yaml).toContain('notarize: true')
    expect(yaml).toContain('hardenedRuntime: true')
  })

  it('applies the selected provider before checks and isolates policy fields from GitHub releases', async () => {
    const driver = new Driver()
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(policy))
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const changes: UpdateState[] = []
    let source: UpdateSourceMode = 'cloud'
    const updates = new UpdateService({
      ...packaged, driver, fetchImpl, getUpdateSource: () => source,
      onStateChange: state => changes.push(updateStateSchema.parse(state))
    })
    expect(driver.setFeedURL).toHaveBeenCalledExactlyOnceWith({ provider: 'generic', url: DEFAULT_CLOUD_UPDATE_FEED_URL })
    expect(driver.requestHeaders).toEqual({ Accept: 'application/octet-stream', 'X-HJM-App-Version': appVersion })
    expect(await updates.checkForUpdates()).toMatchObject({
      status: 'available', updateSource: 'cloud', minRequiredVersion: 'v1.5.1', mandatory: true,
      customNotes: policy.customNotes, releaseNotes: policy.customNotes
    })
    expect(timeout).toHaveBeenCalledWith(5000)
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(DEFAULT_CLOUD_UPDATE_FEED_URL + '/policy', expect.objectContaining({
      headers: { 'X-HJM-App-Version': appVersion }, signal: expect.any(AbortSignal), redirect: 'error'
    }))
    expect(driver.setFeedURL).toHaveBeenCalledTimes(2)
    source = 'github'
    updates.syncPreferences()
    expect(driver.setFeedURL).toHaveBeenLastCalledWith(github)
    expect(changes.at(-1)).toMatchObject({ updateSource: 'github', status: 'idle', mandatory: false })
    expect(updates.getState().customNotes).toBeUndefined()
    expect(updates.getState().minRequiredVersion).toBeUndefined()
    await updates.downloadUpdate()
    expect(driver.downloadUpdate).not.toHaveBeenCalled()
    expect(await updates.checkForUpdates()).toMatchObject({ updateSource: 'github', releaseNotes: '上游公告' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    source = 'cloud'
    fetchImpl.mockResolvedValueOnce(Response.json({ ...policy, minRequiredVersion: 'v1.5.0' }))
    expect(await updates.checkForUpdates()).toMatchObject({ updateSource: 'cloud', mandatory: false })
    expect((await updates.downloadUpdate()).releaseNotes).toBe(policy.customNotes)
    source = 'github'
    updates.syncPreferences()
    expect(updates.getState()).toMatchObject({ status: 'downloaded', releaseNotes: '上游公告' })
    updates.dispose()
  })

  it('checks the manifest in parallel, tolerating bad, absent and unreachable policy responses', async () => {
    const driver = new Driver()
    const url = 'https://cloud.example.test/updates'
    const pending = Promise.withResolvers<Response>()
    const fetchImpl = vi.fn<typeof fetch>().mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(Response.json({ ...policy, minRequiredVersion: 'bad' }))
      .mockResolvedValueOnce(Response.json(policy, { status: 503 }))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(Response.json({ ...policy, minRequiredVersion: null, customNotes: null }))
    const updates = new UpdateService({ ...packaged, driver, fetchImpl, getCloudFeedUrl: () => url + '/' })
    const first = updates.checkForUpdates()
    expect(driver.setFeedURL).toHaveBeenLastCalledWith({ provider: 'generic', url })
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(url + '/policy')
    expect(updates.getState().status).toBe('available')
    pending.resolve(Response.json(policy))
    expect((await first).mandatory).toBe(true)
    for (let i = 0; i < 4; i++) {
      const state = await updates.checkForUpdates()
      expect(state).toMatchObject({ status: 'available', releaseNotes: '上游公告', mandatory: false })
      expect(state.minRequiredVersion).toBeUndefined()
      expect(state.customNotes).toBeUndefined()
    }
    updates.dispose()
  })

  it('clears the previous policy immediately and bounds even a transport which ignores cancellation', async () => {
    const driver = new Driver()
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(policy))
      .mockImplementationOnce(() => new Promise<Response>(() => {}))
    const updates = new UpdateService({ ...packaged, driver, fetchImpl })
    expect((await updates.checkForUpdates()).mandatory).toBe(true)
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    const checking = updates.checkForUpdates()
    expect(updates.getState()).toMatchObject({ status: 'available', releaseNotes: '上游公告', mandatory: false })
    expect(timeout).toHaveBeenCalledWith(5000)
    deadline.abort()
    expect(await checking).toMatchObject({ status: 'available', mandatory: false })
    updates.dispose()
  })

  it('keeps a failed automatic check quiet when the driver both emits and rejects', async () => {
    const driver = new Driver()
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(policy))
    driver.checkForUpdates.mockImplementationOnce(async () => {
      const error = new Error('network')
      driver.emit('error', error)
      throw error
    })
    const updates = new UpdateService({ ...packaged, driver, fetchImpl })
    const state = await updates.checkForUpdates({ silent: true })
    expect(state.status).toBe('idle')
    expect(state.errorMessage).toBeUndefined()
    expect(state.mandatory).toBe(false)
    expect((await updates.checkForUpdates()).status).toBe('available')
    updates.dispose()
  })

  it('ignores a late manifest and policy after a preference switch, then checks the new feed', async () => {
    const driver = new Driver()
    const wait = Promise.withResolvers<void>()
    driver.checkForUpdates.mockImplementationOnce(async () => {
      await wait.promise
      driver.emit('update-available', { version: '9.9.9' })
    })
    let source: UpdateSourceMode = 'cloud'
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(policy))
    const changes: UpdateState[] = []
    const updates = new UpdateService({
      ...packaged, driver, fetchImpl, getUpdateSource: () => source, onStateChange: state => changes.push(state)
    })
    const first = updates.checkForUpdates()
    source = 'github'
    updates.syncPreferences()
    expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    const next = updates.checkForUpdates()
    wait.resolve()
    await first
    expect(await next).toMatchObject({ updateSource: 'github', availableVersion: '1.6.0', mandatory: false })
    expect(changes.some(state => state.availableVersion === '9.9.9' || state.customNotes)).toBe(false)
    expect(driver.checkForUpdates).toHaveBeenCalledTimes(2)
    updates.dispose()
  })

  it('broadcasts persisted source and automatic-check changes when editing or switching vaults', () => {
    const root = mkdtempSync(join(tmpdir(), 'hjm-update-source-'))
    const manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
    const onUpdateStateChange = vi.fn<(state: UpdateState) => void>()
    try {
      manager.initialize()
      const fallback = createDesktopHandlers(manager)
      fallback['desktop:updatePreferences']({ updateSource: 'github' })
      expect(fallback['desktop:getUpdateState']().updateSource).toBe('github')
      const runtime = installDesktopRuntime(manager, { disableAutoUpdateCheck: true, disableGlobalShortcuts: true, onUpdateStateChange })
      try {
        expect(runtime.updates.getState().updateSource).toBe('github')
        runtime.handlers['desktop:updatePreferences']({ updateSource: 'cloud', autoCheckUpdates: false })
        expect(onUpdateStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ updateSource: 'cloud', autoCheckEnabled: false }))
        runtime.handlers['desktop:updatePreferences']({ updateSource: 'github' })
        expect(onUpdateStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ updateSource: 'github', autoCheckEnabled: false }))
        manager.createVault(join(root, 'other'))
        runtime.syncVault()
        expect(fallback['desktop:getUpdateState']().updateSource).toBe('cloud')
        expect(onUpdateStateChange).toHaveBeenLastCalledWith(expect.objectContaining({ updateSource: 'cloud', autoCheckEnabled: true }))
      } finally { runtime.dispose() }
    } finally {
      manager.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

const auth = { serverUrl: 'https://cloud.example.test/base/', accessToken: 'private-access-token' }
const signIn = async () => auth
const diagnostics = { appVersion, platform: 'darwin', osRelease: '25.0.0', arch: 'arm64' }
const input: CreateFeedbackInput = { category: 'bug', title: '空白页面', description: '打开更新面板后只显示空白页面。' }
const ticket: FeedbackTicket = {
  ...input, id: uuidv7(), userId: uuidv7(), status: 'open', attachments: [], clientVersion: appVersion,
  osInfo: null, adminReply: null, repliedAt: null, createdAt: 1, updatedAt: 1
}
const id = uuidv7()
const inbox: NotificationInboxResponse = {
  items: [{
    id, scope: 'user', kind: 'feedback_reply', title: '已回复', body: '请查看回复',
    actionType: 'open_feedback', actionPayload: ticket.id, read: false, readAt: null, createdAt: 1, expiresAt: null
  }],
  unreadCount: 1
}
const png = Buffer.from('89504e470d0a1a0a', 'hex')
const image: PickedFeedbackImage = {
  filename: '截图.png', mimeType: 'image/png', dataBase64: png.toString('base64'), sizeBytes: png.length
}

describe('community service', () => {
  it('keeps the signed-out inbox, read operations and history local, with explicit sign-in only for submission', async () => {
    const pickImages = vi.fn(async () => [image])
    const fetchImpl = vi.fn<typeof fetch>()
    const service = new CommunityService({ ...diagnostics, getCloudAuth: async () => null, fetchImpl, pickImages })
    expect(await service.listNotifications()).toEqual({ items: [], unreadCount: 0 })
    expect(await service.markNotificationRead(id)).toEqual({ ok: true })
    expect(await service.markAllNotificationsRead()).toEqual({ ok: true, markedCount: 0 })
    expect(await service.listMyFeedback()).toEqual({ items: [] })
    expect(await service.getFeedbackAttachmentDataUrl(id)).toBeNull()
    await expect(service.submitFeedback(input)).rejects.toThrow('请先登录 HJM·Cloud 账号后再提交问题反馈')
    expect(service.getDiagnostics()).toEqual(diagnostics)
    expect(await service.pickFeedbackImages()).toEqual([image])
    expect(pickImages).toHaveBeenCalledOnce()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('authenticates each route for the current session and sends only local, opted-in diagnostics', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...inbox, token: 'not-for-ipc' }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ ok: true, markedCount: 1 }))
      .mockResolvedValueOnce(Response.json({ items: [ticket] }))
      .mockResolvedValueOnce(Response.json(ticket))
      .mockResolvedValueOnce(Response.json(ticket))
      .mockResolvedValueOnce(new Response(png, { headers: { 'Content-Type': 'image/PNG; charset=binary' } }))
    const getCloudAuth = vi.fn(signIn)
    const service = new CommunityService({ ...diagnostics, getCloudAuth, fetchImpl })
    expect(await service.listNotifications()).toEqual(inbox)
    expect(await service.markNotificationRead(id)).toEqual({ ok: true })
    expect(await service.markAllNotificationsRead()).toEqual({ ok: true, markedCount: 1 })
    expect(await service.listMyFeedback()).toEqual({ items: [ticket] })
    const spoofed = { appVersion: 'other', platform: '/Users/secret/vault' }
    const attachments = [{ filename: image.filename, mimeType: image.mimeType, dataBase64: image.dataBase64 }]
    expect(await service.submitFeedback({ ...input, attachments, diagnostics: spoofed })).toEqual(ticket)
    await service.submitFeedback({ ...input, includeDiagnostics: false, diagnostics: spoofed })
    expect(await service.getFeedbackAttachmentDataUrl(id)).toBe('data:image/png;base64,' + image.dataBase64)
    const requests = [
      ['GET', 'notifications'], ['POST', 'notifications/' + id + '/read'], ['POST', 'notifications/read-all'],
      ['GET', 'feedback/mine'], ['POST', 'feedback'], ['POST', 'feedback'], ['GET', 'feedback/attachments/' + id]
    ]
    expect(getCloudAuth).toHaveBeenCalledTimes(requests.length)
    expect(fetchImpl).toHaveBeenCalledTimes(requests.length)
    for (const [index, [method, path]] of requests.entries()) {
      const [url, init] = fetchImpl.mock.calls[index]!
      expect(url).toBe(auth.serverUrl + 'api/v1/' + path)
      expect(init).toMatchObject({ method, redirect: 'error', credentials: 'omit', signal: expect.any(AbortSignal) })
      const headers = new Headers(init?.headers)
      expect(headers.get('Authorization')).toBe('Bearer ' + auth.accessToken)
      expect(headers.get('X-HJM-App-Version')).toBe(appVersion)
      expect(timeout).toHaveBeenCalledWith(15_000)
    }
    const submitted = fetchImpl.mock.calls[4]![1]!
    expect(new Headers(submitted.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(submitted.body))).toEqual({ ...input, attachments, diagnostics })
    expect(JSON.parse(String(fetchImpl.mock.calls[5]![1]?.body))).toEqual({ ...input, includeDiagnostics: false })
  })

  it.each([[401, '重新登录'], [429, '频繁'], [500, '暂不可用'], [503, '暂不可用']] as const)(
    'translates HTTP %d without forwarding server details', async (status, message) => {
      const service = new CommunityService({
        appVersion, getCloudAuth: signIn, fetchImpl: async () => Response.json({ error: auth.accessToken }, { status })
      })
      await expect(service.listNotifications()).rejects.toThrow(message)
      await expect(service.getFeedbackAttachmentDataUrl(id)).rejects.not.toThrow(auth.accessToken)
    }
  )

  it('does not follow a real redirect with the signed-in session', async () => {
    const paths: string[] = []
    const server = createServer((request, response) => {
      paths.push(request.url ?? '')
      if (request.url === '/api/v1/notifications') {
        response.writeHead(307, { Location: '/unexpected' }).end()
      } else {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(inbox))
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing loopback address')
      const service = new CommunityService({
        appVersion, getCloudAuth: async () => ({ ...auth, serverUrl: 'http://127.0.0.1:' + address.port })
      })
      await expect(service.listNotifications()).rejects.toThrow('无法连接')
      expect(paths).toEqual(['/api/v1/notifications'])
    } finally {
      await server[Symbol.asyncDispose]()
    }
  })

  it('rejects malformed server payloads and never forwards transport secrets', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error(auth.accessToken))
      .mockResolvedValueOnce(Response.json({ items: [], unreadCount: -1 }))
      .mockResolvedValueOnce(Response.json({ ok: true, markedCount: -1 }))
      .mockResolvedValueOnce(Response.json({ items: [{}] }))
      .mockResolvedValueOnce(Response.json({ ...ticket, status: 'bad' }))
    const service = new CommunityService({ appVersion, getCloudAuth: signIn, fetchImpl })
    await expect(service.listNotifications()).rejects.toThrow('无法连接')
    await expect(service.listNotifications()).rejects.toThrow('响应格式')
    await expect(service.markAllNotificationsRead()).rejects.toThrow('响应格式')
    await expect(service.listMyFeedback()).rejects.toThrow('响应格式')
    await expect(service.submitFeedback(input)).rejects.toThrow('响应格式')
    const unsafe = new CommunityService({
      appVersion, getCloudAuth: async () => ({ ...auth, serverUrl: 'http://untrusted.example.test' }), fetchImpl
    })
    await expect(unsafe.listNotifications()).rejects.toThrow('服务器地址')
    expect(fetchImpl).toHaveBeenCalledTimes(5)
  })

  it('rejects forged uploads, excess screenshots and paths before sending a request', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const service = new CommunityService({ appVersion, getCloudAuth: signIn, fetchImpl })
    const upload = { filename: '图片.png', mimeType: image.mimeType, dataBase64: image.dataBase64 }
    for (const attachments of [
      [{ ...upload, dataBase64: 'bm90LXBuZw==' }], [{ ...upload, filename: '../private.png' }],
      [upload, upload, upload, upload]
    ]) {
      await expect(service.submitFeedback({ ...input, attachments })).rejects.toThrow('截图')
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('enforces allowed media, declared length and streamed length before returning an attachment', async () => {
    const limit = 6 * 1024 * 1024
    const headers = { 'Content-Type': 'image/png' }
    const cancelled = vi.fn()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(limit))
        controller.enqueue(new Uint8Array(1))
      },
      cancel: cancelled
    })
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('<svg/>', { headers: { 'Content-Type': 'image/svg+xml' } }))
      .mockResolvedValueOnce(new Response(png, { headers: { ...headers, 'Content-Length': String(limit + 1) } }))
      .mockResolvedValueOnce(new Response(stream, { headers: { ...headers, 'Content-Length': '4' } }))
      .mockResolvedValueOnce(new Response(null, { headers }))
    const service = new CommunityService({ appVersion, getCloudAuth: signIn, fetchImpl })
    await expect(service.getFeedbackAttachmentDataUrl(id)).rejects.toThrow('格式')
    await expect(service.getFeedbackAttachmentDataUrl(id)).rejects.toThrow('6 MB')
    await expect(service.getFeedbackAttachmentDataUrl(id)).rejects.toThrow('6 MB')
    expect(cancelled).toHaveBeenCalledOnce()
    await expect(service.getFeedbackAttachmentDataUrl(id)).rejects.toThrow('为空')
  })
})

describe('native screenshot selection', () => {
  const service = new CommunityService({ appVersion, getCloudAuth: signIn })

  it('recognizes real PNG, JPEG and WebP signatures and returns only filenames', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hjm-images-'))
    try {
      const files = [image.filename, '照片.JPG', '预览.webp'].map(name => join(root, name))
      const bytes = [png, Buffer.from('ffd8ff01', 'hex'), Buffer.from('RIFF1234WEBP')]
      files.forEach((file, index) => writeFileSync(file, bytes[index]!))
      showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: files })
      const picked = await service.pickFeedbackImages()
      expect(showOpenDialog).toHaveBeenCalledWith(expect.objectContaining({
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
      }))
      expect(picked[0]).toEqual(image)
      expect(picked.map(item => item.mimeType)).toEqual(['image/png', 'image/jpeg', 'image/webp'])
      expect(picked.map(item => Buffer.from(item.dataBase64, 'base64'))).toEqual(bytes)
      expect(JSON.stringify(picked)).not.toContain(root)
      showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: files })
      expect(await service.pickFeedbackImages()).toEqual([])
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('rejects renamed files, symlinks, more than three images and a single byte over 5 MB', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hjm-images-'))
    const path = join(root, 'example.png')
    const link = join(root, 'linked.png')
    const select = (...filePaths: string[]) => {
      showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths })
      return service.pickFeedbackImages()
    }
    try {
      writeFileSync(path, Buffer.from('ffd8ff', 'hex'))
      await expect(select(path)).rejects.toThrow('格式')
      writeFileSync(path, 'not an image')
      await expect(select(path)).rejects.toThrow('格式')
      const full = Buffer.alloc(MAX_FEEDBACK_IMAGE_BYTES)
      png.copy(full)
      writeFileSync(path, full)
      expect((await select(path))[0]?.sizeBytes).toBe(MAX_FEEDBACK_IMAGE_BYTES)
      symlinkSync(path, link)
      await expect(select(link)).rejects.toThrow('无法读取')
      await expect(select(path, path, path, path)).rejects.toThrow('3 张')
      writeFileSync(path, Buffer.alloc(MAX_FEEDBACK_IMAGE_BYTES + 1))
      await expect(select(path)).rejects.toThrow('5 MB')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
})

it('bridges exactly the eight validated routes and unsubscribes the payload-free feedback event', async () => {
  const getCloudAuth = vi.fn(async () => null)
  const handlers = createCommunityHandlers(new CommunityService({ ...diagnostics, getCloudAuth, pickImages: async () => [image] }))
  const channels = Object.keys(communityArgValidators) as CommunityChannel[]
  expect(Object.keys(handlers).sort()).toEqual([...channels].sort())
  for (const channel of channels) {
    await expect(Reflect.apply(handlers[channel], undefined, ['../bad-id', 'extra'])).rejects.toThrow('请求参数无效')
  }
  await expect(handlers['community:markNotificationRead']('../bad-id')).rejects.toThrow('请求参数无效')
  await expect(handlers['community:getFeedbackAttachmentDataUrl']('../bad-id')).rejects.toThrow('请求参数无效')
  expect(getCloudAuth).not.toHaveBeenCalled()

  const exposeInMainWorld = vi.fn<(name: string, api: HjmNoteApi) => void>()
  const events = new EventEmitter()
  const invoke = vi.fn(async (channel: CommunityChannel, ...args: unknown[]) => {
    try { return { ok: true, value: await Reflect.apply(handlers[channel], undefined, args) } }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : '请求失败' } }
  })
  vi.doMock('electron', () => ({
    contextBridge: { exposeInMainWorld },
    ipcRenderer: Object.assign(events, { invoke })
  }))
  try {
    await import('../../src/preload/index')
    const [name, api] = exposeInMainWorld.mock.calls[0]!
    expect(name).toBe('hjmnote')
    const community = api.community!
    expect(Object.keys(community).map(key => 'community:' + key).sort()).toEqual([...channels].sort())
    expect(await community.listNotifications()).toEqual({ items: [], unreadCount: 0 })
    expect(await community.markNotificationRead(id)).toEqual({ ok: true })
    expect(await community.markAllNotificationsRead()).toEqual({ ok: true, markedCount: 0 })
    expect(await community.listMyFeedback()).toEqual({ items: [] })
    await expect(community.submitFeedback(input)).rejects.toThrow('请先登录')
    expect(await community.pickFeedbackImages()).toEqual([image])
    expect(await community.getFeedbackAttachmentDataUrl(id)).toBeNull()
    expect(await community.getDiagnostics()).toEqual(diagnostics)
    expect(invoke.mock.calls.map(call => call[0])).toEqual(channels)
    const callback = vi.fn()
    const off = api.window.onOpenFeedback!(callback)
    events.emit(appEvents.openFeedback, { sender: 'privileged' }, 'extra')
    off()
    events.emit(appEvents.openFeedback)
    expect(callback).toHaveBeenCalledExactlyOnceWith()
  } finally {
    vi.doUnmock('electron')
    vi.resetModules()
  }
})
