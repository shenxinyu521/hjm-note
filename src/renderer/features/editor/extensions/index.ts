import { Extension, type AnyExtension } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Typography from '@tiptap/extension-typography'
import Placeholder from '@tiptap/extension-placeholder'
import Highlight from '@tiptap/extension-highlight'
import { MarkdownTaskItem } from './MarkdownTaskItem'
import TaskList from '@tiptap/extension-task-list'
import { Table } from '@tiptap/extension-table'
import { columnResizing } from '@tiptap/pm/tables'
import TableRow from '@tiptap/extension-table-row'
import TableCell from '@tiptap/extension-table-cell'
import TableHeader from '@tiptap/extension-table-header'
import { isEditorLink } from '../../../../shared/contracts/editor'
import { BlockIdExtension } from './BlockIdExtension'
import { BlockToneExtension, TextTone } from './ToneExtensions'
import { CalloutNode, ColumnNode, ColumnsNode, ToggleNode } from './structure'
import { CodeBlockNode } from './CodeBlockNode'
import { MathBlockNode, MathInlineNode } from './MathNodes'
import { MermaidBlockNode } from './MermaidBlockNode'
import { ImageBlockNode } from './ImageBlockNode'
import { FindReplaceExtension } from './FindReplaceExtension'
import { TimelineExtension } from './TimelineExtension'
import { TocBlockExtension } from './TocBlockExtension'
import { TypewriterExtension } from './TypewriterExtension'

// TipTap only installs column resizing if the initial document is editable.
// The PM plugin itself checks view.editable on every gesture, so keep it
// available when switching between reading and writing without remounting.
const ResizableTable = Table.extend({
  addProseMirrorPlugins() {
    const plugins = this.parent?.() ?? []
    const { handleWidth, cellMinWidth, lastColumnResizable, resizable } = this.options
    if (!this.editor.isEditable && resizable) {
      plugins.unshift(columnResizing({ handleWidth, cellMinWidth, defaultCellMinWidth: cellMinWidth,
        lastColumnResizable, View: null }))
    }
    return plugins
  }
})

export function createBaseExtensions(extraExtensions: AnyExtension[] = []): AnyExtension[] {
  return [
    StarterKit.configure({
      codeBlock: false, trailingNode: { notAfter: ['heading', 'blockquote', 'bulletList', 'orderedList', 'taskList'] },
      heading: { levels: [1, 2, 3] }, underline: {},
      link: { openOnClick: false, linkOnPaste: false, defaultProtocol: 'https', isAllowedUri: isEditorLink, markdownLinks: true },
      dropcursor: { width: 2, color: 'var(--accent)' }
    }),
    BlockIdExtension, Typography, FindReplaceExtension, TimelineExtension, TypewriterExtension, TocBlockExtension,
    Extension.create({
      name: 'desktopFormatting',
      addKeyboardShortcuts() {
        return {
          'Mod-Shift-i': () => this.editor.commands.toggleItalic(),
          'Mod-Shift-e': () => this.editor.commands.toggleCode()
        }
      }
    }),
    Placeholder.configure({
      placeholder: ({ editor, node, pos }) => {
        if (node.type.name === 'heading') return '标题'
        if (node.type.name !== 'paragraph') return ''
        // TipTap computes placeholder decorations for the incoming transaction
        // while editor.state may still describe the shorter previous document.
        const { doc } = editor.state
        if (pos >= doc.content.size || doc.nodeAt(pos) !== node) {
          return node.attrs.blockId ? '写下你的想法，或输入 / 插入块' : ''
        }
        switch (doc.resolve(pos).parent.type.name) {
          case 'doc': return '写下你的想法，或输入 / 插入块'
          case 'callout': return '添加提示…'
          case 'toggleBlock': return '添加折叠内容…'
          case 'taskItem': return '待办事项'
          case 'column': return '输入 / 插入块'
          default: return ''
        }
      },
      includeChildren: true, showOnlyCurrent: true
    }),
    TextTone, BlockToneExtension, Highlight.configure({ multicolor: true }),
    TaskList, MarkdownTaskItem.configure({ nested: true, a11y: { checkboxLabel: node => '待办事项 ' + node.textContent } }),
    CalloutNode, ToggleNode, ColumnsNode, ColumnNode, CodeBlockNode,
    MathInlineNode, MathBlockNode, MermaidBlockNode,
    ResizableTable.configure({ resizable: true, allowTableNodeSelection: true, cellMinWidth: 68, handleWidth: 6 }),
    TableRow, TableCell, TableHeader, ImageBlockNode, ...extraExtensions
  ]
}

export {
  BlockIdExtension, BlockToneExtension, TextTone, CalloutNode, ToggleNode, ColumnsNode, ColumnNode, CodeBlockNode,
  MathInlineNode, MathBlockNode, MermaidBlockNode, ImageBlockNode,
  FindReplaceExtension, TimelineExtension, TypewriterExtension, TocBlockExtension
}
