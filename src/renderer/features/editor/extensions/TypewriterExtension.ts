import { Extension, type Editor } from '@tiptap/react'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { editorScroller, scrollBehavior } from '../navigation'

const key = new PluginKey<boolean>('typewriter')

export function typewriterEnabled(state: EditorState) {
  return key.getState(state) ?? false
}

export function setTypewriterMode(state: EditorState, enabled: boolean) {
  return state.tr.setMeta(key, enabled).setMeta('addToHistory', false)
}

export function toggleTypewriter(editor: Editor) {
  if (!editor.isEditable || editor.view.composing) return false
  editor.view.dispatch(setTypewriterMode(editor.state, !typewriterEnabled(editor.state)))
  return editor.commands.focus()
}

export function spotlight(state: EditorState) {
  if (!typewriterEnabled(state)) return null
  const { doc, selection } = state
  const { $head } = selection
  const from = $head.depth ? $head.before(1) : selection.from
  const node = doc.nodeAt(from)
  return node && DecorationSet.create(doc, [
    Decoration.node(from, from + node.nodeSize, { class: 'ed-spotlight-active' })
  ])
}

function typewriterView(view: EditorView) {
  let scroller: HTMLElement | undefined
  let resize: ResizeObserver | undefined
  let frame = 0
  function center() {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!scroller || view.isDestroyed || view.composing || !view.state.selection.empty) return
      const cursor = view.coordsAtPos(view.state.selection.head)
      const top = scroller === document.documentElement ? 0 : scroller.getBoundingClientRect().top
      const delta = (cursor.top + cursor.bottom - scroller.clientHeight) / 2 - top
      if (Math.abs(delta) > 3) scroller.scrollBy({ top: delta, behavior: scrollBehavior() })
    })
  }
  function measure() {
    if (!scroller) return
    // Leave enough scroll range for the very first and very last lines.
    view.dom.parentElement?.style.setProperty('--ed-focus-space', Math.max(0, scroller.clientHeight / 2 - 16) + 'px')
    center()
  }
  function stop() {
    cancelAnimationFrame(frame)
    resize?.disconnect()
    view.dom.removeEventListener('compositionend', center)
    view.dom.removeEventListener('focus', center)
    view.dom.parentElement?.style.removeProperty('--ed-focus-space')
    scroller = undefined
  }
  return {
    update(current: EditorView, previous: EditorState) {
      if (!typewriterEnabled(current.state) || !current.editable) {
        if (scroller) stop()
        return
      }
      if (!scroller) {
        scroller = editorScroller(current.dom)
        resize = new ResizeObserver(measure)
        resize.observe(scroller)
        current.dom.addEventListener('compositionend', center)
        current.dom.addEventListener('focus', center)
        measure()
      } else if (current.hasFocus() && (previous.doc !== current.state.doc ||
        !previous.selection.eq(current.state.selection))) center()
    },
    destroy: stop
  }
}

export const TypewriterExtension = Extension.create({
  name: 'typewriter',
  addKeyboardShortcuts() {
    return { 'Mod-Alt-t': () => toggleTypewriter(this.editor) }
  },
  addProseMirrorPlugins() {
    return [new Plugin<boolean>({
      key,
      state: { init: () => false, apply: (tr, value) => tr.getMeta(key) ?? value },
      props: {
        attributes: state => ({ class: typewriterEnabled(state) ? 'ed-typewriter' : '' }),
        decorations: spotlight,
        handleScrollToSelection: view => typewriterEnabled(view.state) && view.editable && view.state.selection.empty
      },
      view: typewriterView
    })]
  }
})
