import { memo, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react'
import { animate, AnimatePresence, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react'
import { PanelsTopLeft, X } from 'lucide-react'
import type { PaneLeaf, PaneSplit, PaneTab, SplitNode } from '../../../shared/contracts/workbench'
import { createInitialLayout, findLeaf } from '../../../shared/contracts/workbench'
import { SPRING_PANEL, SPRING_SNAPPY } from '../../motion'
import { errorMessage, workbenchApi } from './api'
import { PaneTabs, type TabDrag } from './PaneTabs'
import { persistSplitLayout, useSplitStore, type SplitStore } from './splitStore'

export interface SplitWorkbenchProps {
  renderTabContent: (tab: PaneTab, isActivePane: boolean) => ReactNode
  renderEmptyPane?: (paneId: string) => ReactNode
  onNewTab?: (paneId: string) => void
  onNavigateHistory?: (paneId: string, direction: 'back' | 'forward') => void
  store?: SplitStore
  /** Supplying the current vault enables SQLite-backed layout persistence. */
  vaultId?: string
  /** Set only when the workbench itself occupies the macOS title rail. */
  trafficLightClearance?: boolean
  leading?: ReactNode
  trailing?: ReactNode
}

interface BranchProps extends SplitWorkbenchProps {
  store: SplitStore
  drag: RefObject<TabDrag | null>
  multiple: boolean
}

const Leaf = memo(function Leaf({ pane, store, drag, multiple, renderTabContent, renderEmptyPane,
  trafficLightClearance, leading, trailing, onNewTab, onNavigateHistory }: BranchProps & { pane: PaneLeaf }) {
  const active = store(state => state.activePaneId === pane.id)
  const selected = pane.tabs.find(tab => tab.id === pane.activeTabId)
  const [insert, setInsert] = useState<number | null>(null)
  const focus = () => store.getState().focusPane(pane.id)
  const panelId = 'wb-panel-' + pane.id
  const dropping = insert !== null
  useEffect(() => {
    if (!dropping) return
    const cancel = () => setInsert(null)
    window.addEventListener('dragend', cancel)
    return () => window.removeEventListener('dragend', cancel)
  }, [dropping])

  function target(event: DragEvent) {
    const hit = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-wb-tab]') : null
    if (!hit) return pane.tabs.length
    const rect = hit.getBoundingClientRect()
    return Number(hit.dataset.wbTab) + Number(event.clientX >= rect.left + rect.width / 2)
  }

  return <section className="wb-leaf" data-active={active} data-multiple={multiple}
    aria-label={selected?.title || '分屏'} data-dropping={dropping}
    onPointerDownCapture={focus} onFocusCapture={focus}
    onDragOver={event => {
      if (!drag.current) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setInsert(target(event))
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setInsert(null)
    }}
    onDrop={event => {
      const source = drag.current
      if (!source) return
      event.preventDefault()
      const index = target(event)
      const adjust = source.paneId === pane.id && source.index < index
      drag.current = null
      setInsert(null)
      store.getState().moveTab(source.paneId, pane.id, source.tabId, index - Number(adjust))
    }}>
    <PaneTabs pane={pane} panelId={panelId} store={store} drag={drag} insert={insert} multiple={multiple}
      trafficLightClearance={trafficLightClearance} leading={leading} trailing={trailing}
      onNewTab={onNewTab} onNavigateHistory={onNavigateHistory} />
    <div id={panelId} className="wb-content" role="tabpanel" aria-label={selected?.title || '页面内容'}
      tabIndex={0} key={selected?.id ?? pane.id}>
      {selected ? renderTabContent(selected, active) : renderEmptyPane?.(pane.id) ??
        <div className="wb-blank"><PanelsTopLeft size={24} strokeWidth={1.4} />
          <span>拖入标签页，或从文档树打开页面</span>
          <span><kbd>⌘O</kbd> 快速切换　<kbd>⌘K</kbd> 命令面板</span>
        </div>}
    </div>
  </section>
})

function Branch({ node, ...props }: BranchProps & { node: SplitNode }) {
  return node.type === 'leaf' ? <Leaf key={node.id} pane={node} {...props} /> :
    <Split key={node.id} split={node} {...props} />
}

function Split({ split, ...props }: BranchProps & { split: PaneSplit }) {
  const horizontal = split.direction === 'horizontal'
  const fraction = useMotionValue(split.ratio)
  const rest = useTransform(fraction, value => 1 - value)
  const reduced = useReducedMotion()
  const [dragging, setDragging] = useState(false)
  const track = useRef<HTMLDivElement>(null)
  const gesture = useRef<{ start: number; length: number; ratio: number } | null>(null)
  const commit = (value: number) => props.store.getState().setRatio(split.id, value)

  useLayoutEffect(() => {
    const controls = animate(fraction, split.ratio, reduced ? { duration: 0 } : SPRING_PANEL)
    return () => controls.stop()
  }, [fraction, reduced, split.ratio])

  function cancel() {
    if (!gesture.current) return
    gesture.current = null
    setDragging(false)
    fraction.set(split.ratio)
  }

  return <div className="wb-split" ref={track} data-direction={split.direction} data-resizing={dragging}>
    <motion.div className="wb-part" style={{ flexGrow: fraction }}>
      <Branch node={split.first} {...props} trailing={horizontal ? undefined : props.trailing} />
    </motion.div>
    <div role="separator" className="wb-sash" tabIndex={0} aria-label={horizontal ? '调整左右分屏' : '调整上下分屏'}
      aria-orientation={horizontal ? 'vertical' : 'horizontal'} aria-valuemin={15} aria-valuemax={85}
      aria-valuenow={Math.round(split.ratio * 100)} title="拖动调整大小，双击均分"
      onDoubleClick={() => commit(.5)}
      onKeyDown={event => {
        const step = event.shiftKey ? .1 : .025
        const key = event.key
        if (key === 'Escape') { cancel(); return }
        if (key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) commit(split.ratio - step)
        else if (key === (horizontal ? 'ArrowRight' : 'ArrowDown')) commit(split.ratio + step)
        else if (key === 'Home') commit(.15)
        else if (key === 'End') commit(.85)
        else if (key === 'Enter') commit(.5)
        else return
        event.preventDefault()
      }}
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0 || !track.current) return
        const rect = track.current.getBoundingClientRect()
        fraction.stop()
        gesture.current = {
          start: horizontal ? event.clientX : event.clientY,
          length: Math.max(1, (horizontal ? rect.width : rect.height) - 1),
          ratio: fraction.get()
        }
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragging(true)
      }}
      onPointerMove={event => {
        const down = gesture.current
        if (!down || !event.currentTarget.hasPointerCapture(event.pointerId)) return
        const delta = (horizontal ? event.clientX : event.clientY) - down.start
        // Keep frame-by-frame updates off React and out of the persistence queue.
        fraction.set(Math.min(.85, Math.max(.15, down.ratio + delta / down.length)))
      }}
      onPointerUp={event => {
        if (!gesture.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
        gesture.current = null
        event.currentTarget.releasePointerCapture(event.pointerId)
        setDragging(false)
        commit(fraction.get())
      }}
      onLostPointerCapture={cancel} onPointerCancel={cancel} />
    <motion.div className="wb-part" style={{ flexGrow: rest }}>
      <Branch node={split.second} {...props} trafficLightClearance={false} leading={undefined}
        trailing={horizontal ? props.trailing : undefined} />
    </motion.div>
  </div>
}

