import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import type { MenuCommand } from '../shared/ipc'
import { commandIds, commands } from '../shared/commands'
import { App } from './App'
import { SPRING_SNAPPY } from './motion'
import { useWorkspace } from './stores/workspaceStore'
import './styles/globals.css'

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

function runCommand(command: MenuCommand) {
  commitFocusedField()
  useWorkspace.getState().run(command)
}

// Reserve the desktop accelerators before ProseMirror's overlapping keymaps.
function handleKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  const { isMac } = useWorkspace.getState()
  if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey) return
  const punctuation: Record<string, string> = { Backslash: '\\', BracketLeft: '[', BracketRight: ']' }
  const key = (event.shiftKey ? '⇧' : '') + (punctuation[event.code] ?? event.key.toUpperCase())
  const id = commandIds.find(command => commands[command][1] === key)
  if (!id) return
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) runCommand(id)
}

const removeMenu = window.hjmnote.window.onCommand(runCommand)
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
  removeMenu()
  removeClose()
  window.removeEventListener('pagehide', saveOnPageHide)
  window.removeEventListener('keydown', handleKey, true)
  window.removeEventListener('keydown', handleEscape)
})

void useWorkspace.getState().initialize()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user" transition={SPRING_SNAPPY}><App /></MotionConfig>
  </StrictMode>
)
