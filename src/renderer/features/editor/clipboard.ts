import type { Editor } from '@tiptap/react'
import { Fragment, Slice, type Mark } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection, TextSelection, type EditorState, type Selection } from '@tiptap/pm/state'
import { richDocToMarkdown } from '../../../shared/contracts/portability'
import type { ProseMirrorNode, RichBlockDoc } from '../../../shared/contracts/editor'
import { hasRichClipboardHtml, isExternalEditorLink, looksLikeMarkdown, parseMarkdownForPaste } from './markdownPaste'

export function serializeBlockToMarkdown(node: ProseMirrorNode): string {
  return serializeDocToMarkdown({ type: 'doc', content: [node] })
}

export function serializeDocToMarkdown(doc: RichBlockDoc): string {
  return richDocToMarkdown(doc, '')
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch { return false }
}

export function inSourceBlock(selection: Selection): boolean {
  const source = (name: string) => ['codeBlock', 'mermaidBlock', 'mathBlock'].includes(name)
  return source(selection.$from.parent.type.name) || source(selection.$to.parent.type.name) ||
    (selection instanceof NodeSelection && source(selection.node.type.name))
}

export function plainSlice(state: EditorState, text: string, marks?: readonly Mark[]) {
  const { schema } = state
  // Keep all whitespace, including consecutive and trailing empty lines. Open
  // the edges so a mid-paragraph paste joins the text on either side.
  const lines = text.split(/\r\n?|\n/).map(line =>
    schema.nodes.paragraph!.create(null, line ? schema.text(line, marks) : null))
  return new Slice(Fragment.fromArray(lines), 1, 1)
}

export function pasteTransaction(state: EditorState, text: string, plainOnly: boolean) {
  const { selection, schema } = state
  const tr = closeHistory(state.tr)
  // Do not set uiEvent=paste here. TipTap would run another pass of mark
  // paste rules over literal text, including inside a plain-text paste.
  tr.setMeta('paste', true).setMeta('preventAutolink', true)
  if (inSourceBlock(selection)) {
    if (selection instanceof NodeSelection) {
      if (selection.node.type.name === 'codeBlock') {
        // Replacing the whole node with text would silently turn it into a paragraph.
        tr.insertText(text, selection.from + 1, selection.to - 1)
        tr.setSelection(TextSelection.create(tr.doc, selection.from + 1 + text.length))
      } else {
        tr.setNodeAttribute(selection.from, selection.node.type.name === 'mathBlock' ? 'latex' : 'source', text)
      }
    } else tr.insertText(text)
  } else if (plainOnly) {
    tr.replaceSelection(plainSlice(state, text))
  } else {
    const nodes = parseMarkdownForPaste(text).map(node => schema.nodeFromJSON(node))
    const content = Fragment.fromArray(nodes)
    // Open only paragraph edges. An open list/table/heading loses its
    // structure when pasted into an otherwise empty textblock.
    tr.replaceSelection(new Slice(content, Number(content.firstChild?.type.name === 'paragraph'),
      Number(content.lastChild?.type.name === 'paragraph')))
  }
  return tr.scrollIntoView()
}

export function handleEditorPaste(editor: Editor, plain: string, html: string, plainOnly: boolean): boolean {
  if (!editor.isEditable || editor.view.composing) return false
  const text = plain.replace(/\r\n?/g, '\n').replaceAll('\0', '')
  const { selection } = editor.state
  const literal = plainOnly || inSourceBlock(selection)
  if (!text) return literal && !!html
  if (!literal) {
    const href = text.trim()
    if (selection instanceof TextSelection && !selection.empty && isExternalEditorLink(href)) {
      editor.chain().focus().setLink({ href }).run()
      return true
    }
    if (hasRichClipboardHtml(html) || !looksLikeMarkdown(text)) return false
  }
  editor.view.dispatch(pasteTransaction(editor.state, text, literal))
  return true
}
