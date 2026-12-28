// The host reserves ⌘⇧L for theme switching in a window capture listener.
// Install this small, scoped handler with the eagerly loaded canvas session.
// Unmounted boards, text editors and empty selections keep the host shortcut.
const bindings = new WeakMap<Element, () => void>()

export function bindLockShortcut(board: Element, toggle: () => void) {
  bindings.set(board, toggle)
  return () => { bindings.delete(board) }
}

function lockShortcut(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey ||
      (event.code !== 'KeyL' && event.key.toLowerCase() !== 'l') || event.defaultPrevented ||
      event.isComposing || event.keyCode === 229) return
  const target = event.target
  if (!(target instanceof Element) || target.closest('[data-cv-input],input,textarea,[contenteditable]')) return
  const board = target.closest('.cv-board')
  const toggle = board && bindings.get(board)
  if (!toggle) return
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) toggle()
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('keydown', lockShortcut, true)
  import.meta.hot?.dispose(() => window.removeEventListener('keydown', lockShortcut, true))
}
