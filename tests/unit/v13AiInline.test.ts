import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { getSchema } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { history, undo } from '@tiptap/pm/history'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import { markdownToRichDoc } from '../../src/shared/contracts/editor'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  aiInlineActions, byokPresetDefaults, cloudAiStreamRequestSchema, defaultAgentAiPreferences, defaultAiSettings,
  type AiChatMessage, type AiInlineRequest, type AiStreamEvent
} from '../../src/shared/contracts/ai'
import {
  AiRuntime, AiSettingsStore, apiKeyHint, buildInlineMessages, parseAiStream, parseSse,
  streamCloudProxy, streamOpenAiCompatible,
  type AiRuntimeOptions, type AiTextStreamer, type SecretCipher, type StreamProtocol
} from '../../src/main/features/ai/providers'
import { createAgentModel } from '../../src/main/features/ai/agent/runtime/modelFactory'

const safeStorage = vi.hoisted(() => ({
  isAsyncEncryptionAvailable: vi.fn<() => Promise<boolean>>(),
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptStringAsync: vi.fn<(text: string) => Promise<Buffer>>(),
  decryptStringAsync: vi.fn<(data: Buffer) => Promise<{ result: string }>>()
}))
vi.mock('../../src/main/features/desktop/electron', () => ({ electron: () => ({ safeStorage }) }))

const quota = { enabled: true, usedToday: 3, dailyLimit: 15, model: 'writer' }
const auth = { serverUrl: 'https://cloud.example/', accessToken: 'session-credential' }
const key = 'sk-test-secret-3f9a'
const inline: AiInlineRequest = { requestId: 'inline-1', action: 'polish', selectionText: '草稿' }
const chat: AiChatMessage[] = [{ role: 'user', content: '请校对这段文字' }]
const streams = {
  cloud: 'data: {"delta":"你好"}\r\n\r\ndata: {"delta":"，世界🌍"}\r\n\r\n' +
    'data: ' + JSON.stringify({ done: true, quota }),
  openai: ': keep-alive\n\ndata: {"choices":[{"delta":{"role":"assistant"}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"，世界🌍"}}]}\n\ndata: [DONE]\n\n',
  anthropic: 'event: ping\rdata: {"type":"ping"}\r\revent: content_block_delta\r' +
    'data: {"type":"content_block_delta","delta":{"text":"你好"}}\r\r' +
    'event: content_block_delta\rdata: {"delta":{"text":"，世界🌍"}}\r\r' +
    'event: message_stop\rdata: {"type":"message_stop"}\r\r'
}

function fragment(input: string, width = 1) {
  const bytes = new TextEncoder().encode(input)
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += width) controller.enqueue(bytes.subarray(i, i + width))
      controller.close()
    }
  }))
}

describe('UTF-8 streaming protocols', () => {
  it.each<StreamProtocol>(['openai', 'anthropic', 'cloud'])('reassembles %s at byte boundaries', async protocol => {
    for (const width of [1, 7, 32, 1024]) {
      const stream = parseAiStream(fragment(streams[protocol], width).body!, protocol)
      expect(await stream.next()).toEqual({ value: '你好', done: false })
      expect(await stream.next()).toEqual({ value: '，世界🌍', done: false })
      expect(await stream.next()).toEqual({ value: protocol === 'cloud' ? { quota } : {}, done: true })
    }
  })

  it('preserves multi-line SSE fields, comments, split CRLF and an unterminated final frame', async () => {
    const input = '\uFEFF: ping\r\nid: 6\r\nevent: part\r\ndata: 第一行\r\ndata:第二行\r\n\r\ndata:  末行'
    const frames = []
    for await (const frame of parseSse(fragment(input).body!)) frames.push(frame)
    expect(frames).toEqual([
      { event: 'part', data: '第一行\n第二行' }, { event: '', data: ' 末行' }
    ])
  })

  it('never treats a partial or failed stream as a successful edit', async () => {
    const partial = parseAiStream(fragment('data: {"delta":"中途"}\n\n').body!, 'cloud')
    expect((await partial.next()).value).toBe('中途')
    await expect(partial.next()).rejects.toThrow('中断')
    for (const input of ['data: {"delta":invalid}', 'event: error\ndata: secret', 'data: {"error":"secret"}']) {
      await expect(parseAiStream(fragment(input).body!, 'openai').next()).rejects.toThrow(/格式异常|中断/)
    }
    await expect(parseAiStream(new Response(new Uint8Array([0xe4])).body!, 'openai').next()).rejects.toThrow('格式')
  })

  it.each<StreamProtocol>(['cloud', 'openai', 'anthropic'])('discards already buffered %s frames on abort', async protocol => {
    const controller = new AbortController()
    const body = new Response(streams[protocol]).body!
    const stream = parseAiStream(body, protocol, controller.signal)
    expect((await stream.next()).value).toBe('你好')
    controller.abort()
    await expect(stream.next()).rejects.toMatchObject({ name: 'AbortError' })
    expect(body.locked).toBe(false)
  })

  it('releases an open response immediately after a terminal marker', async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(Buffer.from('data: [DONE]\n\n')) }, cancel
    }))
    expect(await parseAiStream(response.body!, 'openai').next()).toEqual({ done: true, value: {} })
    expect(cancel).toHaveBeenCalledOnce()
    expect(response.body?.locked).toBe(false)
  })
})