const vaults = new WeakMap<SplitStore, string>()

export function SplitWorkbench({ store = useSplitStore, vaultId, ...props }: SplitWorkbenchProps) {
  const layout = store(state => state.layout)
  const drag = useRef<TabDrag | null>(null)
  const frame = useRef<HTMLDivElement>(null)
  const focusAfterKey = useRef(false)
  const reduced = useReducedMotion()
  const [error, setError] = useState<{ message: string; retry?: () => void }>()
  useLayoutEffect(() => {
    if (!focusAfterKey.current) return
    focusAfterKey.current = false
    // Closing the final tab can remove the entire original pane.
    const pane = frame.current?.querySelector('.wb-leaf[data-active=true]')
    pane?.querySelector<HTMLElement>('[role=tab][aria-selected=true], .wb-content')?.focus({ preventScroll: true })
  }, [layout])
  useLayoutEffect(() => {
    setError(undefined)
    if (!vaultId) return
    if (vaults.has(store) && vaults.get(store) !== vaultId) {
      const empty = createInitialLayout()
      store.setState({ layout: empty, activePaneId: empty.id })
    }
    vaults.set(store, vaultId)
    const report = (reason: unknown, retry?: () => void) => setError({ message: errorMessage(reason), retry })
    try { return persistSplitLayout(store, vaultId, workbenchApi(), report, () => setError(undefined)) }
    catch (reason) { report(reason) }
  }, [store, vaultId])

  return <div className="wb-workbench" ref={frame} onDragEndCapture={() => { drag.current = null }}
    onKeyDownCapture={event => {
      if (event.target instanceof Element && event.target.matches('[role=tab]') &&
        (event.key === 'Delete' || event.key === 'Backspace')) focusAfterKey.current = true
    }}
    onKeyDown={event => {
      if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.defaultPrevented || event.nativeEvent.isComposing) return
      if (event.target instanceof Element && event.target.closest('[role=dialog],[role=alertdialog],[role=menu]')) return
      const state = store.getState()
      if (event.shiftKey && ['BracketLeft', 'BracketRight'].includes(event.code)) {
        state.stepTab(event.code === 'BracketLeft' ? -1 : 1)
      } else if (!event.shiftKey && event.code === 'KeyW') {
        const pane = findLeaf(state.layout, state.activePaneId)
        if (pane?.activeTabId) state.closeTab(pane.activeTabId)
        else if (pane) state.closePane(pane.id)
      } else return
      focusAfterKey.current = state.layout !== store.getState().layout
      event.preventDefault()
    }}>
    <Branch node={layout} store={store} multiple={layout.type === 'split'} drag={drag} {...props} />
    <AnimatePresence>
      {error && <motion.div className="wb-notice" role="alert"
        initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
        <span>{error.message}</span>
        {error.retry && <button className="wb-action" onClick={error.retry}>重试保存</button>}
        <button className="wb-icon" aria-label="关闭提示" onClick={() => setError(undefined)}><X size={14} /></button>
      </motion.div>}
    </AnimatePresence>
  </div>
}
