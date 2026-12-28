import type { MenuCommand } from '../shared/ipc'
import { commandIds, commands } from '../shared/commands'
import { useWorkspace } from './stores/workspaceStore'
export { App } from './App'

function handleEscape(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  const { run, focus, modal, editing } = useWorkspace.getState()
  if (event.key === 'Escape' && !modal && !document.querySelector('[role="menu"],[role="dialog"],[role="alertdialog"]')) {
    if (editing) run('edit')
    else if (focus) run('focus')
    return
  }
}

// Native menu accelerators can switch tabs without dispatching a normal focus change.
function commitFocusedField() {
  const field = document.activeElement
  if (field instanceof HTMLElement && field.hasAttribute('data-commit-on-blur')) field.blur()
}

export function runCommand(command: MenuCommand) {
  if (document.querySelector('[data-recording]')) return
  // Preserve CSS drafts, in-progress transfers, cloud dialogs and restore confirmations.
  if (document.querySelector('.ds-surface, .pt-dialog, .sync-dialog') && command !== 'quickCapture') return
  commitFocusedField()
  useWorkspace.getState().run(command)
}

// Reserve the desktop accelerators before ProseMirror's overlapping keymaps.
function handleKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  const { isMac } = useWorkspace.getState()
  if (!(isMac ? event.metaKey : event.ctrlKey) || (event.target instanceof Element &&
      event.target.closest('[data-recording], .ds-surface, .pt-dialog, .sync-dialog, .va-drawer, .ai-inline-layer'))) return
  if (event.code === 'KeyD' && !event.shiftKey && event.target instanceof Element &&
      event.target.closest('.cv-stage')) return
  const punctuation: Record<string, string> = { Backslash: '\\', BracketLeft: '[', BracketRight: ']' }
  const key = (event.altKey ? '⌥' : '') + (event.shiftKey ? '⇧' : '') +
    (punctuation[event.code] ?? (event.code.startsWith('Key') ? event.code.slice(3) : event.key.toUpperCase()))
  const id = commandIds.find(command => commands[command][1] === key)
  if (!id || id === 'quickCapture') return
  if (id === 'find' && event.target instanceof Element && event.target.closest('.db-workspace')) return
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) runCommand(id)
}

const removeClose = window.hjmnote.window.onRequestClose(async () => {
  commitFocusedField()
  const saved = await useWorkspace.getState().flush()
  window.hjmnote.window.confirmClose(saved)
})
// Reload and dev-server navigation bypass Electron's native close handshake.
const saveOnPageHide = () => {
  commitFocusedField()
  void useWorkspace.getState().flush()
}
window.addEventListener('pagehide', saveOnPageHide)
window.addEventListener('keydown', handleKey, true)
window.addEventListener('keydown', handleEscape)
if (import.meta.hot) import.meta.hot.dispose(() => {
  removeClose()
  window.removeEventListener('pagehide', saveOnPageHide)
  window.removeEventListener('keydown', handleKey, true)
  window.removeEventListener('keydown', handleEscape)
})

export const initialized = useWorkspace.getState().initialize()