// Simulate an opaque Keychain handle. Test credentials never go to the OS keychain or the network.
function fakeCipher(): SecretCipher {
  const memory = new Map<string, string>()
  return {
    encryptString(value) {
      const handle = 'sealed-' + memory.size
      memory.set(handle, value)
      return Buffer.from(handle)
    },
    decryptString(bytes) {
      const value = memory.get(bytes.toString())
      if (!value) throw new Error('locked')
      return value
    }
  }
}

let root: string
let cipher: SecretCipher
const metadata = (file: string) => join(root, '.hjmnote', file)
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hjm-ai-'))
  cipher = fakeCipher()
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('per-vault AI settings and secrets', () => {
  it('uses the async Electron safeStorage adapter and refuses an unavailable keychain', async () => {
    const store = new AiSettingsStore(root)
    safeStorage.isAsyncEncryptionAvailable.mockResolvedValueOnce(false)
    await expect(store.setByokApiKey(key)).rejects.toThrow('钥匙串')
    expect(safeStorage.encryptStringAsync).not.toHaveBeenCalled()
    expect(existsSync(metadata('ai-key.enc'))).toBe(false)
    safeStorage.isAsyncEncryptionAvailable.mockResolvedValue(true)
    const simulated = fakeCipher()
    safeStorage.encryptStringAsync.mockImplementation(async text => simulated.encryptString(text))
    safeStorage.decryptStringAsync.mockImplementation(async bytes => ({ result: await simulated.decryptString(bytes) }))
    expect((await store.setByokApiKey(key)).byokApiKeyHint).toBe('sk-****3f9a')
    expect(safeStorage.encryptStringAsync).toHaveBeenCalledOnce()
    expect(safeStorage.decryptStringAsync).toHaveBeenCalledWith(Buffer.from('sealed-0'))
    expect(readFileSync(metadata('ai-key.enc')).includes(key)).toBe(false)
  })

  it('persists validated preferences separately from the encrypted key, masks and clears it', async () => {
    const store = new AiSettingsStore(root, cipher)
    expect(await store.getSettings()).toEqual({ ...defaultAiSettings, ...defaultAgentAiPreferences })
    await store.updateSettings({ provider: 'byok', temperature: 0, customSystemPrompt: '行文简洁' })
    const result = await store.setByokApiKey('  ' + key + '  ')
    expect(result).toMatchObject({ byokApiKeyConfigured: true, byokApiKeyHint: 'sk-****3f9a' })
    expect(JSON.stringify(result)).not.toContain(key)
    expect(apiKeyHint('short')).toBe('****')
    expect(apiKeyHint('')).toBeNull()
    const bytes = readFileSync(metadata('ai-key.enc'))
    expect(bytes.includes(key)).toBe(false)
    expect(Buffer.from(bytes.toString(), 'base64').toString()).toBe('sealed-0')
    expect(statSync(metadata('ai-key.enc')).mode & 0o777).toBe(0o600)
    const reopened = new AiSettingsStore(root, cipher)
    expect(await reopened.getSettings()).toEqual(result)
    await reopened.updateSettings({ enabled: false })
    const json = readFileSync(metadata('ai-settings.json'), 'utf8')
    expect(json).not.toContain(key)
    expect(json).not.toContain('ApiKey')
    expect(JSON.parse(json)).toMatchObject({ temperature: 0, customSystemPrompt: '行文简洁', enabled: false })
    expect(await reopened.setByokApiKey('')).toMatchObject({ byokApiKeyConfigured: false, byokApiKeyHint: null })
    expect(existsSync(metadata('ai-key.enc'))).toBe(false)
  })

  it('rejects invalid or secret-bearing settings, and fails closed on a damaged file', async () => {
    const store = new AiSettingsStore(root, cipher)
    const badPatch = { enabled: true, byokApiKey: key }
    await expect(store.updateSettings(badPatch)).rejects.toThrow('设置无效')
    await expect(store.updateSettings({ temperature: 2 })).rejects.toThrow('设置无效')
    await expect(store.updateSettings({ byokBaseUrl: 'https://user:pass@example.test' })).rejects.toThrow('凭据')
    expect(existsSync(metadata('ai-settings.json'))).toBe(false)
    writeFileSync(metadata('ai-settings.json'), '{"enabled":')
    await expect(store.getSettings()).rejects.toThrow('无法读取')
  })

  it('does not reset a disabled vault on an omitted value or persist an overlong normalized URL', async () => {
    const store = new AiSettingsStore(root, cipher)
    await store.updateSettings({ enabled: false, byokModel: 'personal' })
    expect(await store.updateSettings({ enabled: undefined, temperature: .65 }))
      .toMatchObject({ enabled: false, byokModel: 'personal', temperature: .65 })
    await expect(store.updateSettings({ byokBaseUrl: 'https://example.test/' + '字'.repeat(64) })).rejects.toThrow('地址过长')
    expect(store.read().enabled).toBe(false)
  })

  it('binds credentials to an endpoint and refuses to follow imported file links', async () => {
    const store = new AiSettingsStore(root, cipher)
    await store.setByokApiKey(key)
    const changed = await store.updateSettings({ byokPreset: 'anthropic' })
    expect(changed.byokBaseUrl).toBe(byokPresetDefaults.anthropic.baseUrl)
    expect(changed.byokApiKeyConfigured).toBe(false)
    expect((await store.updateSettings({ byokPreset: 'deepseek' })).byokApiKeyConfigured).toBe(true)
    const linked = mkdtempSync(join(root, 'linked-'))
    symlinkSync(join(root, '.hjmnote'), join(linked, '.hjmnote'))
    await expect(new AiSettingsStore(linked, cipher).getSettings()).rejects.toThrow('无法读取')
  })

  it('sanitizes cipher failures, never falls back to plaintext and serializes a racing clear', async () => {
    const locked = new AiSettingsStore(root, { ...cipher, encryptString() { throw new Error(key) } })
    await expect(locked.setByokApiKey(key)).rejects.toThrow('无法保存 API Key，请检查系统钥匙串和知识库写入权限')
    expect(existsSync(metadata('ai-key.enc'))).toBe(false)
    const pending = Promise.withResolvers<Buffer>()
    const store = new AiSettingsStore(root, { ...cipher, encryptString: () => pending.promise })
    const save = store.setByokApiKey(key)
    const clear = store.setByokApiKey('')
    pending.resolve(Buffer.from('opaque'))
    await Promise.all([save, clear])
    expect(existsSync(metadata('ai-key.enc'))).toBe(false)
  })
})

