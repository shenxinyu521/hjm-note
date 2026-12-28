import { describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { getSchema, type AnyExtension } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { EditorState, NodeSelection, TextSelection, type Plugin, type Transaction } from '@tiptap/pm/state'
import { history, redo, undo, undoDepth } from '@tiptap/pm/history'
import { Decoration, type DecorationSet } from '@tiptap/pm/view'
import {
  extractPlainTextFromDoc, markdownToRichDoc, richBlockDocSchema, type OutlineHeading, type RichBlockDoc
} from '../../src/shared/contracts/editor'
import { uuidv7 } from '../../src/shared/ids'

// Keep the Node TS project DOM-free while testing the actual renderer plugins.
type Extension = { config: { addProseMirrorPlugins(): Plugin[] } }
const { createBaseExtensions, BlockIdExtension, FindReplaceExtension, TypewriterExtension } = await vi.importActual<{
  createBaseExtensions(): AnyExtension[]
  BlockIdExtension: Extension
  FindReplaceExtension: Extension
  TypewriterExtension: Extension
}>('../../src/renderer/features/editor/extensions')
const schema = getSchema(createBaseExtensions())
type Match = { from: number; to: number }
type Action = { type: 'search'; query: string; caseSensitive: boolean } | { type: 'close' }
const { findMatches, findState, findTransaction, nextMatch, prevMatch, replaceAll, replaceCurrent } = await vi.importActual<{
  findMatches(doc: PMNode, query: string, caseSensitive?: boolean): Match[]
  findState(state: EditorState): { matches: Match[]; index: number; decorations: DecorationSet; mode: string | null }
  findTransaction(state: EditorState, action: Action): Transaction
  nextMatch(state: EditorState): Transaction
  prevMatch(state: EditorState): Transaction
  replaceAll(state: EditorState, text: string): Transaction | null
  replaceCurrent(state: EditorState, text: string): Transaction | null
}>('../../src/renderer/features/editor/extensions/FindReplaceExtension')
const { isComposing } = await vi.importActual<{
  isComposing(event: { keyCode: number; isComposing: boolean }): boolean
}>('../../src/renderer/features/editor/components/Popover')

function load(input: string | RichBlockDoc) {
  const doc = schema.nodeFromJSON(typeof input === 'string' ? markdownToRichDoc(input) : input)
  doc.check()
  return EditorState.create({ doc, plugins: [
    ...BlockIdExtension.config.addProseMirrorPlugins(), ...FindReplaceExtension.config.addProseMirrorPlugins(),
    ...TypewriterExtension.config.addProseMirrorPlugins(), history()
  ] })
}

function search(state: EditorState, query: string, caseSensitive = false) {
  return state.apply(findTransaction(state, { type: 'search', query, caseSensitive }))
}

describe('Markdown task markers inside an auto-created bullet list', () => {
  const convert = async (state: EditorState, marker: string) => {
    const { convertBulletTask } = await vi.importActual<{
      convertBulletTask(tr: Transaction, range: Match, checked: boolean): boolean
    }>('../../src/renderer/features/editor/extensions/MarkdownTaskItem')
    const tr = state.tr
    const range = findMatches(state.doc, marker)[0]!
    expect(convertBulletTask(tr, range, marker !== '[ ]')).toBe(true)
    const next = state.apply(tr)
    next.doc.check()
    return next
  }

  it('retains the block id and puts the caret in the task, ready to type', async () => {
    const state = load('- [ ]')
    const next = await convert(state, '[ ]')
    expect(next.doc.firstChild!.type.name).toBe('taskList')
    expect(next.doc.firstChild!.attrs.blockId).toBe(state.doc.firstChild!.attrs.blockId)
    expect(next.selection.$from.node(-1).attrs.checked).toBe(false)
    expect(next.selection.$from.parent.textContent).toBe('')
  })

  it('splits only the current bullet off the list, preserving leading and trailing notes', async () => {
    const state = load('- 海边\n- [X]\n- 港口')
    const next = await convert(state, '[X]')
    expect(next.doc.childCount).toBe(3)
    expect(next.doc.firstChild!.textContent).toBe('海边')
    expect(next.doc.child(1).firstChild!.attrs.checked).toBe(true)
    expect(next.doc.lastChild!.textContent).toBe('港口')
    expect(new Set(next.doc.content.content.map(node => node.attrs.blockId)).size).toBe(3)
  })
})

describe('document search and replacement', () => {
  it('uses UTF-16 positions for CJK, emoji, Unicode case folding and literal punctuation', () => {
    const { doc } = load('🍵İ中文 A.b a.B axb\n> 中文\n- 中文\n中文中文')
    const matches = findMatches(doc, '中文')
    expect(matches[0]).toEqual({ from: 4, to: 6 })
    expect(matches.map(({ from, to }) => doc.textBetween(from, to))).toEqual(Array(5).fill('中文'))
    expect(findMatches(doc, 'a.b')).toHaveLength(2)
    expect(findMatches(doc, 'a.B', true)).toHaveLength(1)
    expect(findMatches(doc, '')).toEqual([])
    expect(findMatches(load('[^$.*]+(a|b)?{}\\').doc, '[^$.*]+(a|b)?{}\\')).toHaveLength(1)
    expect(findMatches(load('aaaaa').doc, 'aa')).toEqual([{ from: 1, to: 3 }, { from: 3, to: 5 }])
  })

  it('accepts an entire selected chapter and preserves positions after expanding case mappings', () => {
    const chapter = '山谷里的雨。'.repeat(9000) + 'Wind'
    const { doc } = load('İ🍵' + chapter)
    expect(findMatches(doc, chapter.toUpperCase())).toEqual([{ from: 4, to: 4 + chapter.length }])
    expect(findMatches(doc, chapter.toUpperCase(), true)).toEqual([])
  })

  it('joins marked text but never replaces across hard breaks, inline atoms or paragraphs', () => {
    const state = load({ type: 'doc', content: [
      { type: 'paragraph', attrs: { blockId: uuidv7() }, content: [
        { type: 'text', text: '北', marks: [{ type: 'bold' }] }, { type: 'text', text: '京北' },
        { type: 'mathInline', attrs: { latex: 'x' } }, { type: 'text', text: '京北' },
        { type: 'hardBreak' }, { type: 'text', text: '京北京北' }
      ] },
      { type: 'paragraph', attrs: { blockId: uuidv7() }, content: [{ type: 'text', text: '京' }] }
    ] })
    const active = search(state, '北京')
    expect(findState(active).matches).toEqual([{ from: 1, to: 3 }, { from: 9, to: 11 }])
    const result = active.apply(replaceAll(active, '冬')!)
    expect(result.doc.firstChild?.firstChild?.marks[0]?.type.name).toBe('bold')
    expect(result.doc.childCount).toBe(2)
    expect(result.doc.firstChild?.textContent).toBe('冬北京北京冬北')
    expect(result.doc.firstChild?.child(2).type.name).toBe('mathInline')
  })

  it('cycles in both directions, updates decorations live and leaves no saved marks or history', () => {
    const start = load('wind WIND wind')
    let state = search(start, 'wind')
    expect(findState(state).decorations.find()).toHaveLength(4)
    state = state.apply(prevMatch(state))
    expect(findState(state).index).toBe(2)
    expect(findState(state).decorations.find()).toContainEqual(Decoration.inline(11, 15, { class: 'ed-find-active' }))
    state = state.apply(nextMatch(state))
    expect(findState(state).index).toBe(0)
    expect(findState(state).decorations.find()).toHaveLength(4)
    state = search(state, 'wind', true)
    expect(findState(state).matches).toHaveLength(2)
    expect(state.doc).toBe(start.doc)
    expect(undoDepth(state)).toBe(0)
    state = state.apply(state.tr.insertText('wind ', 1))
    expect(findState(state).matches).toHaveLength(3)
    expect(findState(state).index).toBe(1)
    state = state.apply(findTransaction(state, { type: 'close' }))
    expect(findState(state).decorations.find()).toEqual([])
    expect(findState(state).mode).toBeNull()
    expect(undoDepth(state)).toBe(1)
  })

  it('advances beyond a self-matching replacement, wraps and supports deletion', () => {
    let state = search(load('春 春 春'), '春')
    state = state.apply(nextMatch(state))
    state = state.apply(replaceCurrent(state, '春天')!)
    expect(state.doc.textContent).toBe('春 春天 春')
    expect(findState(state).index).toBe(2)
    state = state.apply(replaceCurrent(state, '')!)
    expect(findState(state).index).toBe(0)
    expect(replaceCurrent(state, '\0')).toBeNull()
    state = search(state, '冬')
    expect(findState(state).index).toBe(-1)
    expect(replaceAll(state, '冬天')).toBeNull()
    expect(state.apply(nextMatch(state)).doc).toBe(state.doc)
  })

  it('replaces from the end in one transaction and undoes separately from adjacent typing', () => {
    let state = load('## **云** 🌥 云\n> 云\n- 云\n云')
    const end = state.doc.content.size - 1
    state = state.apply(state.tr.insertText('云', end))
    const before = state.doc
    state = search(state, '云')
    const tr = replaceAll(state, '风起')!
    const positions: number[] = []
    for (const step of tr.steps) step.getMap().forEach(from => positions.push(from))
    expect(positions).toEqual(findState(state).matches.map(item => item.from).reverse())
    expect(positions).toHaveLength(6)
    const result = state.applyTransaction(tr)
    expect(result.transactions).toHaveLength(1)
    state = result.state
    const after = state.doc
    expect(after.textContent).toBe('风起 🌥 风起风起风起风起风起')
    expect(after.firstChild?.firstChild?.marks[0]?.type.name).toBe('bold')
    expect(findState(state).matches).toHaveLength(0)
    expect(undoDepth(state)).toBe(2)
    expect(undo(state, tr => { state = state.apply(tr) })).toBe(true)
    expect(state.doc.eq(before)).toBe(true)
    expect(findState(state).matches).toHaveLength(6)
    expect(redo(state, tr => { state = state.apply(tr) })).toBe(true)
    expect(state.doc.eq(after)).toBe(true)
  })

  it('treats either composition signal as an IME keystroke', () => {
    expect(isComposing({ keyCode: 13, isComposing: true })).toBe(true)
    expect(isComposing({ keyCode: 229, isComposing: false })).toBe(true)
    expect(isComposing({ keyCode: 13, isComposing: false })).toBe(false)
  })
})

type Cover = { kind: 'preset' | 'asset'; id: string; pos: number }
const { coverPresets, decodeCover, encodeCover } = await vi.importActual<{
  coverPresets: { id: string; name: string }[]
  decodeCover(value: string | null): Cover | null
  encodeCover(cover: Cover): string
}>('../../src/renderer/features/editor/covers')

describe('cover storage', () => {
  it('preserves legacy mountains and round-trips all eight art prints and local assets', () => {
    expect(decodeCover('mountains')).toEqual({ kind: 'preset', id: 'mountains', pos: 50 })
    expect(coverPresets.map(item => item.id)).toEqual([
      'mountains', 'terracotta-silk', 'warm-parchment', 'cedar-fog',
      'amber-horizon', 'obsidian-ink', 'alpine-mineral', 'sage-linen'
    ])
    for (const { id } of coverPresets) {
      const value: Cover = { kind: 'preset', id, pos: 45 }
      expect(encodeCover(value)).toBe('preset:' + id + '@45')
      expect(decodeCover(encodeCover(value))).toEqual(value)
    }
    const asset: Cover = { kind: 'asset', id: uuidv7(), pos: 100 }
    expect(encodeCover(asset)).toBe('asset:' + asset.id + '@100')
    expect(decodeCover(encodeCover(asset))).toEqual(asset)
  })

  it('bounds both endpoints and rejects malformed or remote sources', () => {
    expect(decodeCover('preset:cedar-fog@-1')?.pos).toBe(0)
    expect(decodeCover('preset:cedar-fog@138')?.pos).toBe(100)
    expect(encodeCover({ kind: 'preset', id: 'sage-linen', pos: 100.5 })).toBe('preset:sage-linen@100')
    expect(encodeCover({ kind: 'preset', id: 'mountains', pos: NaN })).toBe('preset:mountains@50')
    for (const bad of [null, '', 'unknown', 'preset:bad@3', 'preset:mountains@', 'asset:foo@9',
      'asset:https://example.invalid@50', 'asset:' + uuidv7() + '/path@0']) expect(decodeCover(bad)).toBeNull()
    expect(() => encodeCover({ kind: 'asset', id: '../file', pos: 50 })).toThrow()
  })
})

const { createTocBlock } = await vi.importActual<{
  createTocBlock(): { type: string; attrs: { blockId: string } }
}>('../../src/renderer/features/editor/extensions/TocBlockExtension')
const { tocHeadings } = await vi.importActual<{
  tocHeadings(doc: PMNode): OutlineHeading[]
}>('../../src/renderer/features/editor/components/TocBlock')
const { filterCommands } = await vi.importActual<{
  filterCommands(query: string): [string, string][]
}>('../../src/renderer/features/editor/commands')
const { snapImageWidth, imageWidth } = await vi.importActual<{
  snapImageWidth(value: number): number
  imageWidth(value: unknown): number | null
}>('../../src/renderer/features/editor/extensions/ImageBlockNode')

describe('TOC and image schema', () => {
  it('registers a real block atom with one persistent UUIDv7 per instance including copies', () => {
    for (const term of ['toc', 'outline', 'mulu', '目录']) {
      expect(filterCommands(term).map(([key, name]) => [key, name])).toContainEqual(['toc', '文章目录'])
    }
    const first = createTocBlock()
    const second = createTocBlock()
    const doc = richBlockDocSchema.parse({ type: 'doc', content: [first, second] })
    let state = load(doc)
    expect(state.doc.firstChild?.isAtom).toBe(true)
    expect(state.doc.firstChild?.isBlock).toBe(true)
    expect(state.doc.firstChild?.type.name).toBe('tocBlock')
    expect(tocHeadings(state.doc)).toEqual([])
    state = state.apply(state.tr.insert(0, state.doc.firstChild!))
    const saved = richBlockDocSchema.parse(state.doc.toJSON())
    const ids = saved.content!.map(node => node.attrs?.blockId)
    expect(new Set(ids).size).toBe(3)
    expect(ids.slice(1)).toEqual([first.attrs.blockId, second.attrs.blockId])
    expect(load(saved).doc.eq(state.doc)).toBe(true)
    expect(extractPlainTextFromDoc(saved).trim()).toBe('')
  })

  it('tracks H1–H3 through edits and nested containers without copying their text into the TOC', () => {
    let state = load('# 云起\n正文\n## **溪流**\n### 远山')
    const range = state.doc.resolve(1).blockRange()!
    state = state.apply(state.tr.wrap(range, [{ type: schema.nodes.callout! }]))
    state = state.apply(state.tr.insert(0, schema.nodeFromJSON(createTocBlock())))
    const headings = tocHeadings(state.doc)
    expect(headings.map(item => item.text)).toEqual(['云起', '溪流', '远山'])
    expect(headings.map(item => item.level)).toEqual([1, 2, 3])
    for (const item of headings) expect(state.doc.nodeAt(item.position)?.attrs.blockId).toBe(item.blockId)
    state = state.apply(state.tr.insertText('🌅', headings[0]!.position + 1))
    expect(tocHeadings(state.doc)[0]?.text).toBe('🌅云起')
    expect(tocHeadings(state.doc)[2]?.position).toBe(headings[2]!.position + 2)
    expect(state.doc.firstChild?.content.size).toBe(0)
  })

  it('round-trips image width, alignment and caption through the same schema used for saving', () => {
    const src = 'hjm-asset://' + uuidv7()
    const state = load({ type: 'doc', content: [{ type: 'imageBlock', attrs: { blockId: uuidv7(), src } }] })
    expect(state.doc.firstChild?.attrs).toMatchObject({ width: null, align: 'center', caption: '' })
    for (const [align, width] of [['left', 30], ['center', 75], ['full', 100]] as const) {
      const attrs = { ...state.doc.firstChild!.attrs, align, width, caption: '晨雾 · 望山' }
      const changed = state.apply(state.tr.setNodeMarkup(0, undefined, attrs))
      const saved = richBlockDocSchema.parse(changed.doc.toJSON())
      expect(load(saved).doc.firstChild?.attrs).toEqual(attrs)
      expect(extractPlainTextFromDoc(saved)).toBe('晨雾 · 望山')
    }
  })

  it('clamps gestures to 30–100 percent and only snaps near the three guides', () => {
    expect([null, undefined, NaN, '42'].map(imageWidth)).toEqual([null, null, null, null])
    expect([10, 30, 47, 48, 51, 53, 73, 77, 78, 98, 128].map(snapImageWidth))
      .toEqual([30, 30, 47, 50, 50, 53, 75, 75, 78, 100, 100])
  })
})

const { setTypewriterMode, spotlight } = await vi.importActual<{
  setTypewriterMode(state: EditorState, enabled: boolean): Transaction
  spotlight(state: EditorState): DecorationSet | null
}>('../../src/renderer/features/editor/extensions/TypewriterExtension')
const { estimateReadingMinutes } = await vi.importActual<{
  estimateReadingMinutes(count: number): number
}>('../../src/renderer/features/editor/reading')

describe('writing focus', () => {
  it('decorates the top-level owner of a nested cursor or selected atom, without changing history', () => {
    let state = load('## 章节\n> 句子')
    expect(spotlight(state)).toBeNull()
    state = state.apply(setTypewriterMode(state, true))
    const quote = state.doc.firstChild!.nodeSize
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, quote + 2)))
    expect(spotlight(state)?.find()).toEqual([
      Decoration.node(quote, state.doc.content.size, { class: 'ed-spotlight-active' })
    ])
    state = state.apply(setTypewriterMode(state, false))
    expect(spotlight(state)).toBeNull()
    expect(undoDepth(state)).toBe(0)
    state = load({ type: 'doc', content: [createTocBlock()] })
    state = state.apply(setTypewriterMode(state, true).setSelection(NodeSelection.create(state.doc, 0)))
    expect(spotlight(state)?.find()).toEqual([Decoration.node(0, 1, { class: 'ed-spotlight-active' })])
  })

  it('rounds up at 350 characters per minute with a one-minute minimum', () => {
    expect([-5, 0, 1, 349, 350, 351, 700, 701, 3500, NaN].map(estimateReadingMinutes))
      .toEqual([1, 1, 1, 1, 1, 2, 2, 3, 10, 1])
  })

  it('decorates timestamped quick-capture lists into A+B timeline rows and cards without mutating ordinary lists', async () => {
    const { buildTimelineDecorations } = await vi.importActual<{
      buildTimelineDecorations(doc: PMNode): DecorationSet
    }>('../../src/renderer/features/editor/extensions/TimelineExtension')
    const regular = load('- **新建文档** 写下第一个想法\n- 普通条目')
    expect(buildTimelineDecorations(regular.doc).find()).toEqual([])

    const base = markdownToRichDoc([
      '## 今日记录',
      '',
      '- **09:15** 晨间梳理 #规划',
      '- **13:42** 下午和设计同学完整对齐了日记时间轴与卡片融合方案，短记保持轻量时间轴，长思考自动抬升为暖纸卡片，导出仍为纯文本。 #设计'
    ].join('\n'))
    const daily = load({
      type: 'doc',
      content: [...base.content!, { type: 'imageBlock', attrs: { src: 'hjm-asset://' + uuidv7(), alt: '草图', width: 100, caption: '' } }]
    })
    const specs = buildTimelineDecorations(daily.doc).find().map(item => item.spec)
    expect(specs.length).toBeGreaterThanOrEqual(6)
    const serialized = buildTimelineDecorations(daily.doc).find().map(item =>
      JSON.stringify((item as unknown as { type?: { attrs?: Record<string, string> } }).type?.attrs))
    expect(serialized).toContain(JSON.stringify({ class: 'ed-timeline-spacer' }))
    expect(serialized).toContain(JSON.stringify({ class: 'ed-timeline-list' }))
    expect(serialized).toContain(JSON.stringify({ class: 'ed-timeline-item' }))
    expect(serialized).toContain(JSON.stringify({ class: 'ed-timeline-item', 'data-card': 'true' }))
    expect(serialized).toContain(JSON.stringify({ class: 'ed-timeline-time' }))
    expect(serialized).toContain(JSON.stringify({ class: 'ed-timeline-tag' }))
    expect(serialized).toContain(JSON.stringify({ class: 'ed-timeline-attachment' }))
  })
})

