import { describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import { common, createLowlight } from 'lowlight'
import type { Mark, Node as PMNode, Slice } from '@tiptap/pm/model'
import type { DecorationSet } from '@tiptap/pm/view'
import { Editor, getSchema, type AnyExtension } from '@tiptap/react'
import { EditorState, NodeSelection, TextSelection, type Plugin, type Transaction } from '@tiptap/pm/state'
import { history, redo, undo, undoDepth } from '@tiptap/pm/history'
import { z } from 'zod'
import {
  extractPlainTextFromDoc, markdownToRichDoc, richBlockDocSchema, type ProseMirrorNode, type RichBlockDoc
} from '../../src/shared/contracts/editor'
import { uuidv7 } from '../../src/shared/ids'

// Load the actual renderer modules through Vitest without adding the DOM or
// JSX to the main-process TypeScript project.
const { createBaseExtensions, BlockIdExtension } = await vi.importActual<{
  createBaseExtensions(): AnyExtension[]
  BlockIdExtension: { config: { addProseMirrorPlugins(): Plugin[] } }
}>('../../src/renderer/features/editor/extensions')
const { looksLikeMarkdown, parseMarkdownForPaste, isExternalEditorLink } = await vi.importActual<{
  looksLikeMarkdown(text: string): boolean
  parseMarkdownForPaste(text: string): ProseMirrorNode[]
  isExternalEditorLink(text: string): boolean
}>('../../src/renderer/features/editor/markdownPaste')
const { copyText, handleEditorPaste, pasteTransaction, plainSlice, serializeBlockToMarkdown, serializeDocToMarkdown } =
  await vi.importActual<{
    copyText(text: string): Promise<boolean>
    plainSlice(state: EditorState, text: string, marks?: readonly Mark[]): Slice
    handleEditorPaste(editor: Editor, text: string, html: string, plainOnly: boolean): boolean
    pasteTransaction(state: EditorState, text: string, plainOnly: boolean): Transaction
    serializeBlockToMarkdown(node: ProseMirrorNode): string
    serializeDocToMarkdown(doc: RichBlockDoc): string
  }>('../../src/renderer/features/editor/clipboard')
const { cloneBlockWithFreshIds, canDuplicateWithShortcut, duplicateBlockTransaction } = await vi.importActual<{
  cloneBlockWithFreshIds(block: ProseMirrorNode): ProseMirrorNode
  canDuplicateWithShortcut(state: EditorState): boolean
  duplicateBlockTransaction(state: EditorState, pos?: number): Transaction | null
}>('../../src/renderer/features/editor/blockActions')

const schema = getSchema(createBaseExtensions())

function load(input: string | RichBlockDoc) {
  const doc = schema.nodeFromJSON(typeof input === 'string' ? markdownToRichDoc(input) : input)
  doc.check()
  return EditorState.create({ doc, plugins: [...BlockIdExtension.config.addProseMirrorPlugins(), history()] })
}

function saved(state: EditorState) {
  state.doc.check()
  return richBlockDocSchema.parse(state.doc.toJSON())
}

function parse(text: string) {
  const doc = richBlockDocSchema.parse({ type: 'doc', content: parseMarkdownForPaste(text) })
  load(doc)
  return doc
}

const table = '| 题名 | 进度 |\n| :--- | ---: |\n| **草稿** | ~~等待~~ |\n| 甲\\|乙 | `x` |'

describe('smart Markdown detection and parsing', () => {
  it('distinguishes prose, partial markers and unsafe links from Markdown', () => {
    for (const text of ['', '  一行  \r\n\r\n 二行\t', '价格 2 * 3 * 4', 'C# 和 C++', '#标签', '1.5 小时', 'a > b',
      '--- 说明', 'a | b\nc | d', '| a | b |\n|---|', '[[双链]]', '**未完成', '`未完成', '[不安全](javascript:alert(1))',
      'mailto:hello@example.com', 'https://example.org/a', 'https://example.org/a/*x*/b', '2*3*4']) expect(looksLikeMarkdown(text), text).toBe(false)
    for (const text of ['# 标题', '正文\r\n###### 深层', '> 引用', '- 项目', '+ 项目', '* 项目', '2. 项目',
      '- [X] 任务', '---', '```ts', '`代码`', '**加粗**', '*斜体*', '~~完成~~', '[网站](https://example.org)',
      table, '甲 | 乙\n--- | ---\n1 | 2']) expect(looksLikeMarkdown(text), text).toBe(true)
  })

  it('preserves inline semantics, line breaks, literal wiki syntax and safe link destinations', () => {
    const doc = parse('###### 主题\r\n**粗体** *斜体* ~~旧稿~~ `**原样**` [[引用]] [戳我](https://example.org/a_(b))\r\n' +
      '[坏](javascript:alert(1)) [信](mailto:note@example.org)\n\n  原文  ')
    expect(doc.content![0]).toMatchObject({ type: 'heading', attrs: { level: 3 } })
    expect(doc.content![1]!.content!.filter(node => node.marks)).toMatchObject([
      { text: '粗体', marks: [{ type: 'bold' }] }, { text: '斜体', marks: [{ type: 'italic' }] },
      { text: '旧稿', marks: [{ type: 'strike' }] }, { text: '**原样**', marks: [{ type: 'code' }] },
      { text: '戳我', marks: [{ type: 'link', attrs: { href: 'https://example.org/a_(b)' } }] }
    ])
    expect(doc.content![2]!.content!.filter(node => node.marks)).toMatchObject([
      { text: '信', marks: [{ type: 'link', attrs: { href: 'mailto:note@example.org' } }] }
    ])
    expect(extractPlainTextFromDoc(doc)).toBe('主题\n粗体 斜体 旧稿 **原样** [[引用]] 戳我\n[坏](javascript:alert(1)) 信\n\n  原文  ')
    expect(parse('***组合***').content![0]!.content![0]!.marks).toEqual([{ type: 'bold' }, { type: 'italic' }])
  })

  it('pairs nested emphasis in either order while leaving code, wiki names and unfinished runs intact', () => {
    for (const text of ['*正文 **加粗** 结尾*', '**正文 *加粗* 结尾**', '*正文 **加粗***', '**正文 *加粗***']) {
      const doc = parse(text)
      const word = doc.content![0]!.content!.find(node => node.text === '加粗')!
      expect(word.marks!.map(mark => mark.type).sort()).toEqual(['bold', 'italic'])
      expect(extractPlainTextFromDoc(doc)).toBe(text.replaceAll('*', ''))
    }
    const literal = '*未闭合 '.repeat(5000)
    const wiki = '[[**名字**]]'
    expect(looksLikeMarkdown(literal + wiki)).toBe(false)
    expect(parse(literal + wiki).content![0]!.content).toEqual([
      { type: 'text', text: literal }, { type: 'text', text: wiki }
    ])
    const source = '````ts\n````js\n```tsx\nlet x\n```'
    expect(parse(source).content!.map(node => node.type)).toEqual(['paragraph', 'paragraph', 'codeBlock'])
    expect(parse('`` `代码` ``').content![0]!.content).toEqual([{ type: 'text', text: '`代码`', marks: [{ type: 'code' }] }])
  })

  it('recognizes mixed nested lists, tasks, quote groups, fences, diagrams and rules with fresh UUIDv7s', () => {
    const source = '3. 计划\n   - 分解\n     - [x] 甲\n     - [ ] 乙\n4. 复盘\n> 一\n> 二\n---\n' +
      '```c#\n  **literal**\n```\n```mermaid\nA-->B\n```'
    const first = parse(source).content!
    expect(first.map(node => node.type)).toEqual(['orderedList', 'blockquote', 'horizontalRule', 'codeBlock', 'mermaidBlock'])
    expect(first[0]!.attrs?.start).toBe(3)
    const taskList = first[0]!.content![0]!.content![1]!.content![0]!.content![1]!
    expect(taskList.type).toBe('taskList')
    expect(taskList.content!.map(item => item.attrs?.checked)).toEqual([true, false])
    expect(first[3]).toMatchObject({ attrs: { language: 'c#' }, content: [{ text: '  **literal**' }] })
    expect(first[4]!.attrs?.source).toBe('A-->B')
    const ids = [...first, ...parse(source).content!].map(node => z.uuidv7().parse(node.attrs?.blockId))
    expect(new Set(ids).size).toBe(ids.length)
    expect(extractPlainTextFromDoc(parse('````ts\n```\n````'))).toBe('```')
  })

  it('builds rectangular GFM tables with inline marks, escaped pipes, optional edge pipes and stable migration addresses', () => {
    const doc = parse(table)
    const rows = doc.content![0]!.content!
    expect(doc.content![0]!.type).toBe('table')
    expect(rows.map(row => row.type)).toEqual(['tableRow', 'tableRow', 'tableRow'])
    expect(rows[0]!.content!.map(cell => cell.type)).toEqual(['tableHeader', 'tableHeader'])
    expect(rows[1]!.content![0]).toMatchObject({ type: 'tableCell', content: [
      { type: 'paragraph', content: [{ text: '草稿', marks: [{ type: 'bold' }] }] }
    ] })
    expect(extractPlainTextFromDoc(doc)).toBe('题名\t进度\n草稿\t等待\n甲|乙\tx')
    const ids = Array.from({ length: 5 }, () => uuidv7())
    const migrated = markdownToRichDoc('A | B\n---|---\n| 1 |\n2 | 3 | 4\n完', ids)
    expect(extractPlainTextFromDoc(migrated)).toBe('A\tB\n1\t\n2\t3\n完')
    expect(migrated.content!.map(node => node.attrs?.blockId)).toEqual([ids[0], ids[4]])
  })
})

describe('clipboard transactions', () => {
  function instance(source: string) {
    return new Editor({ element: null, extensions: createBaseExtensions(), content: markdownToRichDoc(source) })
  }

  it('wraps a selected phrase in an external link without replacing characters or existing marks', () => {
    for (const href of ['https://example.org', 'http://localhost:4321/path', 'mailto:note@example.org']) {
      const editor = instance('前**正文**后')
      editor.commands.setTextSelection({ from: 2, to: 4 })
      expect(handleEditorPaste(editor, '  ' + href + '\n', '<a href="elsewhere">链接</a>', false)).toBe(true)
      expect(editor.state.doc.textContent).toBe('前正文后')
      expect(editor.state.doc.firstChild!.child(1).marks.map(mark => mark.type.name)).toEqual(expect.arrayContaining(['link', 'bold']))
      expect(editor.getAttributes('link').href).toBe(href)
      editor.destroy()
    }
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'action:new', 'ACTION:palette', 'file:///etc', 'www.example.org']) {
      expect(isExternalEditorLink(href)).toBe(false)
    }
  })

  it('leaves rich HTML, in-app slices and ordinary prose to the editor while accepting Markdown in a plain wrapper', () => {
    const editor = instance('初稿')
    const before = editor.state.doc
    for (const html of ['<section><strong>原格式</strong></section>', '<p data-pm-slice="1 1 []">**甲**</p>', '<table></table>']) {
      expect(handleEditorPaste(editor, '**甲**', html, false)).toBe(false)
    }
    expect(handleEditorPaste(editor, '  原始文本  ', '', false)).toBe(false)
    expect(editor.state.doc.eq(before)).toBe(true)
    editor.commands.setTextSelection(2)
    expect(handleEditorPaste(editor, '**甲**', '<div><span>**甲**</span></div>', false)).toBe(true)
    expect(editor.state.doc.firstChild!.textContent).toBe('初甲稿')
    expect(editor.state.doc.firstChild!.child(1).marks[0]?.type.name).toBe('bold')
    editor.destroy()
  })

  it('preserves whitespace and surrounding marks along the ordinary text clipboard path', () => {
    const original = load('**前后**')
    const state = original.apply(original.tr.setSelection(TextSelection.create(original.doc, 2)))
    const text = ' 一\r\n\r\n\r\n二  \r\n'
    const slice = plainSlice(state, text, state.selection.$from.marks())
    const result = saved(state.apply(state.tr.replaceSelection(slice)))
    expect(extractPlainTextFromDoc(result)).toBe('前 一\n\n\n二  \n后')
    expect(result.content![3]!.content![0]!.marks).toEqual([{ type: 'bold' }])
  })

  it('keeps plain paste literal even for selected URLs, HTML and consecutive blank lines', () => {
    const editor = instance('原文')
    editor.commands.setTextSelection({ from: 1, to: 3 })
    expect(handleEditorPaste(editor, 'https://example.org', '<b>rich</b>', true)).toBe(true)
    expect(editor.state.doc.textContent).toBe('https://example.org')
    expect(editor.state.doc.firstChild!.firstChild!.marks).toEqual([])
    editor.destroy()
    const state = load('')
    const source = '  # 标题\n\n **粗体**  \n<x>\n'
    const tr = pasteTransaction(state, source, true)
    expect(tr.getMeta('uiEvent')).toBeUndefined()
    const doc = saved(state.apply(tr))
    expect(extractPlainTextFromDoc(doc)).toBe(source)
    expect(doc.content!.every(node => node.type === 'paragraph')).toBe(true)
  })

  it('keeps code, diagram and formula source literal instead of parsing pasted Markdown or links', () => {
    const source = '**原文**\n- [x] 列表\n' + table
    const code = load('```js\n旧\n```')
    const active = code.apply(code.tr.setSelection(TextSelection.create(code.doc, 1, 2)))
    const result = saved(active.apply(pasteTransaction(active, source, false)))
    expect(result.content![0]!.content).toEqual([{ type: 'text', text: source }])
    for (const type of ['mathBlock', 'mermaidBlock']) {
      const atom = load({ type: 'doc', content: [{ type, attrs: { blockId: uuidv7() } }] })
      const selected = atom.apply(atom.tr.setSelection(NodeSelection.create(atom.doc, 0)))
      expect(extractPlainTextFromDoc(saved(selected.apply(pasteTransaction(selected, source, false))))).toBe(source)
      expect(canDuplicateWithShortcut(selected)).toBe(false)
    }
  })

  it('retains the language, block ID and source caret when a whole code block is selected', () => {
    const before = load('```swift\nlet i = 1\n```')
    const selected = before.apply(before.tr.setSelection(NodeSelection.create(before.doc, 0)))
    const text = '# 代码\n\n**不设置格式**'
    const state = selected.apply(pasteTransaction(selected, text, false))
    expect(saved(state).content![0]).toEqual({
      type: 'codeBlock', attrs: before.doc.firstChild!.attrs, content: [{ type: 'text', text }]
    })
    expect(state.selection.from).toBe(text.length + 1)
    expect(state.selection.empty).toBe(true)
  })

  it('does not intercept paste in read mode or during composition', () => {
    const editor = instance('正文')
    editor.commands.setTextSelection({ from: 1, to: 3 })
    const before = editor.state
    editor.setEditable(false)
    expect(handleEditorPaste(editor, 'https://example.org', '', false)).toBe(false)
    editor.setEditable(true)
    const view = editor.view
    const composing = vi.spyOn(editor, 'view', 'get').mockReturnValue(new Proxy(view, {
      get: (target, key) => key === 'composing' || Reflect.get(target, key)
    }))
    try {
      expect(handleEditorPaste(editor, '# 不插入', '', false)).toBe(false)
      expect(handleEditorPaste(editor, '纯文本', '', true)).toBe(false)
      expect(editor.state.doc.eq(before.doc)).toBe(true)
    } finally {
      composing.mockRestore()
      editor.destroy()
    }
  })

  it('pastes closed structures into an empty block and undoes the whole paste at once', () => {
    const original = load('')
    for (const source of ['# 标题', '- [x] 计划', table, '## 标题\n- 内容\n' + table, '> 内容', '```js\nlet x\n```']) {
      let state = original.apply(pasteTransaction(original, source, false))
      expect(saved(state).content!.map(node => node.type), source).toEqual(parse(source).content!.map(node => node.type))
      expect(undoDepth(state)).toBe(1)
      undo(state, tr => { state = state.apply(tr) })
      expect(state.doc.eq(original.doc)).toBe(true)
    }
  })

  it('reports success and permission errors without leaking a rejected clipboard promise', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('denied'))
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      await expect(copyText('## 计划\n\n全文')).resolves.toBe(true)
      expect(writeText).toHaveBeenCalledWith('## 计划\n\n全文')
      await expect(copyText('重试')).resolves.toBe(false)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('serializes clean Markdown for one block or the full live document', () => {
    const doc = parse('## **计划**\n- [x] 甲\n- [ ] 乙\n' + table)
    expect(serializeBlockToMarkdown(doc.content![1]!)).toBe('- [x] 甲\n- [ ] 乙')
    expect(serializeDocToMarkdown(doc)).toBe('## **计划**\n\n- [x] 甲\n- [ ] 乙\n\n' +
      table.replace(':--- | ---:', '--- | ---'))
    expect(serializeDocToMarkdown({ type: 'doc' })).toBe('')
  })
})

