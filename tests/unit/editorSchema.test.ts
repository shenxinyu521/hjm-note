import { describe, expect, it, vi } from 'vitest'
import { getSchema, Node, type AnyExtension } from '@tiptap/react'
import { EditorState, type Plugin } from '@tiptap/pm/state'
import { history, redo, undo } from '@tiptap/pm/history'
import { extractOutlineFromDoc, extractPlainTextFromDoc, markdownToRichDoc, richBlockDocSchema } from '../../src/shared/contracts/editor'
import { uuidv7 } from '../../src/shared/ids'

// Use the real TSX extensions through Vitest's renderer transform, without
// requiring a DOM or importing UI code into the main-process TS project.
const { createBaseExtensions, BlockIdExtension } = await vi.importActual<{
  createBaseExtensions(extra?: AnyExtension[]): AnyExtension[]
  BlockIdExtension: { config: { addProseMirrorPlugins(): Plugin[] } }
}>('../../src/renderer/features/editor/extensions')

const extraBlock = Node.create({ name: 'testEmbed', group: 'block', atom: true })
const schema = getSchema(createBaseExtensions([extraBlock]))

function load(source: string) {
  const doc = schema.nodeFromJSON(markdownToRichDoc(source))
  doc.check()
  return EditorState.create({ schema, doc, plugins: [...BlockIdExtension.config.addProseMirrorPlugins(), history()] })
}

function ids(state: EditorState) {
  state.doc.check()
  return richBlockDocSchema.parse(state.doc.toJSON()).content!.map(node => node.attrs!.blockId)
}

describe('real TipTap schema and block identity transactions', () => {
  it('validates migrated marks, action links, task lists, nested lists, quotes and fenced blocks', () => {
    const state = load('## 欢迎\n\n- [新建文档](action:new)  **标题** `⌘K` [[知识库]]\n' +
      '  - [ ] 一\n  - [x] 二\n- 下一条\n> 引用\n1. 开始\n```ts\nconst i = 1\n```\n```mermaid\nA-->B\n```\n---')
    expect(ids(state)).toHaveLength(8)
    expect(state.doc.child(2).firstChild?.firstChild?.firstChild?.marks[0]?.attrs.href).toBe('action:new')
  })

  it('gives a pasted copy before the original a new ID and preserves the original through undo and redo', () => {
    let state = load('起点\n终点')
    const original = ids(state)
    state = state.apply(state.tr.insert(0, state.doc.firstChild!))
    const pasted = ids(state)
    expect(pasted.slice(1)).toEqual(original)
    expect(pasted[0]).not.toBe(original[0])
    undo(state, tr => { state = state.apply(tr) })
    expect(ids(state)).toEqual(original)
    redo(state, tr => { state = state.apply(tr) })
    expect(ids(state)).toEqual(pasted)
  })

  it('normalizes block splits, externally provided nodes and newly inserted horizontal rules', () => {
    let state = load('甲乙\n丙')
    const original = ids(state)
    state = state.apply(state.tr.split(2))
    expect(ids(state)).toEqual([original[0], expect.any(String), original[1]])
    state = state.apply(state.tr.insert(0, [
      schema.nodes.testEmbed!.create(), schema.nodes.horizontalRule!.create()
    ]))
    expect(new Set(ids(state)).size).toBe(5)
  })

  it('moves the referenced ID to a wrapper and uses PM offsets for nested headings', () => {
    let state = load('# 第一章\n正文\n## 第二章')
    const original = ids(state)
    const range = state.doc.resolve(1).blockRange()!
    state = state.apply(state.tr.wrap(range, [{ type: schema.nodes.callout! }]))
    expect(ids(state)).toEqual(original)
    const headings = extractOutlineFromDoc(richBlockDocSchema.parse(state.doc.toJSON()))
    expect(headings[0]?.blockId).not.toBe(original[0])
    for (const heading of headings) {
      const node = state.doc.nodeAt(heading.position)
      expect(node?.type.name).toBe('heading')
      expect(node?.attrs.blockId).toBe(heading.blockId)
    }
  })

  it('keeps attributes and plain text intact when checking mixed editor content', () => {
    const doc = schema.nodeFromJSON({ type: 'doc', content: [
      { type: 'imageBlock', attrs: { src: 'hjm-asset://' + uuidv7(), width: 57, caption: '插图' } },
      { type: 'columns', content: [
        { type: 'column', content: [{ type: 'toggleBlock', attrs: { title: '推导' }, content: [
          { type: 'mathBlock', attrs: { latex: 'x^2' } }
        ] }] },
        { type: 'column', content: [{ type: 'table', content: [{ type: 'tableRow', content: [
          { type: 'tableHeader', content: [{ type: 'paragraph', content: [
            { type: 'mathInline', attrs: { latex: 'a' } }
          ] }] }, { type: 'tableCell', content: [{ type: 'paragraph' }] }
        ] }] }] }
      ] }
    ] })
    doc.check()
    expect(extractPlainTextFromDoc(doc.toJSON())).toBe('插图\n推导\nx^2\na\t')
    expect(doc.firstChild?.attrs.width).toBe(57)
    expect(doc.lastChild?.firstChild?.firstChild?.attrs.title).toBe('推导')
  })
})