function runtime(fetchImpl: typeof fetch, options: Partial<AiRuntimeOptions> = {}) {
  return new AiRuntime({ vaultRoot: root, cipher, getCloudAuth: async () => auth, fetchImpl, ...options })
}

function collect(ai: AiRuntime, input = inline) {
  const events: AiStreamEvent[] = []
  const finished = Promise.withResolvers<AiStreamEvent[]>()
  expect(ai.startInlineStream(input, event => {
    events.push(event)
    if (event.type !== 'delta') finished.resolve(events)
  })).toEqual({ requestId: input.requestId })
  return finished.promise
}

function body(init?: RequestInit): unknown {
  return JSON.parse(String(init?.body))
}

describe('stream routing and reusable AiTextStreamer', () => {
  it.each([
    ['https://relay.example/v1', 'gpt-6.3-astra', { max_completion_tokens: 8192 }],
    ['https://relay.example/v1', 'GPT-5-mini', { max_completion_tokens: 8192 }],
    ['https://relay.example/v1', 'o3', { max_completion_tokens: 8192 }],
    ['https://api.openai.com/v1', 'gpt-4o-mini', { max_completion_tokens: 8192, temperature: 0.4 }],
    ['https://api.deepseek.com/v1', 'gpt-6.3-astra', { max_tokens: 8192, temperature: 0.4 }],
    ['https://relay.example/v1', 'o11', { max_tokens: 8192, temperature: 0.4 }]
  ] as const)('selects BYOK completion parameters at %s for %s without explicit effort', async (baseUrl, model, expected) => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(streams.openai))
    const stream = streamOpenAiCompatible({
      baseUrl, model, apiKey: key, fetchImpl, messages: chat, maxTokens: 8192, temperature: 0.4
    })
    expect((await stream.next()).value).toBe('你好')
    await stream.return({})
    expect(body(fetchImpl.mock.calls[0]?.[1])).toEqual({
      messages: chat, model, stream: true, stream_options: { include_usage: true }, ...expected
    })
  })

  it('omits temperature in the Agent SDK request for forced reasoning but preserves DeepSeek overrides', async () => {
    const model = 'gpt-6.3-astra'
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
      id: 'reply', object: 'chat.completion', created: 1, model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '回复' } }]
    }))
    for (const preset of ['custom', 'deepseek'] as const) {
      const agent = createAgentModel({
        provider: 'byok', preset, model, baseUrl: 'https://relay.example/v1', apiKey: key, fetchImpl
      }, { runId: 'agent-test', stepIndex: 0, temperature: 0.4, reasoningEffort: 'none' })
      await agent.invoke('请求')
    }
    expect(body(fetchImpl.mock.calls[0]?.[1])).not.toHaveProperty('temperature')
    expect(body(fetchImpl.mock.calls[1]?.[1])).toMatchObject({ temperature: 0.4, thinking: { type: 'disabled' } })
  })

  it.each<StreamProtocol>(['cloud', 'openai', 'anthropic'])('streams %s and emits one terminal event', async protocol => {
    const fetchImpl = vi.fn<typeof fetch>(async () => fragment(streams[protocol]))
    const ai = runtime(fetchImpl)
    if (protocol !== 'cloud') {
      await ai.updateSettings({ provider: 'byok', byokPreset: protocol })
      await ai.setByokApiKey(key)
    }
    const events = await collect(ai)
    expect(events).toEqual([
      { requestId: inline.requestId, type: 'delta', delta: '你好' },
      { requestId: inline.requestId, type: 'delta', delta: '，世界🌍' },
      { requestId: inline.requestId, type: 'done', fullText: '你好，世界🌍', ...(protocol === 'cloud' ? { quota } : {}) }
    ])
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(JSON.stringify(body(init))).not.toContain(key)
    if (protocol === 'cloud') {
      expect(url).toBe('https://cloud.example/api/v1/ai/chat/stream')
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer ' + auth.accessToken })
      expect(cloudAiStreamRequestSchema.safeParse(body(init)).success).toBe(true)
    } else if (protocol === 'anthropic') {
      expect(url).toBe('https://api.anthropic.com/v1/messages')
      expect(init?.headers).toMatchObject({ 'x-api-key': key, 'anthropic-version': '2023-06-01' })
      expect(body(init)).toMatchObject({
        stream: true, system: expect.stringContaining('润色'), max_tokens: 4096,
        messages: [{ role: 'user', content: expect.stringContaining('草稿') }]
      })
    } else {
      expect(url).toBe('https://api.openai.com/v1/chat/completions')
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer ' + key })
      expect(body(init)).toMatchObject({ stream: true, model: byokPresetDefaults.openai.model })
    }
  })

  it.each(['deepseek', 'qwen', 'openrouter', 'custom'] as const)('routes %s through the OpenAI-compatible path', async preset => {
    const fetchImpl = vi.fn<typeof fetch>(async () => fragment(streams.openai))
    const ai = runtime(fetchImpl)
    const baseUrl = preset === 'custom' ? 'https://custom.test/v1' : byokPresetDefaults[preset].baseUrl
    await ai.updateSettings({
      provider: 'byok', byokPreset: preset, byokBaseUrl: baseUrl + '/', byokModel: 'edit-model',
      customSystemPrompt: '保留专业术语'
    })
    await ai.setByokApiKey(key)
    const streamer: AiTextStreamer = ai
    expect(await streamer.completeChat(chat, { temperature: 0, maxTokens: 128 })).toBe('你好，世界🌍')
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe(baseUrl + '/chat/completions')
    expect(body(init)).toMatchObject({
      messages: [{ role: 'system', content: expect.stringContaining('保留专业术语') }, ...chat],
      temperature: 0, max_tokens: 128, model: 'edit-model'
    })
  })

  it('preserves the full cloud message budget and the caller’s system instruction when applying style', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(streams.cloud))
    const ai = runtime(fetchImpl)
    await ai.updateSettings({ customSystemPrompt: '专业严谨' })
    const messages: AiChatMessage[] = [
      { role: 'system', content: '按来源回答' }, ...Array.from({ length: 29 }, () => chat[0]!)
    ]
    expect(await ai.completeChat(messages)).toBe('你好，世界🌍')
    const request = cloudAiStreamRequestSchema.parse(body(fetchImpl.mock.calls[0]?.[1]))
    expect(request.messages).toHaveLength(30)
    expect(request.messages[0]?.content).toMatch(/按来源回答[\s\S]+专业严谨/)
    expect(messages[0]?.content).toBe('按来源回答')
  })

  it('keeps the returning cloud quota and respects a Track 5 caller’s signal', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => fragment(streams.cloud))
    const ai: AiTextStreamer = runtime(fetchImpl)
    const stream = ai.streamChat(chat)
    await stream.next()
    await stream.next()
    expect(await stream.next()).toEqual({ done: true, value: { quota } })
    const controller = new AbortController()
    controller.abort()
    await expect(ai.completeChat(chat, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('cancels a pending read synchronously without affecting another request or emitting late events', async () => {
    const firstDelta = Promise.withResolvers<void>()
    const cancel = vi.fn()
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(Buffer.from('data: {"delta":"开始"}\n\n')) }, cancel
      })))
      .mockResolvedValueOnce(fragment(streams.cloud))
    const ai = runtime(fetchImpl)
    const events: AiStreamEvent[] = []
    ai.startInlineStream(inline, event => {
      events.push(event)
      if (event.type === 'delta') firstDelta.resolve()
    })
    await firstDelta.promise
    expect(() => ai.startInlineStream(inline, () => {})).toThrow('正在生成')
    const other = collect(ai, { ...inline, requestId: 'other-id' })
    expect(ai.abortStream(inline.requestId)).toEqual({ ok: true })
    expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(events.at(-1)).toEqual({ requestId: inline.requestId, type: 'aborted' })
    ai.abortStream(inline.requestId)
    expect((await other).at(-1)?.type).toBe('done')
    expect(cancel).toHaveBeenCalledOnce()
    expect(events.map(event => event.type)).toEqual(['delta', 'aborted'])
  })

  it('cleans up a closed renderer and permits a fresh request with the same ID', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(streams.cloud))
    const ai = runtime(fetchImpl)
    const delivery = Promise.withResolvers<void>()
    ai.startInlineStream(inline, () => {
      delivery.resolve()
      throw new Error('window closed')
    })
    await delivery.promise
    expect(fetchImpl.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect((await collect(ai)).at(-1)?.type).toBe('done')
  })

  it('aborts all live jobs on disposal, including an independent Track 5 stream', async () => {
    const pending = Promise.withResolvers<typeof auth>()
    const fetchImpl = vi.fn<typeof fetch>()
    const ai = runtime(fetchImpl, { getCloudAuth: () => pending.promise })
    const first = collect(ai)
    const second = collect(ai, { ...inline, requestId: 'second' })
    const external = ai.completeChat(chat)
    ai.dispose()
    pending.resolve(auth)
    await expect(external).rejects.toMatchObject({ name: 'AbortError' })
    expect(await first).toEqual([{ requestId: inline.requestId, type: 'aborted' }])
    expect(await second).toEqual([{ requestId: 'second', type: 'aborted' }])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('prevents a delayed sign-in from starting a request after disabling AI', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const pendingAuth = Promise.withResolvers<typeof auth>()
    const ai = runtime(fetchImpl, { getCloudAuth: () => pendingAuth.promise })
    const waiting = collect(ai)
    await ai.updateSettings({ enabled: false })
    expect(await waiting).toEqual([{ type: 'aborted', requestId: inline.requestId }])
    pendingAuth.resolve(auth)
    expect(await collect(ai)).toMatchObject([{ type: 'error', message: expect.stringContaining('已关闭') }])
    expect((await ai.testConnection()).ok).toBe(false)
    await expect(ai.listOllamaModels()).resolves.toEqual([])
    await expect(ai.getCloudQuota()).rejects.toThrow('已关闭')
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('connection checks and error boundaries', () => {
  it('surfaces a controlled cloud 502 across UTF-8 chunks and rejects unexpected gateway responses', async () => {
    const message = 'AI 上游密钥无效或无权访问该模型（401），请在管理后台检查 API Key'
    const fallback = '模型服务暂时不可用，请稍后重试'
    const stream = (response: Response) =>
      streamCloudProxy({ ...auth, messages: chat, fetchImpl: async () => response }).next()
    const json = JSON.stringify({ error: message, message })
    await expect(stream(new Response(fragment(json).body, { status: 502 }))).rejects.toMatchObject({ message })
    for (const payload of [
      null, '', '<html>Bad Gateway</html>', JSON.stringify({ error: { message } }),
      JSON.stringify({ error: 'AI 上游 ' + key }), JSON.stringify({ error: message + ' ' + chat[0]!.content }),
      ' '.repeat(4096) + json
    ]) {
      await expect(stream(new Response(payload, { status: 502 }))).rejects.toMatchObject({ message: fallback })
    }
    await expect(streamOpenAiCompatible({
      baseUrl: 'https://relay.example/v1', model: 'edit', apiKey: key, messages: chat,
      fetchImpl: async () => new Response(json, { status: 502 })
    }).next()).rejects.toMatchObject({ message: fallback })
  })

  it('stops reading a pending cloud 502 when the caller cancels', async () => {
    const controller = new AbortController()
    const reading = Promise.withResolvers<void>()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ pull() { reading.resolve() }, cancel }, { highWaterMark: 0 })
    const pending = streamCloudProxy({
      ...auth, messages: chat, signal: controller.signal, fetchImpl: async () => new Response(body, { status: 502 })
    }).next()
    await reading.promise
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancel).toHaveBeenCalledOnce()
    expect(body.locked).toBe(false)
  })

  it('guides unauthenticated cloud and missing or mismatched BYOK users without making requests', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const ai = runtime(fetchImpl, { getCloudAuth: async () => null })
    expect(await collect(ai)).toMatchObject([{
      type: 'error', message: '请先登录 HJM·Cloud 账号，或在设置中切换为自带 API Key'
    }])
    await ai.updateSettings({ provider: 'byok' })
    expect((await ai.testConnection()).message).toContain('保存 API Key')
    await ai.setByokApiKey(key)
    await ai.updateSettings({ byokBaseUrl: 'https://different.example' })
    expect(await collect(ai)).toMatchObject([{ type: 'error', message: expect.stringContaining('保存 API Key') }])
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each([
    [401, '登录已失效'], [429, '今日云端 Token 额度已用完，可明天继续、联系管理员增加额度包或切换自带 API Key'],
    [503, '暂未开放'], [502, '暂时不可用'], [504, '连接超时']
  ] as const)('maps cloud HTTP %i to safe Chinese text', async (status, text) => {
    const ai = runtime(async () => new Response(key, { status }))
    const events = await collect(ai)
    expect(events).toMatchObject([{ type: 'error', message: expect.stringContaining(text) }])
    expect(JSON.stringify(events)).not.toContain(key)
  })

  it('maps BYOK authentication failures and sanitizes thrown HTTP client errors', async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('HTTP stack ' + key, { status: 401 }))
      .mockRejectedValueOnce(new Error('HTTP stack ' + key))
    const ai = runtime(transport)
    await ai.updateSettings({ provider: 'byok' })
    await ai.setByokApiKey(key)
    expect(await collect(ai)).toMatchObject([{ type: 'error', message: expect.stringContaining('API Key 无效') }])
    expect(await collect(ai)).toEqual([{ type: 'error', message: '无法连接模型服务，请检查网络和接口地址', requestId: inline.requestId }])
  })

  it('stops stalled fetches and streams even if a transport ignores the signal', async () => {
    const transport = vi.fn<typeof fetch>().mockReturnValueOnce(new Promise<Response>(() => {}))
      .mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>()))
    const ai = runtime(transport, { timeoutMs: 10 })
    for (let i = 0; i < 2; i++) {
      expect(await collect(ai)).toMatchObject([{ type: 'error', message: expect.stringContaining('超时') }])
      expect(transport.mock.calls[i]?.[1]?.signal?.aborted).toBe(true)
    }
  })

  it('bounds cloud authentication time and recognizes underlying socket timeouts', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const ai = runtime(fetchImpl, { getCloudAuth: () => new Promise(() => {}), timeoutMs: 10 })
    expect(await collect(ai)).toMatchObject([{ type: 'error', message: expect.stringContaining('超时') }])
    expect(fetchImpl).not.toHaveBeenCalled()
    const failed = runtime(async () => {
      throw new TypeError(key, { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })
    })
    expect(await collect(failed)).toMatchObject([{ type: 'error', message: expect.stringContaining('超时') }])
  })

  it('cancels an in-flight quota request and rejects malformed cloud metadata', async () => {
    const controller = new AbortController()
    const started = Promise.withResolvers<void>()
    const ai = runtime(async () => {
      started.resolve()
      return new Promise(() => {})
    })
    const request = ai.getCloudQuota(controller.signal)
    await started.promise
    controller.abort()
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    await expect(runtime(async () => Response.json({ ...quota, dailyLimit: -1 })).getCloudQuota()).rejects.toThrow('额度')
    await expect(runtime(async () => new Response(key)).getCloudQuota()).rejects.toThrow('数据格式异常')
  })

  it('checks quota without spending a generation, probes BYOK and measures latency', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json(quota))
    const ai = runtime(fetchImpl)
    expect(await ai.getCloudQuota()).toEqual(quota)
    const result = await ai.testConnection()
    expect(result.ok).toBe(true)
    expect(result.latencyMs).toBeGreaterThanOrEqual(0)
    expect(fetchImpl).toHaveBeenLastCalledWith('https://cloud.example/api/v1/ai/quota',
      expect.objectContaining({ method: 'GET', headers: { Authorization: 'Bearer ' + auth.accessToken } }))
    await ai.updateSettings({ provider: 'byok' })
    await ai.setByokApiKey(key)
    fetchImpl.mockResolvedValueOnce(fragment(streams.openai))
    expect((await ai.testConnection()).ok).toBe(true)
    expect(body(fetchImpl.mock.calls[2]?.[1])).toMatchObject({ max_tokens: 64, messages: [{ role: 'user', content: '仅回复 OK' }] })
  })

  it.each([false, true])('migrates retired Ollama settings using an endpoint-bound key (%s)', async configured => {
    const fetchImpl = vi.fn<typeof fetch>()
    const ai = runtime(fetchImpl)
    await ai.updateSettings({ temperature: 0, enabled: false })
    if (configured) await ai.setByokApiKey(key)
    const file = metadata('ai-settings.json')
    writeFileSync(file, JSON.stringify({
      ...JSON.parse(readFileSync(file, 'utf8')), provider: 'ollama', ollamaModel: 'old-model', ollamaBaseUrl: 'not a URL'
    }))
    const provider = configured ? 'byok' : 'cloud'
    expect(await ai.getSettings()).toMatchObject({ provider, enabled: false, temperature: 0, byokApiKeyConfigured: configured })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ provider })
    expect(readFileSync(file, 'utf8')).not.toMatch(/ollama/i)
    await expect(ai.updateSettings({ provider: 'ollama' }))
      .rejects.toThrow('已取消本地 Ollama 支持，请选择 HJM·Cloud 或自带 API Key')
    expect(await ai.listOllamaModels()).toEqual([])
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('editorial prompts', () => {
  it('gives all nine actions distinct instructions, separates context and fits the maximum cloud payload', () => {
    const instructions = new Set<string>()
    for (const action of aiInlineActions) {
      const messages = buildInlineMessages({
        ...inline, action, selectionText: '字'.repeat(24_000), docTitle: '题'.repeat(256),
        surroundingContext: '文'.repeat(8_000), customPrompt: '简'.repeat(2_000)
      })
      expect(cloudAiStreamRequestSchema.safeParse({ messages }).success).toBe(true)
      expect(messages[0]?.content).toContain('仅输出可直接写入文档的正文或 Markdown')
      expect(messages[0]?.content).not.toContain('简'.repeat(5))
      expect(messages.at(-1)?.content.includes('简'.repeat(5))).toBe(action === 'custom')
      instructions.add(messages[0]!.content)
    }
    expect(instructions.size).toBe(9)
    expect(() => buildInlineMessages({ ...inline, action: 'custom', customPrompt: '   ' })).toThrow('编辑要求')
    expect(buildInlineMessages({ ...inline, selectionText: '', action: 'continue' })[0]?.content).toContain('续写')
  })
})

