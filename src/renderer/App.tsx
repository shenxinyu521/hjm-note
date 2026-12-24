import { useEffect, useLayoutEffect, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { AlertCircle, X } from 'lucide-react'
import { useWorkspace } from './stores/workspaceStore'
import { SPRING_PANEL } from './motion'
import { LeftSidebar } from './components/LeftSidebar'
import { Titlebar } from './components/Titlebar'
import { RightInspector } from './components/RightInspector'
import { DocumentStage } from './components/DocumentStage'
import { CommandPalette } from './components/CommandPalette'
import { SearchModal } from './components/SearchModal'
import { VaultSwitcherModal } from './components/VaultSwitcherModal'
import { IconButton } from './components/common'

function useWindowWidth() {
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const update = () => setWidth(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return width
}

export function App() {
  const settings = useWorkspace(state => state.settings)
  const ready = useWorkspace(state => !!state.status)
  const error = useWorkspace(state => state.error)
  const focus = useWorkspace(state => state.focus)
  const modal = useWorkspace(state => state.modal)
  const { initialize, updateSettings } = useWorkspace.getState()
  const reduced = useReducedMotion()
  const showSidebar = settings.sidebarOpen && !focus
  const showInspector = settings.inspectorOpen && !focus
  const [resizing, setResizing] = useState<number | null>(null)
  const maxWidth = Math.min(400, useWindowWidth() - (showInspector ? 704 : 424))
  const clamp = (width: number) => Math.round(Math.max(212, Math.min(width, maxWidth)))
  const sidebarWidth = clamp(resizing ?? settings.sidebarWidth)
  const transition = reduced || resizing !== null ? { duration: 0 } : SPRING_PANEL
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = settings.theme
  }, [settings.theme])

  if (!ready) return <div className="drag flex h-full flex-col items-center justify-center gap-3">
    <strong className="brand">HJM·NOTE</strong>
    <p className="text-secondary">{error || '正在打开本地知识库…'}</p>
    {error && <button className="action" onClick={() => void initialize()}>重试</button>}
  </div>

  return <div className="workspace" data-resizing={resizing !== null}>
    <motion.div className="side-frame" initial={false} animate={{ width: showSidebar ? sidebarWidth : 0 }}
      transition={transition} inert={!showSidebar}>
      <div style={{ width: sidebarWidth }} className="h-full">
        <LeftSidebar />
      </div>
      {showSidebar && <div role="separator" aria-orientation="vertical" aria-label="调整侧边栏宽度"
        aria-valuemin={212} aria-valuemax={maxWidth} aria-valuenow={sidebarWidth} tabIndex={0}
        className="resize-handle no-drag"
        onDoubleClick={() => updateSettings({ sidebarWidth: 256 })}
        onKeyDown={event => {
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault()
            updateSettings({ sidebarWidth: clamp(sidebarWidth + (event.key === 'ArrowLeft' ? -8 : 8)) })
          }
        }}
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId)
          setResizing(sidebarWidth)
        }}
        onPointerMove={event => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) setResizing(clamp(event.clientX))
        }}
        onPointerUp={event => {
          event.currentTarget.releasePointerCapture(event.pointerId)
          if (resizing !== null) updateSettings({ sidebarWidth })
          setResizing(null)
        }}
        onPointerCancel={() => setResizing(null)} />}
    </motion.div>
    <div className="flex min-w-0 grow flex-col">
      <Titlebar showSidebar={showSidebar} showInspector={showInspector} />
      <div className="flex min-h-0 grow">
        <DocumentStage />
        <motion.div className="inspector-frame" initial={false} animate={{ width: showInspector ? 280 : 0 }}
          transition={transition} inert={!showInspector}>
          <RightInspector />
        </motion.div>
      </div>
    </div>
    {modal === 'search' ? <SearchModal /> : modal === 'vault' ? <VaultSwitcherModal /> :
      modal && <CommandPalette key={modal} mode={modal} />}
    {error && modal !== 'vault' && <div className="error-toast" role="alert">
      <AlertCircle size={16} />{error}
      <IconButton label="关闭提示" onClick={() => useWorkspace.setState({ error: null })}><X size={15} /></IconButton>
    </div>}
  </div>
}
