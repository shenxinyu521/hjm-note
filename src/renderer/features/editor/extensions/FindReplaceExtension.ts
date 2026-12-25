import { Extension, type Editor } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

interface Match { from: number; to: number }
interface FindState {
  mode: 'find' | 'replace' | null
  query: string
  caseSensitive: boolean
  matches: Match[]
  index: number
  decorations: DecorationSet
  focusRequest: number
  scrollRequest: number
}

type FindAction =
  | { type: 'open'; replace: boolean; selection?: string }
  | { type: 'close' }
  | { type: 'search'; query: string; caseSensitive: boolean }
  | { type: 'step'; delta: 1 | -1 }
  | { type: 'replace'; after: number }

const key = new PluginKey<FindState>('findReplace')
const initial: FindState = {
  mode: null, query: '', caseSensitive: false, matches: [], index: -1,
  decorations: DecorationSet.empty, focusRequest: 0, scrollRequest: 0
}

export function findState(state: EditorState) {
  return key.getState(state) ?? initial
}

function foldCase(text: string) {
  const lower = text.toLowerCase()
  if (lower.length === text.length) return lower
  // Some letters (e.g. İ) expand under lowercasing. Leave just those literal
  // so even the following astral characters retain their original PM offsets.
  return text.replace(/\p{Uppercase}/gu, letter => {
    const folded = letter.toLowerCase()
    return folded.length === letter.length ? folded : letter
  })
}

/** Literal indexOf accepts even a whole pasted chapter without compiling it
 * as a regular expression. Marks are contiguous, atoms and blocks are not. */
export function findMatches(doc: PMNode, query: string, caseSensitive = false): Match[] {
  if (!query) return []
  const needle = caseSensitive ? query : foldCase(query)
  const matches: Match[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    let text = ''
    let start = pos + 1
    function flush() {
      const source = caseSensitive ? text : foldCase(text)
      for (let i = source.indexOf(needle); i !== -1; i = source.indexOf(needle, i + needle.length)) {
        const from = start + i
        matches.push({ from, to: from + needle.length })
      }
      text = ''
    }
    node.forEach((child, offset) => {
      if (child.isText) text += child.text
      else {
        flush()
        start = pos + 1 + offset + child.nodeSize
      }
    })
    flush()
    return false
  })
  return matches
}

function active({ from, to }: Match) {
  return Decoration.inline(from, to, { class: 'ed-find-active' })
}

function apply(tr: Transaction, prev: FindState): FindState {
  const action: FindAction | undefined = tr.getMeta(key)
  if (action?.type === 'close') return { ...initial, query: prev.query, caseSensitive: prev.caseSensitive }
  if (!action && (!prev.mode || !tr.docChanged)) return prev
  if (action?.type === 'step' && !tr.docChanged) {
    const { matches, index, decorations } = prev
    if (!matches.length) return prev
    const next = (index + action.delta + matches.length) % matches.length
    // Navigation only changes the active range, even on a book-length page.
    return { ...prev, index: next, scrollRequest: prev.scrollRequest + 1,
      decorations: decorations.remove([active(matches[index]!)]).add(tr.doc, [active(matches[next]!)]) }
  }

  const opening = action?.type === 'open'
  const query = action?.type === 'search' ? action.query : opening ? action.selection ?? prev.query : prev.query
  const caseSensitive = action?.type === 'search' ? action.caseSensitive : prev.caseSensitive
  const matches = findMatches(tr.doc, query, caseSensitive)
  const old = prev.matches[prev.index]
  const from = action?.type === 'replace' ? action.after :
    opening && action.selection ? tr.selection.from :
    old && query === prev.query ? tr.mapping.map(old.from, 1) : 0
  let index = matches.findIndex(item => item.from >= from)
  if (index === -1 && matches.length) index = 0
  const highlights = matches.map(({ from, to }) => Decoration.inline(from, to, { class: 'ed-find-match' }))
  if (index !== -1) highlights.push(active(matches[index]!))
  return {
    query, caseSensitive, matches, index, decorations: DecorationSet.create(tr.doc, highlights),
    mode: opening ? (action.replace ? 'replace' : 'find') : prev.mode ?? 'find',
    focusRequest: prev.focusRequest + Number(opening),
    scrollRequest: prev.scrollRequest + Number(!!action)
  }
}

export function findTransaction(state: EditorState, action: Exclude<FindAction, { type: 'replace' }>) {
  return state.tr.setMeta(key, action).setMeta('addToHistory', false)
}

export function openFind(editor: Editor, replace = false, requestEdit?: () => void) {
  if (editor.isDestroyed || editor.view.composing) return false
  const { state } = editor
  const { $from, $to, empty } = state.selection
  const selection = !findState(state).mode && !empty && $from.sameParent($to) && $from.parent.isTextblock
    ? state.doc.textBetween($from.pos, $to.pos, '', '\n') : ''
  const enableReplace = replace && (editor.isEditable || !!requestEdit)
  if (enableReplace && !editor.isEditable) requestEdit?.()
  editor.view.dispatch(findTransaction(state, { type: 'open', replace: enableReplace,
    selection: selection && !/[\n\r]/.test(selection) ? selection : undefined }))
  return true
}

export function nextMatch(state: EditorState) {
  return findTransaction(state, { type: 'step', delta: 1 })
}

export function prevMatch(state: EditorState) {
  return findTransaction(state, { type: 'step', delta: -1 })
}

function replace(state: EditorState, replacement: string, all: boolean) {
  const { matches, index } = findState(state)
  const current = matches[index]
  if (!current || replacement.includes('\0')) return null
  const tr = closeHistory(state.tr)
  // Original offsets stay valid in reverse order. Use the first matched
  // character's marks, never the stored marks of the unrelated typing cursor.
  for (let i = all ? matches.length - 1 : index; i >= (all ? 0 : index); i--) {
    const { from, to } = matches[i]!
    if (state.doc.textBetween(from, to) === replacement) continue
    if (replacement) tr.replaceWith(from, to, state.schema.text(replacement, state.doc.resolve(from).nodeAfter?.marks))
    else tr.delete(from, to)
  }
  const action: FindAction = { type: 'replace', after: all ? 0 : current.from + replacement.length }
  return tr.setMeta(key, action)
}

export function replaceCurrent(state: EditorState, replacement: string) {
  return replace(state, replacement, false)
}

export function replaceAll(state: EditorState, replacement: string) {
  return replace(state, replacement, true)
}

export const FindReplaceExtension = Extension.create({
  name: 'findReplace',
  addProseMirrorPlugins() {
    return [new Plugin<FindState>({
      key,
      state: { init: () => initial, apply },
      props: { decorations: state => findState(state).decorations }
    })]
  }
})