it('bundles the public editor entry, including the covers awaiting host integration', async () => {
  const result = await build({
    configFile: false, plugins: [react()], logLevel: 'silent',
    build: { write: false, minify: false, lib: {
      entry: 'src/renderer/features/editor/index.ts', formats: ['es'], fileName: 'editor'
    } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const entry = outputs.find(output => output.type === 'chunk' && output.isEntry)
  expect(entry?.type === 'chunk' && entry.exports).toEqual(expect.arrayContaining([
    'BlockEditor', 'createBaseExtensions', 'FindReplaceExtension', 'FindReplaceBar', 'openFind', 'TocBlockExtension',
    'CoverBanner', 'CoverStudio', 'decodeCover', 'encodeCover', 'TypewriterExtension', 'estimateReadingMinutes'
  ]))
  expect(entry?.type === 'chunk' && entry.code).not.toMatch(/__vite-browser-external|node:sqlite/)
  const css = outputs.map(output => output.type === 'asset' && output.fileName.endsWith('.css') ? output.source : '').join('')
  for (const selector of ['.ed-find-match', '.ed-find-active', '.ed-find-bar', '.ed-cover-banner', '.ed-spotlight-active',
    '.ed-image-handle', '.ed-toc', '.ed-caption']) expect(css).toContain(selector)
  expect(css).toMatch(/\.ed-zoom img\s*\{[^}]*height:\s*auto/)
}, 15_000)
