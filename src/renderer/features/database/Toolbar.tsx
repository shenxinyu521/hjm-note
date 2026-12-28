import { useEffect, useId, useState, type RefObject } from 'react'
import { ArrowDownUp, BookTemplate, Check, ChevronDown, Columns3, Download, Ellipsis, File, ListFilter, Plus, Redo2, Search, Trash2, Undo2, Upload, X } from 'lucide-react'
import { LayoutGroup, motion, useReducedMotion } from 'motion/react'
import {
  viewTypes, type DatabaseProperty, type DatabaseViewType, type ViewConfig
} from '../../../shared/contracts/database'
import { SPRING_SNAPPY } from '../../motion'
import type { DocumentSummary } from '../../../shared/types'
import { displayTitle } from '../../../shared/text'
import { useDatabase } from './context'
import { CsvTransfer, type CsvActions } from './CsvTransfer'
import { Properties } from './Properties'
import { Filters, Sorts } from './QueryPanels'
import { Button, Choice, Confirm, Editable, Glyph, Popover, viewInfo } from './ui'

export type Panel = 'filter' | 'sort' | 'properties' | 'add-view' | 'settings' | 'template'
export interface ToolbarProps {
  panel: Panel | null
  selectPanel: (panel: Panel | null) => void
  property?: DatabaseProperty | 'new'
  search: string
  setSearch: (text: string) => void
  searchRef: RefObject<HTMLInputElement | null>
  csv: RefObject<CsvActions | null>
  activate: (id: string) => void
}

