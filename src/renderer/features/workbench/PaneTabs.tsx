import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  ArrowLeft, ArrowLeftToLine, ArrowRight, ArrowRightToLine, CheckSquare, Columns2, Ellipsis, FileText, LayoutTemplate, MoveRight, Network,
  PanelsTopLeft, Plus, Rows2, SquareSplitHorizontal, Table2, Trash2, X, type LucideIcon
} from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { listLeaves, type PaneLeaf, type PaneTab } from '../../../shared/contracts/workbench'
import { SPRING_PANEL, SPRING_SNAPPY } from '../../motion'
import { canGoBack, canGoForward, useHistoryStore } from './historyStore'
import type { SplitStore } from './splitStore'

const kinds: Record<PaneTab['kind'], [LucideIcon, string]> = {
  document: [FileText, '未命名文档'], database: [Table2, '多维数据库'], graph: [Network, '知识图谱'],
  tasks: [CheckSquare, '今日与待办'], canvas: [PanelsTopLeft, '画布'], trash: [Trash2, '回收站'], templates: [LayoutTemplate, '模板']
}

export interface TabDrag { paneId: string; tabId: string; index: number }

interface PaneTabsProps {
  pane: PaneLeaf
  panelId: string
  store: SplitStore
  drag: RefObject<TabDrag | null>
  insert: number | null
  multiple: boolean
  trafficLightClearance?: boolean
  leading?: ReactNode
  trailing?: ReactNode
  onNewTab?: (paneId: string) => void
  onNavigateHistory?: (paneId: string, direction: 'back' | 'forward') => void
}

interface MenuAt { x: number; y: number; tab?: PaneTab; trigger: HTMLElement }

function TabMenu({ at, onClose, pane, store, multiple, onNewTab }: Pick<PaneTabsProps,
  'pane' | 'store' | 'multiple' | 'onNewTab'> & { at: MenuAt; onClose: () => void }) {
  const reduced = useReducedMotion()
  const { layout, split, closeTab, closeGroup, closePane, moveTab } = store.getState()
  const { tab } = at
  const index = pane.tabs.findIndex(item => item.id === tab?.id)
  const others = listLeaves(layout).filter(item => item.id !== pane.id)

  function item(Icon: LucideIcon, label: string, run: () => void, disabled = false, key = label) {
    return <Menu.Item className="wb-menu-item" key={key} onSelect={run} disabled={disabled}>
      <Icon size={15} /><span className="wb-clip">{label}</span>
    </Menu.Item>
  }

  return <Menu.Root open modal={false} onOpenChange={open => { if (!open) onClose() }}>
    <Menu.Trigger className="wb-menu-anchor" tabIndex={-1} aria-hidden style={{ left: at.x, top: at.y }} />
    <Menu.Portal>
      <Menu.Content aria-label="标签操作" align="start" sideOffset={4} collisionPadding={8}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (at.trigger.isConnected) at.trigger.focus({ preventScroll: true })
        }} asChild>
        <motion.div className="wb-menu" initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }} transition={SPRING_SNAPPY}>
          {onNewTab && item(Plus, '新建标签页', () => onNewTab(pane.id))}
          {item(Columns2, '向右分屏', () => split('horizontal', pane.id, tab))}
          {item(Rows2, '向下分屏', () => split('vertical', pane.id, tab))}
          {tab && <>
            <Menu.Separator className="wb-menu-line" />
            {item(ArrowLeftToLine, '向左移动标签', () => moveTab(pane.id, pane.id, tab.id, index - 1), index === 0)}
            {item(ArrowRightToLine, '向右移动标签', () => moveTab(pane.id, pane.id, tab.id, index + 1),
              index === pane.tabs.length - 1)}
            {others.map((leaf, i) => {
              const title = leaf.tabs.find(entry => entry.id === leaf.activeTabId)?.title
              return item(MoveRight, '移到分屏 · ' + (title || i + 1), () => moveTab(pane.id, leaf.id, tab.id),
                false, leaf.id)
            })}
            <Menu.Separator className="wb-menu-line" />
            {item(X, '关闭标签页', () => closeTab(tab.id, pane.id))}
            {item(SquareSplitHorizontal, '关闭其他标签', () => closeGroup(pane.id, tab.id, 'others'),
              pane.tabs.length === 1)}
            {item(ArrowRightToLine, '关闭右侧标签', () => closeGroup(pane.id, tab.id, 'right'),
              index === pane.tabs.length - 1)}
          </>}
          {multiple && item(X, '关闭分屏', () => closePane(pane.id))}
        </motion.div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