// Load the real renderer paths without bringing JSX into the Node TS project.
interface Piece { kind: 'equal' | 'remove' | 'add'; text: string }
const { inlineDiff } = await vi.importActual<{
  inlineDiff(original: string, result: string): Piece[]
}>('../../src/renderer/features/ai/inline/inlineDiff')

describe('bilingual inline differences', () => {
  function check(before: string, after: string) {
    const parts = inlineDiff(before, after)
    expect(parts.filter(p => p.kind !== 'add').map(p => p.text).join('')).toBe(before)
    expect(parts.filter(p => p.kind !== 'remove').map(p => p.text).join('')).toBe(after)
    expect(parts.every((p, i) => p.text && p.kind !== parts[i - 1]?.kind && p.text.isWellFormed())).toBe(true)
    expect(inlineDiff(before, after)).toEqual(parts)
    return parts
  }

  it('keeps complete English words, Chinese words, paragraphs and punctuation aligned', () => {
    expect(check('使用 old 模型。\n下一段', '使用 new 模型。\n下一段')).toEqual([
      { kind: 'equal', text: '使用 ' }, { kind: 'remove', text: 'old' },
      { kind: 'add', text: 'new' }, { kind: 'equal', text: ' 模型。\n下一段' }
    ])
    const changed = check('草稿\n不变的段落。\r\n中文翻译', '初稿\n不变的段落。\r\n英文翻译')
    expect(changed.some(p => p.kind === 'equal' && p.text.includes('不变的段落。'))).toBe(true)
    expect(changed.some(p => p.kind === 'remove' && p.text.includes('中文'))).toBe(true)
    expect(changed.some(p => p.kind === 'add' && p.text.includes('英文'))).toBe(true)
  })

  it('round-trips empty edits, repeated content, line endings, emoji and combining marks', () => {
    expect(check('', '')).toEqual([])
    expect(check('', '续写')).toEqual([{ kind: 'add', text: '续写' }])
    expect(check('短句', '')).toEqual([{ kind: 'remove', text: '短句' }])
    expect(check('原样\n', '原样\n')).toEqual([{ kind: 'equal', text: '原样\n' }])
    const samples = ['', 'Hello 🐾', '🐈‍⬛', 'é', '一\r\n二\n', '一\n二', '重复 重复', '， ', '\r  \n\n']
    for (const before of samples) for (const after of samples) check(before, after)
  })

  it('bounds large rewrites and still identifies a small change after a long common prefix', () => {
    const common = '段落。\r\n'.repeat(3500)
    const small = check(common + 'A', common + 'B')
    expect(small[0]).toEqual({ kind: 'equal', text: common })
    expect(check('中 '.repeat(12000), 'x '.repeat(12000)).length).toBeLessThanOrEqual(4)
  })
})

