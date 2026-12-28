import type { Editor } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { NodeSelection, Selection, type EditorState } from '@tiptap/pm/state'
import type { ProseMirrorNode, RichBlockDoc } from '../../../shared/contracts/editor'
import { uuidv7 } from '../../../shared/ids'
import { copyText, inSourceBlock, serializeBlockToMarkdown, serializeDocToMarkdown } from './clipboard'

/** Only block identities change. References, asset IDs and formatting survive. */
export function cloneBlockWithFreshIds(block: ProseMirrorNode): ProseMirrorNode {
  const copy = structuredClone(block)
  function refresh(node: ProseMirrorNode) {
    if (node === copy || node.attrs?.blockId) node.attrs = { ...node.attrs, blockId: uuidv7() }
    node.content?.forEach(refresh)
  }
  refresh(copy)
  return copy
}

export function currentBlockPos({ selection }: EditorState): number {
  return selection.$from.depth ? selection.$from.before(1) : selection.from
}

export const markdownCopyResult = 'hjm:markdown-copy-result'

export async function copyEditorMarkdown(editor: Editor, scope: 'document' | 'block'): Promise<boolean> {
  if (editor.isDestroyed || editor.view.composing) return false
  const { state } = editor
  const node = scope === 'block' ? state.doc.nodeAt(currentBlockPos(state)) : state.doc
  if (!node) return false
  const text = scope === 'block' ? serializeBlockToMarkdown(node.toJSON()) : serializeDocToMarkdown(node.toJSON() as RichBlockDoc)
  const copied = await copyText(text)
  if (!editor.isDestroyed) editor.view.dom.dispatchEvent(new CustomEvent(markdownCopyResult, { detail: copied }))
  return copied
}

export function canDuplicateWithShortcut({ selection }: EditorState): boolean {
  if (inSourceBlock(selection)) return false
  if (selection instanceof NodeSelection && selection.node.type.name === 'table') return false
  for (const pos of [selection.$from, selection.$to]) {
    for (let depth = pos.depth; depth; depth--) if (pos.node(depth).type.name === 'table') return false
  }
  return true
}

export function duplicateBlockTransaction(state: EditorState, pos = currentBlockPos(state)) {
  const block = state.doc.nodeAt(pos)
  if (!block || state.doc.resolve(pos).depth) return null
  const copy = state.schema.nodeFromJSON(cloneBlockWithFreshIds(block.toJSON()))
  const end = pos + block.nodeSize
  const tr = closeHistory(state.tr).insert(end, copy)
  const selectNode = copy.isAtom || (copy.type.name === 'toggleBlock' && copy.attrs.collapsed)
  tr.setSelection(selectNode ? NodeSelection.create(tr.doc, end) : Selection.near(tr.doc.resolve(end + 1)))
  return tr.scrollIntoView()
}

export function duplicateBlock(editor: Editor, pos?: number): boolean {
  if (editor.isDestroyed || !editor.isEditable || editor.view.composing) return false
  const tr = duplicateBlockTransaction(editor.state, pos)
  if (!tr) return false
  editor.view.dispatch(tr)
  editor.view.focus()
  return true
}