describe('duplicate current block', () => {
  it('renews nested IDs without changing references, places the caret in the copy and supports undo/redo', () => {
    const outer = uuidv7()
    const inner = uuidv7()
    const block: ProseMirrorNode = {
      type: 'callout', attrs: { blockId: outer, tone: 'tip' }, content: [
        { type: 'heading', attrs: { level: 2, blockId: inner }, content: [
          { type: 'text', text: '文档', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'https://example.org' } }] }
        ] }
      ]
    }
    const copy = cloneBlockWithFreshIds(block)
    expect(copy.content![0]!.content).toEqual(block.content![0]!.content)
    expect(copy.content![0]!.content).not.toBe(block.content![0]!.content)
    expect(copy.attrs?.blockId).not.toBe(outer)
    expect(copy.content![0]!.attrs?.blockId).not.toBe(inner)
    const original = load({ type: 'doc', content: [block, ...parse('下一段').content!] })
    const before = original.apply(original.tr.setSelection(TextSelection.create(original.doc, 3)))
    expect(canDuplicateWithShortcut(before)).toBe(true)
    let state = before.apply(duplicateBlockTransaction(before)!)
    const nodes = saved(state).content!
    expect(nodes.map(node => node.type)).toEqual(['callout', 'callout', 'paragraph'])
    const ids = nodes.slice(0, 2).flatMap(node => [node.attrs?.blockId, node.content![0]!.attrs?.blockId])
    expect(new Set(ids.map(id => z.uuidv7().parse(id))).size).toBe(4)
    expect(nodes[0]!.attrs?.blockId).toBe(outer)
    expect(nodes[0]!.content![0]!.attrs?.blockId).toBe(inner)
    expect(state.selection.$from.node(1)).toBe(state.doc.child(1))
    expect(undoDepth(state)).toBe(1)
    undo(state, tr => { state = state.apply(tr) })
    expect(state.doc.eq(before.doc)).toBe(true)
    redo(state, tr => { state = state.apply(tr) })
    expect(saved(state).content).toEqual(nodes)
  })

  it('focuses a collapsed copy itself, keeping the caret out of the hidden body', () => {
    const original = load({ type: 'doc', content: [{
      type: 'toggleBlock', attrs: { blockId: uuidv7(), title: '摘要', collapsed: true, bgTone: 'tip' },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '隐藏正文' }] }]
    }] })
    const state = original.apply(duplicateBlockTransaction(original)!)
    expect(state.selection).toBeInstanceOf(NodeSelection)
    expect(state.selection.from).toBe(original.doc.content.size)
    expect(saved(state).content![1]!.attrs).toMatchObject({ title: '摘要', collapsed: true, bgTone: 'tip' })
  })

  it('does not steal the duplicate shortcut in source blocks or table cells', () => {
    for (const source of ['```js\ntext\n```', table]) expect(canDuplicateWithShortcut(load(source))).toBe(false)
    expect(canDuplicateWithShortcut(load('- 项目'))).toBe(true)
  })
})