export function PaneTabs({ pane, panelId, store, drag, insert, multiple, trafficLightClearance, leading, trailing, onNewTab, onNavigateHistory }: PaneTabsProps) {
  const rail = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<MenuAt | null>(null)
  const reduced = useReducedMotion()
  const { closeTab, closePane, openTab, split } = store.getState()
  const current = pane.tabs.find(tab => tab.id === pane.activeTabId)
  const history = useHistoryStore(state => state.panes[pane.id])
  const back = !!history && canGoBack(history)
  const forward = !!history && canGoForward(history)

  useLayoutEffect(() => {
    rail.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [pane.tabs, pane.activeTabId, trafficLightClearance])

  function showMenu(trigger: HTMLElement, tab?: PaneTab) {
    const rect = trigger.getBoundingClientRect()
    setMenu({ x: rect.left, y: rect.bottom, tab, trigger })
  }

  return <motion.header className="wb-strip titlebar" initial={false}
    animate={{ paddingLeft: trafficLightClearance ? 78 : 4 }} transition={reduced ? { duration: 0 } : SPRING_PANEL}>
    {leading}
    {onNavigateHistory && <div className="wb-history-nav flex shrink-0 items-center" role="group" aria-label="浏览历史">
      <button type="button" className="wb-icon wb-history-button" aria-label="后退" title="后退"
        disabled={!back} onClick={() => onNavigateHistory(pane.id, 'back')}><ArrowLeft size={14} /></button>
      <button type="button" className="wb-icon wb-history-button" aria-label="前进" title="前进"
        disabled={!forward} onClick={() => onNavigateHistory(pane.id, 'forward')}><ArrowRight size={14} /></button>
    </div>}
    <div className="wb-tabs" role="tablist" aria-label="打开的标签页" ref={rail}
      onWheel={event => { if (rail.current && !event.deltaX) rail.current.scrollLeft += event.deltaY }}>
      {pane.tabs.map((tab, index) => {
        const selected = tab.id === pane.activeTabId
        const [Glyph, fallback] = kinds[tab.kind]
        const name = tab.title?.trim() || fallback
        return <div key={tab.id} data-wb-tab={index} className="wb-tab" data-selected={selected}
          data-insert={insert === index ? 'before' : insert === pane.tabs.length && index === insert - 1 ? 'after' : undefined}
          draggable onDragStart={event => {
            drag.current = { paneId: pane.id, tabId: tab.id, index }
            event.dataTransfer.setData('application/x-hjmnote-tab', tab.id)
            event.dataTransfer.effectAllowed = 'move'
          }}
          onContextMenu={event => {
            event.preventDefault()
            const trigger = event.currentTarget.querySelector<HTMLElement>('[role="tab"]')!
            setMenu({ x: event.clientX, y: event.clientY, tab, trigger })
          }}
          onAuxClick={event => { if (event.button === 1) closeTab(tab.id, pane.id) }}>
          {selected && <motion.span className="wb-tab-fill" layoutId={'wb-tab-' + pane.id}
            transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
          <button type="button" role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} title={name}
            aria-controls={panelId} aria-haspopup="menu" onClick={() => openTab(tab, pane.id)}
            onKeyDown={event => {
              let next = index
              switch (event.key) {
                case 'ArrowLeft': next--; break
                case 'ArrowRight': next++; break
                case 'Home': next = 0; break
                case 'End': next = pane.tabs.length - 1; break
                case 'Delete':
                case 'Backspace': {
                  closeTab(tab.id, pane.id)
                  event.preventDefault()
                  return
                }
                case 'F10':
                case 'ContextMenu':
                  if (event.key === 'F10' && !event.shiftKey) return
                  event.preventDefault()
                  showMenu(event.currentTarget, tab)
                  return
                default: return
              }
              event.preventDefault()
              const target = (next + pane.tabs.length) % pane.tabs.length
              openTab(pane.tabs[target]!, pane.id)
              rail.current?.querySelectorAll<HTMLElement>('[role="tab"]')[target]?.focus()
            }}>
            <Glyph size={14} /><span className="wb-clip">{name}</span>
          </button>
          <button type="button" className="wb-icon wb-tab-close" tabIndex={selected ? 0 : -1}
            aria-label={'关闭标签页 ' + name} onClick={() => closeTab(tab.id, pane.id)}><X size={13} /></button>
        </div>
      })}
    </div>
    <div className="wb-tab-tools">
      {onNewTab && <button className="wb-icon" aria-label="新建标签页" title="新建标签页"
        onClick={() => onNewTab(pane.id)}><Plus size={15} /></button>}
      <button className="wb-icon" aria-label="向右分屏" title="向右分屏"
        onClick={() => split('horizontal', pane.id)}><Columns2 size={15} /></button>
      <button className="wb-icon" aria-label="向下分屏" title="向下分屏"
        onClick={() => split('vertical', pane.id)}><Rows2 size={15} /></button>
      {!current && multiple && <button className="wb-icon" aria-label="关闭分屏" title="关闭分屏"
        onClick={() => closePane(pane.id)}><X size={15} /></button>}
      <button className="wb-icon wb-tab-overflow" aria-label="标签操作" aria-haspopup="menu" aria-expanded={!!menu}
        onClick={event => showMenu(event.currentTarget, current)}><Ellipsis size={16} /></button>
    </div>
    {trailing}
    {menu && <TabMenu at={menu} onClose={() => setMenu(null)} pane={pane} store={store} multiple={multiple} onNewTab={onNewTab} />}
  </motion.header>
}
