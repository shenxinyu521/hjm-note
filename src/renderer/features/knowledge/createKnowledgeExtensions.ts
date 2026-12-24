import { Extension, type AnyExtension } from '@tiptap/react'
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { scanKnowledgeText } from '../../../shared/contracts/knowledge'
import { uuidv7 } from '../../../shared/ids'
import { BlockRefNode, TransclusionCardNode, WikiLinkNode } from './KnowledgeNodes'
import { suggestion } from './suggestion'
import type { KnowledgeOptions } from './client'

// Convert completed text tokens on load, paste and normal typing, preserving marks
// around them. Only inspect changed textblocks during typing. Never rewrite an IME preedit.
function normalize(state: EditorState, previous?: ProseMirrorNode) {
  const { doc, schema } = state
  const from = previous ? doc.content.findDiffStart(previous.content) : 0
  if (from === null) return
  const to = previous ? doc.content.findDiffEnd(previous.content)?.a ?? doc.content.size : doc.content.size
  const replacements: { from: number; to: number; node: ProseMirrorNode }[] = []
  const ids = new Set<string>()
  const tr = state.tr
  doc.forEach((node, pos) => {
    const id: unknown = node.attrs.blockId
    if (node.type.name === 'transclusionCard' && (typeof id !== 'string' || !id || ids.has(id))) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: uuidv7() })
    } else if (typeof id === 'string') ids.add(id)
  })
  doc.nodesBetween(from, Math.max(from, to), (node, pos) => {
    if (node.type.spec.code) return false
    if (!node.isTextblock) return
    let text = ''
    let start = 0
    const flush = () => {
      for (const { from, to, link } of scanKnowledgeText(text)) {
        if (!link) continue
        const embed = link.kind === 'embed_block' || link.kind === 'embed_doc'
        const type = embed ? 'transclusionCard' : link.targetBlockId ? 'blockRef' : 'wikiLink'
        const attrs = { targetBlockId: link.targetBlockId, targetTitle: link.targetTitle,
          alias: link.alias, blockId: embed ? uuidv7() : undefined }
        const whole = embed && start + from === 0 && start + to === node.content.size
        const at = pos + 1 + start + from
        replacements.push({ from: whole ? pos : at, to: whole ? pos + node.nodeSize : pos + 1 + start + to,
          node: schema.nodes[type]!.create(attrs, null, embed ? undefined : doc.resolve(at).marks()) })
      }
      text = ''
    }
    node.forEach((child, offset) => {
      if (!child.isText || child.marks.some(mark => mark.type.name === 'code' || mark.type.name === 'link')) {
        flush()
        return
      }
      if (!text) start = offset
      text += child.text
    })
    flush()
    return false
  })
  for (const change of replacements.reverse()) tr.replaceRangeWith(change.from, change.to, change.node)
  // A block atom can leave a NodeSelection, in which case the very next
  // character would silently replace the embed instead of starting a paragraph.
  const selection = tr.selection
  if (selection instanceof NodeSelection && selection.node.type.name === 'transclusionCard') {
    const after = selection.to
    const next = tr.doc.resolve(after)
    const paragraph = schema.nodes.paragraph
    if (!next.nodeAfter?.isTextblock && paragraph && next.parent.canReplaceWith(next.index(), next.index(), paragraph)) {
      tr.insert(after, paragraph.create())
    }
    if (tr.doc.resolve(after).nodeAfter?.isTextblock) tr.setSelection(TextSelection.create(tr.doc, after + 1))
  }
  return tr.docChanged || tr.selectionSet ? tr : undefined
}

/** Pass this array directly to BlockEditor.extraExtensions for the active document. */
export function createKnowledgeExtensions(options: KnowledgeOptions): AnyExtension[] {
  const key = new PluginKey('knowledgeSyntax')
  const syntax = Extension.create({
    name: 'knowledgeSyntax',
    priority: 1100,
    onCreate() {
      if (!this.editor.isDestroyed) this.editor.view.dispatch(this.editor.state.tr
        .setMeta(key, true).setMeta('addToHistory', false).setMeta('preventUpdate', true))
    },
    addProseMirrorPlugins() {
      const editor = this.editor
      return [suggestion(editor, options, false), suggestion(editor, options, true), new Plugin({
        key,
        appendTransaction(transactions, oldState, state) {
          if (editor.view.composing) return
          if (transactions.some(tr => tr.getMeta(key))) return normalize(state)
          if (transactions.some(tr => tr.docChanged)) return normalize(state, oldState.doc)
        },
        props: {
          handleDOMEvents: {
            // Bypass editor keymaps without cancelling the browser's IME event.
            keydown(view, event) {
              return view.composing || event.isComposing || event.keyCode === 229
            },
            compositionend(view) {
              queueMicrotask(() => {
                if (!view.isDestroyed && !view.composing) view.dispatch(view.state.tr.setMeta(key, true))
              })
              return false
            }
          }
        }
      })]
    }
  })
  return [WikiLinkNode.configure(options), BlockRefNode.configure(options), TransclusionCardNode.configure(options), syntax]
}