function RowTemplates({ close }: { close: () => void }) {
  const { session, detail, view } = useDatabase()
  const [templates, setTemplates] = useState<DocumentSummary[]>()
  const [failed, setFailed] = useState(false)
  // createRow has no view parameter. Keep one default shared by all tabs.
  const owner = detail.views.find(item => item.config.rowTemplateDocId) ?? view
  const selected = owner.config.rowTemplateDocId
  useEffect(() => {
    let active = true
    const load = window.hjmnote?.workbench?.listTemplates
    if (!load) { setFailed(true); return }
    void load().then(items => { if (active) setTemplates(items) }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [])
  function bind(rowTemplateDocId: string | null) {
    if (rowTemplateDocId !== (selected ?? null)) session.updateView(owner.id, { rowTemplateDocId })
    close()
  }
  return <div className="db-options db-row-templates">
    <span className="db-menu-head">默认行模板</span>
    <Button className="db-menu-item" aria-pressed={!selected} onClick={() => bind(null)}>
      <File size={15} />空白页面{!selected && <Check size={14} />}
    </Button>
    {templates?.map(template => <Button className="db-menu-item" key={template.id}
      aria-pressed={selected === template.id} onClick={() => bind(template.id)}>
      <Glyph name={template.icon} size={15} /><span className="db-clip">{displayTitle(template.title)}</span>
      {selected === template.id && <Check size={14} />}
    </Button>)}
    <p className="db-hint">{failed ? '暂时无法读取模板，请重新打开。' : !templates ? '正在读取模板…'
      : selected && !templates.some(template => template.id === selected) ? '原模板已移除，请重新选择。'
      : '适用于此数据库各视图中的新记录。'}</p>
  </div>
}

function Settings({ close, activate, csv }: Pick<ToolbarProps, 'activate' | 'csv'> & { close: () => void }) {
  const { session, view, detail, configure } = useDatabase()
  const groups = detail.properties.filter(p => p.type === 'status' || p.type === 'select')
  const dates = detail.properties.filter(p => p.type === 'date')
  const alternatives = detail.views.filter(v => v.id !== view.id)
  return <div className="db-form db-settings">
    <span className="db-label">视图名称</span>
    <Editable className="db-input" label="视图名称" value={view.name} maxLength={100}
      onCommit={name => { if (name.trim()) session.updateView(view.id, {}, name.trim()) }} />
    {view.type === 'board' && <>
      <span className="db-label">按属性分组</span>
      <Choice label="看板分组" placeholder="请添加状态或单选属性" options={groups.map(p => ({ value: p.id, label: p.name }))}
        value={view.config.groupByPropertyId} onChange={groupByPropertyId => configure({ groupByPropertyId })} />
    </>}
    {view.type === 'calendar' && <>
      <span className="db-label">日历依据</span>
      <Choice label="日期属性" placeholder="请添加日期属性" options={dates.map(p => ({ value: p.id, label: p.name }))}
        value={view.config.datePropertyId} onChange={datePropertyId => configure({ datePropertyId })} />
    </>}
    {view.type === 'gallery' && <>
      <span className="db-label">卡片尺寸</span>
      <div className="db-segment">{(['sm', 'md', 'lg'] as const).map((size, index) =>
        <Button key={size} aria-pressed={(view.config.cardSize ?? 'md') === size}
          onClick={() => configure({ cardSize: size })}>{['小', '中', '大'][index]}</Button>)}</div>
    </>}
    <div className="db-transfer-actions">
      <Button className="db-menu-item" onClick={() => { close(); csv.current?.download() }}>
        <Download size={15} />导出当前视图为 CSV
      </Button>
      <Button className="db-menu-item" onClick={() => { close(); csv.current?.choose() }}>
        <Upload size={15} />导入 CSV 记录…
      </Button>
    </div>
    {!!alternatives.length && <Confirm label="删除视图" className="db-btn db-danger" trigger={<><Trash2 size={14} />删除视图</>}
      description="仅删除这个视图，所有记录都会保留。" onConfirm={() => {
        close()
        session.deleteView(view.id)
        activate(alternatives[0]!.id)
      }} />}
  </div>
}

export function defaultConfig(type: DatabaseViewType, fields: DatabaseProperty[]): ViewConfig {
  if (type === 'board') return {
    groupByPropertyId: (fields.find(p => p.type === 'status') ?? fields.find(p => p.type === 'select'))?.id ?? null
  }
  if (type === 'calendar') return { datePropertyId: fields.find(p => p.type === 'date')?.id ?? null }
  if (type === 'gallery') return { cardSize: 'md' }
  if (type === 'list') return {
    visiblePropertyIds: fields.filter(p => ['title', 'status', 'select', 'date'].includes(p.type)).map(p => p.id)
  }
  return {}
}

export function Toolbar({ panel, selectPanel, property, search, setSearch, searchRef, activate, csv }: ToolbarProps) {
  const { session, detail, view, create, result } = useDatabase()
  const reduced = useReducedMotion()
  const layoutId = useId()
  const nFilters = view.config.filter?.conditions.length ?? 0
  const nSorts = view.config.sorts?.length ?? 0

  function trigger(key: Panel) {
    return { open: panel === key, onOpenChange: (open: boolean) => {
      if (open || panel === key) selectPanel(open ? key : null)
    } }
  }

  function add(type: DatabaseViewType) {
    const title = viewInfo[type][0]
    const names = new Set(detail.views.map(v => v.name))
    let name = title
    let index = 1
    while (names.has(name)) name = title + ' ' + ++index
    activate(session.addView({ type, name, config: defaultConfig(type, detail.properties) }))
  }

  return <div className="db-toolbar">
    <div className="db-viewbar">
      <LayoutGroup id={layoutId}>
        <div className="db-tabs" role="tablist" aria-label="数据库视图">
          {detail.views.map((item, index) => {
            const Icon = viewInfo[item.type][1]
            const active = item.id === view.id
            return <motion.button type="button" role="tab" aria-selected={active} tabIndex={active ? 0 : -1} key={item.id}
              whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}
              onClick={() => activate(item.id)}
              onKeyDown={event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const n = detail.views.length
                const target = event.key === 'Home' ? 0 : event.key === 'End' ? n - 1
                  : (index + n + (event.key === 'ArrowRight' ? 1 : -1)) % n
                activate(detail.views[target]!.id)
                event.currentTarget.parentElement?.querySelectorAll('button')[target]?.focus()
              }}>
              <Icon size={15} /><span className="db-clip">{item.name}</span>
              {active && <motion.span className="db-indicator" layoutId="database-view"
                transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
            </motion.button>
          })}
        </div>
      </LayoutGroup>
      <Popover label="添加视图" className="db-btn db-add-view" trigger={<Plus size={16} />} {...trigger('add-view')}>
        {close => <>
          <span className="db-menu-head">添加视图</span>
          {viewTypes.map(type => {
            const [label, Icon] = viewInfo[type]
            return <Button className="db-menu-item" key={type} onClick={() => { close(); add(type) }}>
              <Icon size={15} />{label}
            </Button>
          })}
        </>}
      </Popover>
      <Button label="撤销数据库操作" title="撤销 ⌘Z" disabled={!session.canUndo} onClick={() => session.undo()}>
        <Undo2 size={15} />
      </Button>
      <Button label="重做数据库操作" title="重做 ⌘⇧Z" disabled={!session.canRedo} onClick={() => session.redo()}>
        <Redo2 size={15} />
      </Button>
      <Popover label="默认行模板" placement="bottom-end" {...trigger('template')}
        className="db-btn db-template-trigger" trigger={<><BookTemplate size={15} />
          <span>默认行模板</span>{detail.views.some(item => item.config.rowTemplateDocId) && <i />}</>}>
        {close => <RowTemplates close={close} />}
      </Popover>
      <Popover label="视图设置" placement="bottom-end" trigger={<Ellipsis size={17} />} {...trigger('settings')}>
        {close => <Settings close={close} activate={activate} csv={csv} />}
      </Popover>
    </div>
    <CsvTransfer ref={csv} />
    <div className="db-tools">
      <div className="db-flex db-tools-start">
        <Popover label="筛选" {...trigger('filter')} trigger={<><ListFilter size={15} /><span>筛选</span>
          {!!nFilters && <i className="db-counter">{nFilters}</i>}</>}>
          {() => <Filters />}
        </Popover>
        <Popover label="排序" {...trigger('sort')} trigger={<><ArrowDownUp size={14} /><span>排序</span>
          {!!nSorts && <i className="db-counter">{nSorts}</i>}</>}>
          {() => <Sorts />}
        </Popover>
        <Popover label="属性" panelClass="db-property-panel" {...trigger('properties')}
          trigger={<><Columns3 size={14} /><span>属性</span><ChevronDown size={12} /></>}>
          {close => <Properties initial={property} close={close} />}
        </Popover>
        <span className="db-count db-rows-count" aria-live="polite">{result.rows.length} 条记录</span>
      </div>
      <div className="db-flex db-tools-end">
        <label className="db-search">
          <Search size={14} />
          <input ref={searchRef} value={search} onChange={event => setSearch(event.target.value)}
            placeholder="搜索记录" aria-label="搜索记录" onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.stopPropagation()
                setSearch('')
                event.currentTarget.blur()
              }
            }} />
          {search && <Button label="清除搜索" onClick={() => setSearch('')}><X size={13} /></Button>}
        </label>
        <motion.button type="button" className="db-btn db-primary" aria-label="新建记录"
          whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY} onClick={() => create()}>
          <Plus size={15} /><span>新建</span>
        </motion.button>
      </div>
    </div>
  </div>
}
