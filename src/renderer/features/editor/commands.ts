import type { Editor, Range } from '@tiptap/react'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { uuidv7 } from '../../../shared/ids'
import { copyEditorMarkdown, currentBlockPos, duplicateBlock } from './blockActions'
import { tonedBlocks } from './extensions/ToneExtensions'
import { preserveBlockId } from './extensions/BlockIdExtension'
import { openFind } from './extensions/FindReplaceExtension'
import { createTocBlock } from './extensions/TocBlockExtension'
import { toggleTypewriter } from './extensions/TypewriterExtension'
import { ClipboardCopy, CodeXml, Columns2, Columns3, Columns4, Copy, Database, FileCode2, Focus, Heading1, Heading2,
  Heading3, Highlighter, ImagePlus, Lightbulb, Link2, List, ListChecks, ListOrdered, ListTree, Minus, PaintBucket,
  Pilcrow, Quote, Radical, Replace, Search, Sigma, SquareChevronRight, Table, Waypoints, WrapText, type LucideIcon
} from 'lucide-react'

export const editorCommands = [
  ['paragraph', '正文', Pilcrow, 'text paragraph zw', '⌥⌘0', '常用'],
  ['h1', '一级标题', Heading1, '标题1 heading1 bt', '⌥⌘1', '常用'],
  ['h2', '二级标题', Heading2, '标题2 heading2 bt', '⌥⌘2', '常用'],
  ['h3', '三级标题', Heading3, '标题3 heading3 bt', '⌥⌘3', '常用'],
  ['todo', '待办清单', ListChecks, 'task checklist 任务 复选框 db', '⇧⌘9', '常用'],
  ['bullet', '无序列表', List, 'list bullet ul 项目符号', '⇧⌘8', '常用'],
  ['ordered', '有序列表', ListOrdered, 'list numbered ol 编号', '⇧⌘7', '常用'],
  ['quote', '引用', Quote, 'blockquote', '⇧⌘B', '常用'],
  ['callout', '提示块', Lightbulb, '提示框 注释 高亮 ts', '/callout', '布局'],
  ['toggle', '折叠块', SquareChevronRight, '折叠列表 collapse zd', '/toggle', '布局'],
  ['columns', '两栏', Columns2, '分栏 二栏 2栏 columns2', '/columns', '布局'],
  ['columns3', '三栏', Columns3, '分栏 3栏', '/columns3', '布局'],
  ['columns4', '四栏', Columns4, '分栏 4栏', '/columns4', '布局'],
  ['hr', '分割线', Minus, 'divider horizontal rule 分隔线', '---', '布局'],
  ['code', '代码块', CodeXml, 'codeblock 编程 dm', '⌥⌘C', '插入'],
  ['math', '块公式', Sigma, '数学 latex katex gs', '/math', '插入'],
  ['inline', '行内公式', Radical, 'inline math latex katex', '/inline', '插入'],
  ['mermaid', '流程图表', Waypoints, '图表 流程图 diagram chart', '/mermaid', '插入'],
  ['table', '表格', Table, 'grid bg', '/table', '插入'],
  ['database', '嵌入数据库', Database, 'database 数据库 嵌入视图 新建数据库 多维表 表格', '/database', '插入'],
  ['image', '图片', ImagePlus, '上传 image photo tp', '/image', '插入'],
  ['toc', '文章目录', ListTree, 'toc outline mulu 目录', '/toc', '插入'],
  ['duplicateBlock', '创建块副本', Copy, 'duplicate clone 复制块', '⌘D', '写作'],
  ['copyBlockMarkdown', '复制当前块为 Markdown', ClipboardCopy, 'copy block md', '', '写作'],
  ['copyDocumentMarkdown', '复制整篇为 Markdown', FileCode2, 'copy document md 文档', '', '写作'],
  ['textTone', '文字颜色与高亮', Highlighter, 'text color highlight 选区', '⌥F10', '写作'],
  ['blockTone', '设置块底色', PaintBucket, 'background color 背景色', '⌥F10', '写作'],
  ['editLink', '添加或编辑链接', Link2, 'link url 超链接', '', '写作'],
  ['showLineNumbers', '切换代码块行号', ListOrdered, 'code line numbers', '', '写作'],
  ['wrapLines', '切换代码块自动换行', WrapText, 'code wrap lines', '', '写作'],
  ['find', '文档内查找', Search, 'find search chazhao', '⌘F', '写作'],
  ['replace', '查找并替换', Replace, 'find replace tihuan', '⌘⌥F', '写作'],
  ['typewriter', '切换打字机聚光灯', Focus, 'typewriter spotlight 聚焦', '⌘⌥T', '写作']
] as const satisfies readonly (readonly [string, string, LucideIcon, string, string, string])[]