const { codeLanguages, codeLineNumbers } = await vi.importActual<{
  codeLanguages: readonly (readonly [string, string, ...string[]])[]
  codeLineNumbers(doc: PMNode): DecorationSet
}>('../../src/renderer/features/editor/extensions/CodeBlockNode')

describe('semantic tones and code view options', () => {
  it('serializes six inks and the five optional backgrounds independently of the theme', () => {
    for (const tone of ['muted', 'note', 'info', 'tip', 'warn', 'danger']) {
      const bgTone = tone === 'muted' ? null : tone
      const state = load({ type: 'doc', content: [{
        type: 'paragraph', attrs: { blockId: uuidv7(), bgTone }, content: [{
          type: 'text', text: '春江水暖', marks: [
            { type: 'textTone', attrs: { tone } }, { type: 'highlight', attrs: { color: 'var(--ed-warn)' } }
          ]
        }]
      }] })
      const doc = saved(state)
      expect(load(doc).doc.eq(state.doc)).toBe(true)
      const p = state.doc.firstChild!
      const mark = p.firstChild!.marks.find(mark => mark.type.name === 'textTone')!
      expect(mark.type.spec.toDOM?.(mark, true)).toEqual(['span', { 'data-text-tone': tone }, 0])
      const rendered = p.type.spec.toDOM?.(p)
      expect(rendered).toEqual(['p', {
        'data-block-id': p.attrs.blockId, ...(bgTone && { 'data-bg-tone': bgTone })
      }, 0])
      expect(serializeDocToMarkdown(doc)).toBe('==春江水暖==')
    }
  })

  it('adds default-off bgTone only to the supported node types and rejects arbitrary styles', () => {
    for (const name of ['paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'callout', 'toggleBlock']) {
      expect(schema.nodes[name]!.spec.attrs?.bgTone?.default).toBeNull()
      const node = schema.nodes[name]!.createAndFill({ blockId: uuidv7(), bgTone: 'info' })!
      const doc = saved(load({ type: 'doc', content: [node.toJSON()] }))
      expect(load(doc).doc.firstChild?.attrs.bgTone).toBe('info')
      expect(node.type.spec.toDOM?.(node)).toEqual(expect.arrayContaining([expect.objectContaining({ 'data-bg-tone': 'info' })]))
    }
    for (const name of ['codeBlock', 'table', 'imageBlock', 'listItem']) expect(schema.nodes[name]!.spec.attrs?.bgTone).toBeUndefined()
    expect(() => load({ type: 'doc', content: [{ type: 'paragraph', attrs: { bgTone: 'invalid' } }] })).toThrow()
    expect(() => load({ type: 'doc', content: [{ type: 'paragraph', content: [
      { type: 'text', text: 'a', marks: [{ type: 'textTone', attrs: { tone: 'invalid' } }] }
    ] }] })).toThrow()
  })

  it('round-trips boolean options, counts empty and trailing lines, and never serializes gutter text', () => {
    let state = load('```tsx\nconst a = 1\n\n  b\n\n```')
    expect(state.doc.firstChild!.attrs).toMatchObject({ language: 'tsx', showLineNumbers: false, wrapLines: false })
    expect(codeLineNumbers(state.doc).find()).toEqual([])
    for (const showLineNumbers of [true, false]) for (const wrapLines of [true, false]) {
      state = state.apply(state.tr.setNodeAttribute(0, 'showLineNumbers', showLineNumbers)
        .setNodeAttribute(0, 'wrapLines', wrapLines))
      const doc = saved(state)
      const block = load(doc).doc.firstChild!
      expect(block.attrs).toMatchObject({ showLineNumbers, wrapLines, language: 'tsx' })
      expect(block.type.spec.toDOM?.(block)).toEqual(['pre', {
        'data-block-id': block.attrs.blockId,
        ...(showLineNumbers && { 'data-line-numbers': 'true' }),
        ...(wrapLines && { 'data-wrap-lines': 'true' })
      }, ['code', { class: 'language-tsx' }, 0]])
      expect(codeLineNumbers(state.doc).find().map(widget => widget.from)).toEqual(showLineNumbers ? [1, 13, 14, 18] : [])
      expect(serializeDocToMarkdown(doc)).toBe('```tsx\nconst a = 1\n\n  b\n\n```')
    }
    state = state.apply(state.tr.setNodeAttribute(0, 'showLineNumbers', true).insertText('new\n', 1))
    expect(codeLineNumbers(state.doc).find().map(widget => widget.from)).toEqual([1, 5, 17, 18, 22])
    expect(() => load({ type: 'doc', content: [{ type: 'codeBlock', attrs: { wrapLines: 'false' } }] })).toThrow()
  })

  it('offers the requested languages with a registered common grammar for each selection', () => {
    const lowlight = createLowlight(common)
    const ids = codeLanguages.map(([, id]) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThanOrEqual(22)
    expect(codeLanguages.map(([name]) => name)).toEqual(expect.arrayContaining([
      'TSX', 'JSX', 'Swift', 'Java', 'C++', 'C#', 'PHP', 'Ruby', 'YAML', 'XML', 'Diff', 'GraphQL', 'INI', 'Shell', 'Plaintext'
    ]))
    for (const id of ids) expect(lowlight.registered(id), id).toBe(true)
  })
})

it('bundles the public editor, actions and styles for the browser without Node or Electron shims', async () => {
  const result = await build({
    configFile: false, plugins: [react()], logLevel: 'silent',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: { write: false, minify: false, lib: {
      entry: 'src/renderer/features/editor/index.ts', formats: ['es'], fileName: 'editor'
    } }
  })
  const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => 'output' in bundle ? bundle.output : [])
  const chunks = outputs.filter(output => output.type === 'chunk')
  const entry = chunks.find(chunk => chunk.isEntry)
  expect(entry?.exports).toEqual(expect.arrayContaining([
    'BlockEditor', 'createBaseExtensions', 'LinkHoverPopover', 'looksLikeMarkdown', 'parseMarkdownForPaste',
    'serializeBlockToMarkdown', 'serializeDocToMarkdown', 'cloneBlockWithFreshIds', 'duplicateBlock',
    'TextTone', 'BlockToneExtension', 'CodeBlockNode', 'codeLanguages', 'editorCommands', 'runEditorCommand'
  ]))
  for (const chunk of chunks) {
    expect(chunk.imports.concat(chunk.dynamicImports).filter(name => /^(?:node:|electron(?:\/|$)|fs$|path$)/.test(name))).toEqual([])
    expect(/__vite-browser-external|node:sqlite|process\.env\.NODE_ENV/.test(chunk.code), chunk.fileName).toBe(false)
  }
  const css = outputs.map(item => item.type === 'asset' && item.fileName.endsWith('.css') ? item.source : '').join('')
  for (const selector of ['.ed-link-pop', '.ed-link-address', '.ed-copy', '.ed-palette', '.ed-swatch', 'data-text-tone',
    'data-bg-tone', '.ed-line-number', 'data-wrap-lines', 'data-line-numbers', '.ed-code-tools']) expect(css).toContain(selector)
  expect(css).toMatch(/data-wrap-lines[^{}]+\{[^}]*white-space:\s*pre-wrap[^}]*overflow-wrap:\s*anywhere/)
  expect(css).toMatch(/\.ed-line-number\s*\{[^}]*user-select:\s*none[^}]*tabular-nums/)
  expect(css).toMatch(/\.ed-line-number::?before\s*\{[^}]*white-space:\s*nowrap/)
}, 20_000)