const { isInlineShortcut, inlineSlashRange, inlineEditorText, inlineEditTransaction } = await vi.importActual<{
  isInlineShortcut(event: { key: string; isComposing: boolean; keyCode: number; metaKey: boolean; shiftKey?: boolean }): boolean
  inlineEditorText(state: EditorState): { selectionText: string; surroundingContext?: string }
  inlineSlashRange(state: EditorState): { from: number; to: number } | null
  inlineEditTransaction(state: EditorState, target: { from: number; to: number; doc: EditorState['doc'] },
    markdown: string, below: boolean): Transaction | null
}>('../../src/renderer/features/ai/inline/InlineAiPopover')

describe('editor entry points and acceptance', () => {
  const schema = getSchema([StarterKit])
  function editor(markdown: string, from: number, to = from) {
    const doc = schema.nodeFromJSON(markdownToRichDoc(markdown))
    return EditorState.create({ doc, selection: TextSelection.create(doc, from, to), plugins: [history()] })
  }

  it('avoids command conflicts during composition, in code and inside URLs', () => {
    const event = { key: 'j', isComposing: false, keyCode: 74, metaKey: true }
    expect(isInlineShortcut(event)).toBe(true)
    expect(isInlineShortcut({ ...event, isComposing: true })).toBe(false)
    expect(isInlineShortcut({ ...event, keyCode: 229 })).toBe(false)
    expect(isInlineShortcut({ ...event, shiftKey: true })).toBe(false)
    expect(inlineSlashRange(editor('/ai', 4))).toEqual({ from: 1, to: 4 })
    expect(inlineSlashRange(editor('正文 /ai', 7))).toEqual({ from: 4, to: 7 })
    expect(inlineSlashRange(editor('https://a/ai', 13))).toBeNull()
    expect(inlineSlashRange(editor('/air', 4))).toBeNull()
    expect(inlineSlashRange(editor('~~~\n/ai\n~~~', 4))).toBeNull()
  })

  it('limits context to cursor writing and keeps selected Markdown independent of private prior text', () => {
    const selection = editor('私有内容 **bold** 其他', 6, 10)
    expect(inlineEditorText(selection)).toEqual({ selectionText: '**bold**' })
    expect(inlineEditorText(editor('上文未完', 3))).toEqual({ selectionText: '', surroundingContext: '上文' })
    const previous = '🌍' + '中'.repeat(7999)
    const context = inlineEditorText(editor(previous, previous.length + 1)).surroundingContext!
    expect(context.length).toBeLessThanOrEqual(8000)
    expect(context.isWellFormed()).toBe(true)
  })

  it('replaces only the reviewed range, refuses stale content, and supports one-step undo', () => {
    const before = editor('写旧稿。\n尾段', 2, 4)
    const target = { doc: before.doc, from: 2, to: 4 }
    const change = inlineEditTransaction(before, target, '**新稿**', false)!
    let after = before.apply(change)
    after.doc.check()
    expect(after.doc.firstChild?.textContent).toBe('写新稿。')
    expect(after.doc.rangeHasMark(2, 4, schema.marks.bold!)).toBe(true)
    expect(after.doc.lastChild?.textContent).toBe('尾段')
    expect(inlineEditTransaction(after, target, '不应覆盖', false)).toBeNull()
    expect(undo(after, tr => { after = after.apply(tr) })).toBe(true)
    expect(after.doc.eq(before.doc)).toBe(true)
  })

  it('inserts Markdown below the current block and never interprets raw HTML', () => {
    const before = editor('原句。\n尾段', 2)
    const change = inlineEditTransaction(before, { doc: before.doc, from: 2, to: 2 }, '## 续写\n<b>文字</b>', true)!
    const after = before.apply(change)
    after.doc.check()
    expect(after.doc.childCount).toBe(4)
    expect(after.doc.child(0).textContent).toBe('原句。')
    expect(after.doc.child(1).type.name).toBe('heading')
    expect(after.doc.child(2).textContent).toBe('<b>文字</b>')
    expect(after.doc.child(3).textContent).toBe('尾段')
  })
})