export type EditorCommand = typeof editorCommands[number][0]
export const turnIntoOptions = editorCommands.filter(([key]) =>
  ['paragraph', 'h1', 'h2', 'h3', 'todo', 'bullet', 'ordered', 'quote', 'callout', 'toggle', 'code'].includes(key))

export function filterCommands(query: string) {
  const input = query.trim().toLowerCase()
  return editorCommands.filter(([key, label, , aliases, , group]) => {
    if (group === '写作') return false
    const tokens = [key, label, ...aliases.split(' ')]
    return tokens.some(token => {
      let offset = 0
      for (const char of input) {
        offset = token.indexOf(char, offset) + 1
        if (!offset) return false
      }
      return true
    })
  })
}

export const panelRequest = 'hjm:editor-panel'

/** Shared by slash, the two turn-into menus and the host command palette. */
export function runEditorCommand(editor: Editor, key: EditorCommand, range?: Range, pickImage?: () => void) {
  if (key === 'find' || key === 'replace') return openFind(editor, key === 'replace')
  if (key === 'typewriter') return toggleTypewriter(editor)
  if (!editor.isEditable || editor.view.composing) return false
  if (key === 'duplicateBlock') return duplicateBlock(editor)
  if (key === 'copyBlockMarkdown' || key === 'copyDocumentMarkdown') {
    void copyEditorMarkdown(editor, key === 'copyBlockMarkdown' ? 'block' : 'document')
    return editor.commands.focus(undefined, { scrollIntoView: false })
  }
  if (key === 'textTone' || key === 'blockTone' || key === 'editLink') {
    if (key === 'blockTone') {
      const node = editor.state.doc.nodeAt(currentBlockPos(editor.state))
      if (!node || !tonedBlocks.includes(node.type.name)) return false
    } else if (editor.state.selection.empty) {
      if (key !== 'editLink' || !editor.isActive('link')) return false
      editor.commands.extendMarkRange('link')
    }
    // Let the palette release its focus trap before focusing the editor's portal.
    requestAnimationFrame(() => {
      if (!editor.isDestroyed && editor.isEditable && !editor.view.composing) {
        editor.view.dom.dispatchEvent(new CustomEvent(panelRequest, { detail: key }))
      }
    })
    return true
  }
  if (key === 'showLineNumbers' || key === 'wrapLines') {
    if (!editor.isActive('codeBlock')) return false
    return editor.chain().focus().updateAttributes('codeBlock', { [key]: !editor.getAttributes('codeBlock')[key] }).run()
  }
  const chain = editor.chain().focus()
  const { selection } = editor.state
  const { $from } = selection
  const parent = $from.depth ? $from.node(1) : selection instanceof NodeSelection ? selection.node : null
  const start = $from.depth ? $from.before(1) : $from.pos
  if (parent && (!range || ($from.depth === 1 && range.from === $from.start() && range.to === $from.end()))) {
    chain.setMeta(preserveBlockId, { pos: start, id: parent.attrs.blockId })
  }
  if (range) chain.deleteRange(range)
  const paragraph = { type: 'paragraph' }
  // Turning a whole container into another kind of block must unwrap it,
  // not just format the text inside it. Keep the toggle title as a separate line.
  if (!range && parent && ['toggleBlock', 'callout', 'blockquote'].includes(parent.type.name) &&
    turnIntoOptions.some(([name]) => name === key)) {
    const same = { toggleBlock: 'toggle', callout: 'callout', blockquote: 'quote' }[parent.type.name]
    if (key === same) return true
    chain.command(({ tr, state }) => {
      const children = [...parent.content.content]
      if (parent.attrs.title) children.unshift(state.schema.nodes.paragraph!.create(null, state.schema.text(parent.attrs.title)))
      tr.replaceWith(start, start + parent.nodeSize, children)
      const end = start + children.reduce((size, node) => size + node.nodeSize, 0)
      tr.setSelection(children.length === 1 && children[0]!.isAtom
        ? NodeSelection.create(tr.doc, start)
        : TextSelection.between(tr.doc.resolve(start + 1), tr.doc.resolve(end - 1)))
      return true
    })
    if (key === 'paragraph') return chain.run()
  }
  switch (key) {
    case 'paragraph':
      if (editor.isActive('listItem')) return chain.liftListItem('listItem').setParagraph().run()
      if (editor.isActive('taskItem')) return chain.liftListItem('taskItem').setParagraph().run()
      if (editor.isActive('blockquote')) return chain.unsetBlockquote().setParagraph().run()
      if (editor.isActive('callout')) return chain.lift('callout').setParagraph().run()
      return chain.setParagraph().run()
    case 'h1': case 'h2': case 'h3':
      return chain.setHeading({ level: key === 'h1' ? 1 : key === 'h2' ? 2 : 3 }).run()
    case 'bullet': return chain.toggleBulletList().run()
    case 'ordered': return chain.toggleOrderedList().run()
    case 'todo': return chain.toggleTaskList().run()
    case 'quote': return chain.setBlockquote().run()
    case 'code': return chain.setCodeBlock({ language: 'plaintext' }).run()
    case 'callout': return chain.wrapIn('callout').run()
    case 'toggle': return chain.wrapIn('toggleBlock').run()
    case 'hr': return chain.setHorizontalRule().run()
    case 'columns': case 'columns3': case 'columns4': {
      const count = key === 'columns4' ? 4 : key === 'columns3' ? 3 : 2
      const content = Array.from({ length: count }, () => ({ type: 'column', content: [paragraph] }))
      return chain.insertContent({ type: 'columns', content }).command(({ tr, commands }) => {
        const { $from } = tr.selection
        for (let depth = $from.depth; depth > 0; depth--) {
          if ($from.node(depth).type.name === 'columns') return commands.setTextSelection($from.before(depth) + 3)
        }
        return true
      }).run()
    }
    case 'table': return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
    case 'inline': return chain.insertContent({ type: 'mathInline' }).run()
    case 'math': return chain.insertContent({ type: 'mathBlock' }).run()
    case 'mermaid': return chain.insertContent({ type: 'mermaidBlock' }).run()
    case 'database':
    case 'toc': {
      const atom = key === 'toc' ? createTocBlock() : { type: 'embeddedDatabase', attrs: { blockId: uuidv7() } }
      if (!editor.schema.nodes[atom.type]) return false
      const inserted = chain.insertContent(atom).command(({ tr, state }) => {
        // Keep the next keystroke from overwriting the newly inserted atom.
        if (tr.selection instanceof NodeSelection && tr.selection.node.type.name === atom.type) {
          const after = tr.selection.to
          if (!tr.doc.resolve(after).nodeAfter?.isTextblock) tr.insert(after, state.schema.nodes.paragraph!.create())
          tr.setSelection(TextSelection.create(tr.doc, after + 1))
        }
        return true
      }).run()
      // Focus only this insertion, never a picker restored on load or in a sibling pane.
      if (inserted && key === 'database') requestAnimationFrame(() => {
        if (editor.isDestroyed || !editor.isEditable || !editor.view.hasFocus()) return
        editor.view.dom.querySelector<HTMLInputElement>(`[data-block-id="${atom.attrs.blockId}"] .ed-db-picker input`)?.focus()
      })
      return inserted
    }
    case 'image':
      if (!pickImage) return false
      chain.run()
      pickImage()
      return true
  }
}
