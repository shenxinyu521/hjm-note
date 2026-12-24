import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { build, createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { uuidv7 } from '../../src/shared/ids'
import type { TransclusionInput, TransclusionPayload } from '../../src/shared/contracts/knowledge'

// The M0 shell deliberately does not import this track yet. Compile its real entry
// in memory so the renderer, stylesheet and separate layout worker cannot silently
// drop out of the production bundle during parallel development.
it('bundles the public TipTap, inspector and graph surface including the worker', async () => {
  const result = await build({
    configFile: false, plugins: [react()], logLevel: 'silent',
    build: { write: false, minify: false, lib: {
      entry: 'src/renderer/features/knowledge/index.ts', formats: ['es'], fileName: 'knowledge'
    } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const entry = outputs.find(item => item.type === 'chunk' && item.isEntry)
  expect(entry?.type === 'chunk' && entry.exports).toEqual(expect.arrayContaining([
    'createKnowledgeExtensions', 'BacklinksPanel', 'LocalGraphWidget', 'KnowledgeGraphView', 'TransclusionCard',
    'KnowledgeCommands', 'syncKnowledgeDocument'
  ]))
  expect(outputs.some(item => item.fileName.endsWith('.css'))).toBe(true)
  expect(outputs.some(item => /layoutWorker.*\.js$/.test(item.fileName))).toBe(true)
}, 15_000)

// Use Vite's renderer transform in the Node test project. No Electron context,
// preload global, browser, or DOM emulation is needed for transclusion traversal.
describe('live transclusion paths', () => {
  let vite: ViteDevServer
  type Page = Pick<TransclusionPayload, 'docTitle' | 'docId' | 'plainText' | 'contentJson' | 'blockId'>
  type Target = TransclusionInput & { title?: string }
  type Reader = (client: {
    documents: { listTree: () => Promise<{ id: string; title: string }[]> }
    knowledge: { resolveTransclusion: (target: Target) => Promise<TransclusionPayload> }
  }, target: Target, source: Target) => Promise<{ state: string; lines: { text: string }[] }>
  let read: Reader
  beforeAll(async () => {
    vite = await createServer({ configFile: false, appType: 'custom', logLevel: 'silent',
      server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true } })
    const renderer = await vite.ssrLoadModule('/src/renderer/features/knowledge/transclusion.ts')
    read = renderer.loadExcerpt as Reader
  })
  afterAll(async () => { await vite.close() })

  function vault(pages: Page[]) {
    const listTree = vi.fn(async () => pages.map(page => ({ id: page.docId, title: page.docTitle })))
    const resolveTransclusion = vi.fn(async ({ docId, blockId }: Target): Promise<TransclusionPayload> => {
      const page = pages.find(row => blockId ? row.blockId === blockId : row.docId === docId)
      return { found: !!page, docId: '', docTitle: '', docIcon: null, plainText: '', backlinkCount: 0, ...page }
    })
    return { documents: { listTree }, knowledge: { resolveTransclusion } }
  }

  it('detects direct self-embeds without asking the bridge, but permits other blocks on that page', async () => {
    const docId = uuidv7()
    const blockId = uuidv7()
    const client = vault([{ docId, blockId, docTitle: '原文', plainText: '另一段' }])
    expect((await read(client, { docId }, { docId })).state).toBe('cycle')
    expect((await read(client, { blockId }, { docId, blockId })).state).toBe('cycle')
    expect(client.knowledge.resolveTransclusion).not.toHaveBeenCalled()
    expect(await read(client, { blockId }, { docId })).toMatchObject({ state: 'ready', lines: [{ text: '另一段' }] })
  })

  it('detects indirect page → block → page cycles across structured nodes and raw text', async () => {
    const source = uuidv7()
    const blockId = uuidv7()
    const docId = uuidv7()
    const client = vault([
      { docId: source, docTitle: '第一篇', plainText: '' },
      { docId, docTitle: '中间页', plainText: '', contentJson: { type: 'doc', content: [
        { type: 'transclusionCard', attrs: { blockId: uuidv7(), targetBlockId: blockId } }
      ] } },
      { docId: uuidv7(), blockId, docTitle: '末页', plainText: '![[第一篇]]' }
    ])
    expect((await read(client, { docId }, { docId: source })).state).toBe('cycle')
    expect(client.knowledge.resolveTransclusion).toHaveBeenCalledTimes(2)
  })

  it('reuses repeated siblings, refreshes after an edit and marks removed sources as missing', async () => {
    const docId = uuidv7()
    const shared = { docId: uuidv7(), docTitle: '共享', plainText: '原文 [[导航|入口]]' }
    const client = vault([{ docId, docTitle: '上级', plainText: '![[共享]]![[共享]]' }, shared])
    expect(await read(client, { docId }, {})).toMatchObject({
      state: 'ready', lines: [{ text: '原文 入口' }, { text: '原文 入口' }]
    })
    expect(client.knowledge.resolveTransclusion).toHaveBeenCalledTimes(2)
    expect(client.documents.listTree).toHaveBeenCalledTimes(1)
    shared.plainText = '已更新'
    expect((await read(client, { docId }, {})).lines.every(line => line.text === '已更新')).toBe(true)
    expect((await read(client, { blockId: uuidv7() }, {})).state).toBe('missing')
  })

  it('renders nested lists as separate rows and leaves code samples literal', async () => {
    const docId = uuidv7()
    const code = { type: 'text', text: '![[自身]]', marks: [{ type: 'code' }] }
    const item = (value: unknown) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [value] }] })
    const client = vault([{ docId, docTitle: '自身', plainText: '', contentJson: {
      type: 'doc', content: [{ type: 'bulletList', content: [
        item(code), item({ type: 'text', text: '正文', marks: [{ type: 'bold' }, { type: 'unsafe' }] })
      ] }]
    } }])
    expect(await read(client, { docId }, {})).toMatchObject({ state: 'ready', lines: [
      { type: 'bulletList', text: '![[自身]]', parts: [{ marks: ['code'] }] },
      { type: 'bulletList', text: '正文', parts: [{ marks: ['bold'] }] }
    ] })
    expect(client.knowledge.resolveTransclusion).toHaveBeenCalledTimes(1)
  })

  it('bounds long dependency chains without reporting a false cycle', async () => {
    const pages = Array.from({ length: 14 }, (_, index) => ({
      docId: uuidv7(), docTitle: String(index), plainText: '![[' + (index + 1) + ']]'
    }))
    const client = vault(pages)
    expect((await read(client, { docId: pages[0]!.docId }, {})).state).toBe('limit')
    expect(client.knowledge.resolveTransclusion.mock.calls.length).toBeLessThan(pages.length)
  })
})