it('bundles both independent renderer entries with scoped theme styles and no privileged imports', async () => {
  const result = await build({
    configFile: false, plugins: [react()], logLevel: 'silent',
    build: { write: false, minify: false, lib: { formats: ['es'], entry: {
      inline: 'src/renderer/features/ai/inline/index.ts', settings: 'src/renderer/features/ai/settings/index.ts'
    } } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const entries = outputs.flatMap(item => item.type === 'chunk' && item.isEntry ? item.exports : [])
  expect(entries).toEqual(expect.arrayContaining([
    'InlineAiPopover', 'InlineAiEditor', 'InlineAiCommands', 'DiffPreview', 'AiSettingsPanel'
  ]))
  for (const output of outputs) {
    if (output.type === 'chunk') expect(output.code).not.toMatch(/__vite-browser-external|node:sqlite|window\.hjmnote/)
  }
  const css = outputs.map(item => item.type === 'asset' && item.fileName.endsWith('.css') ? item.source : '').join('')
  for (const selector of ['.ai-ink del', '.ai-ink ins', '.ai-settings', '.ai-meter', 'prefers-reduced-motion']) {
    expect(css).toContain(selector)
  }
  expect(css).not.toMatch(/#[\da-f]{3,8}\b|linear-gradient/i)
}, 15_000)

it('renders red/green markup safely and hides all optional controls when the master switch is off', async () => {
  const { DiffPreview, InlineAiPopover } = await vi.importActual<{
    DiffPreview: ComponentType<{ original: string; result: string }>
    InlineAiPopover: ComponentType<{ enabled: boolean }>
  }>('../../src/renderer/features/ai/inline')
  const { AiSettingsPanel } = await vi.importActual<{
    AiSettingsPanel: ComponentType<{ initialSettings: typeof defaultAiSettings; api: object }>
  }>('../../src/renderer/features/ai/settings')
  const render = (original: string) =>
    renderToStaticMarkup(createElement(DiffPreview, { original, result: '新稿 <script>' }))
  expect(render('旧稿')).toContain('<del>')
  expect(render('旧稿')).toContain('<ins>')
  expect(render('')).not.toContain('对比视图')
  expect(render('')).toContain('&lt;script&gt;')
  expect(renderToStaticMarkup(createElement(InlineAiPopover, { enabled: false }))).toBe('')
  const panel = (enabled: boolean) => renderToStaticMarkup(createElement(AiSettingsPanel, {
    api: {}, initialSettings: { ...defaultAiSettings, provider: 'byok', enabled }
  }))
  expect(panel(false)).toContain('role="switch"')
  expect(panel(false)).not.toContain('ai-provider-')
  expect(panel(true)).toContain('type="password"')
  expect(panel(true)).not.toContain('ai-ollama-config')
})
