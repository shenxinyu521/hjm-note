import { useLayoutEffect, useRef } from 'react'
import { Maximize, Minimize, PanelLeft, PanelRight, Plus, X } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { displayTitle } from '../../shared/text'
import { SPRING_PANEL, SPRING_SNAPPY } from '../motion'
import { useWorkspace } from '../stores/workspaceStore'
import { IconButton, PageIcon } from './common'

export function Titlebar({ showSidebar, showInspector }: { showSidebar: boolean; showInspector: boolean }) {
  const isMac = useWorkspace(state => state.isMac)
  const activeId = useWorkspace(state => state.activeId)
  const tabs = useWorkspace(state => state.tabs)
  const docs = useWorkspace(state => state.docs)
  const focus = useWorkspace(state => state.focus)
  const { run, open, closeTab } = useWorkspace.getState()
  const rail = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()
  useLayoutEffect(() => {
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId, tabs, showSidebar, showInspector])

  return <motion.header className="titlebar drag" initial={false}
    animate={{ paddingLeft: !showSidebar && isMac ? 78 : 8 }}
    transition={reduced ? { duration: 0 } : SPRING_PANEL}>
    {!showSidebar && <IconButton label="展开侧边栏" hotkey="sidebar" onClick={() => run('sidebar')}>
      <PanelLeft size={16} />
    </IconButton>}
    <div className="tab-scroller no-drag" ref={rail} role="navigation" aria-label="打开的标签页"
      onWheel={event => { if (rail.current && !event.deltaX) rail.current.scrollLeft += event.deltaY }}>
      {tabs.map(id => {
        const doc = docs.find(item => item.id === id)
        if (!doc) return null
        const selected = id === activeId
        const name = displayTitle(doc.title)
        return <div key={id} className="doc-tab" data-selected={selected}
          onAuxClick={event => { if (event.button === 1) closeTab(id) }}>
          {selected && <motion.span layoutId="active-tab" className="tab-fill"
            transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
          <button aria-current={selected ? 'page' : undefined} className="tab-name" title={name}
            onClick={() => { if (!selected) void open(id) }}>
            <PageIcon icon={doc.icon} size={14} /><span className="truncate">{name}</span>
          </button>
          <IconButton label={'关闭标签页 ' + name} className="tab-close" onClick={() => closeTab(id)}>
            <X size={13} />
          </IconButton>
        </div>
      })}
    </div>
    <IconButton label="新建标签页" hotkey="new" onClick={() => run('new')}><Plus size={17} /></IconButton>
    <div className="min-w-5 grow" />
    <IconButton label={focus ? '退出专注模式' : '专注模式'} hotkey="focus" active={focus}
      onClick={() => run('focus')}>{focus ? <Minimize size={16} /> : <Maximize size={15} />}</IconButton>
    <IconButton label={showInspector ? '收起检查器' : '展开检查器'} hotkey="inspector"
      aria-pressed={showInspector} onClick={() => run('inspector')}><PanelRight size={17} /></IconButton>
  </motion.header>
}
