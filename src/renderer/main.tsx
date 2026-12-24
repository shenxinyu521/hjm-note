import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { commandIds, commands } from '../shared/commands'
import { App } from './App'
import { SPRING_SNAPPY } from './motion'
import { useWorkspace } from './stores/workspaceStore'
import './styles/globals.css'

function handleKey(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return
  const { isMac, run, focus, modal, editing } = useWorkspace.getState()
  if (event.key === 'Escape' && !modal && !document.querySelector('[role="menu"]')) {
    if (editing) run('edit')
    else if (focus) run('focus')
    return
  }
  if (!(isMac ? event.metaKey : event.ctrlKey) || event.altKey) return
  const punctuation: Record<string, string> = { Backslash: '\\', BracketLeft: '[', BracketRight: ']' }
  const key = (event.shiftKey ? '⇧' : '') + (punctuation[event.code] ?? event.key.toUpperCase())
  const id = commandIds.find(command => commands[command][1] === key)
  if (!id) return
  event.preventDefault()
  if (!event.repeat) run(id)
}

const removeMenu = window.hjmnote.window.onCommand(command => useWorkspace.getState().run(command))
const removeClose = window.hjmnote.window.onRequestClose(async () => {
  const saved = await useWorkspace.getState().flush()
  window.hjmnote.window.confirmClose(saved)
})
window.addEventListener('keydown', handleKey)
if (import.meta.hot) import.meta.hot.dispose(() => {
  removeMenu()
  removeClose()
  window.removeEventListener('keydown', handleKey)
})

void useWorkspace.getState().initialize()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user" transition={SPRING_SNAPPY}><App /></MotionConfig>
  </StrictMode>
)
