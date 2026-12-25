import './styles/globals.css'
import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { isQuickCaptureRoute, QuickCaptureSurface } from './features/desktop/QuickCaptureSurface'
import { SPRING_SNAPPY } from './motion'

const root = createRoot(document.getElementById('root')!)
function mount(content: ReactNode) {
  root.render(<StrictMode>
    <MotionConfig reducedMotion="user" transition={SPRING_SNAPPY}>{content}</MotionConfig>
  </StrictMode>)
}

if (isQuickCaptureRoute()) {
  mount(<QuickCaptureSurface standalone />)
} else {
  // The panel never initializes a second store, vault layout or close handshake.
  const studio = import('./workspace')
  const off = window.hjmnote.window.onCommand(async command => {
    const workspace = await studio
    await workspace.initialized
    workspace.runCommand(command)
  })
  if (import.meta.hot) import.meta.hot.dispose(off)
  void studio.then(({ App }) => mount(<App />))
}
