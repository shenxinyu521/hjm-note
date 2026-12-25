import { useMemo, useRef, useState, type PointerEvent } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { motion, useReducedMotion } from 'motion/react'
import { useTable } from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ArrowUpRight, Check, Plus, Settings2, X } from 'lucide-react'
import type { DatabaseProperty, DatabaseRowRecord, SortRule, Summary } from '../../../../shared/contracts/database'
import { cellValue } from '../../../../shared/formula'
import { SPRING_SNAPPY } from '../../../motion'
import { CellEditor, formatNumber } from '../Cell'
import { useDatabase } from '../context'
import { aggregationNames, Button, Editable, fieldInfo, Glyph, Popover } from '../ui'

const ROW_HEIGHT = 38
function baseWidth(field: DatabaseProperty) {
  switch (field.type) {
    case 'title': return 248
    case 'text': case 'url': case 'email': case 'multi_select': case 'relation': return 180
    case 'checkbox': return 96
    case 'number': return 108
    default: return 132
  }
}

function ColumnMenu({ field }: { field: DatabaseProperty }) {
  const { view, configure, manage, session } = useDatabase()
  const sorts = view.config.sorts ?? []
  const sort = sorts.find(item => item.propertyId === field.id)
  const Icon = fieldInfo[field.type][1]
  function change(direction?: SortRule['direction']) {
    const remaining = sorts.filter(item => item !== sort)
    configure({ sorts: direction ? [{ propertyId: field.id, direction }, ...remaining] : remaining })
  }
  return <Popover label={field.name + '列设置'} className="db-btn db-column-menu"
    trigger={<><Icon size={14} /><span className="db-clip">{field.name}</span>
      {sort && (sort.direction === 'asc' ? <ArrowUp size={13} /> : <ArrowDown size={13} />)}</>}>
    {close => <>
      <div className="db-column-name"><Editable className="db-input" value={field.name} label="列名称" maxLength={100}
        onCommit={name => { if (name.trim()) session.updateProperty(field.id, { name: name.trim() }) }} /></div>
      <Button className="db-menu-item" onClick={() => { close(); manage(field) }}>
        <Settings2 size={14} />编辑属性
      </Button>
      <Button className="db-menu-item" onClick={() => { change('asc'); close() }}><ArrowUp size={14} />升序</Button>
      <Button className="db-menu-item" onClick={() => { change('desc'); close() }}><ArrowDown size={14} />降序</Button>
      {sort && <Button className="db-menu-item" onClick={() => { change(); close() }}><X size={14} />取消排序</Button>}
    </>}
  </Popover>
}

function ResizeHandle({ field, width, preview }: {
  field: DatabaseProperty; width: number; preview: (width: number | null) => void
}) {
  const { view, configure } = useDatabase()
  const drag = useRef<{ start: number; width: number; pointerId: number } | null>(null)
  const reduced = useReducedMotion()
  const clamp = (next: number) => Math.max(64, Math.min(1600, Math.round(next)))
  function cancel() {
    drag.current = null
    preview(null)
  }
  function commit(next: number) {
    const original = drag.current?.width ?? width
    cancel()
    if (clamp(next) === original) return
    configure({ columnWidths: { ...view.config.columnWidths, [field.id]: clamp(next) } })
  }
  function current(event: PointerEvent) {
    return drag.current ? clamp(drag.current.width + event.clientX - drag.current.start) : width
  }
  return <motion.div className="db-resizer" role="separator" tabIndex={0} aria-orientation="vertical"
    aria-valuemin={64} aria-valuemax={1600} aria-valuenow={width}
    aria-label={`调整${field.name}列宽`} title="拖动或按方向键调整列宽，双击还原"
    initial={false} animate={{ opacity: drag.current ? 1 : 0 }} whileHover={{ opacity: 1 }} whileFocus={{ opacity: 1 }}
    transition={reduced ? { duration: 0 } : SPRING_SNAPPY}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { width, start: event.clientX, pointerId: event.pointerId }
    }}
    onPointerMove={event => { if (drag.current?.pointerId === event.pointerId) preview(current(event)) }}
    onLostPointerCapture={event => { if (drag.current?.pointerId === event.pointerId) cancel() }}
    onPointerCancel={cancel}
    onPointerUp={event => { if (drag.current?.pointerId === event.pointerId) commit(current(event)) }}
    onDoubleClick={() => commit(baseWidth(field))}
    onKeyDown={event => {
      if (event.key === 'Escape') { cancel(); return }
      const step = event.shiftKey ? 32 : 8
      const next = event.key === 'Home' ? 64 : event.key === 'End' ? 1600 :
        event.key === 'ArrowLeft' ? width - step : event.key === 'ArrowRight' ? width + step :
          event.key === 'Enter' ? baseWidth(field) : undefined
      if (next === undefined) return
      event.preventDefault()
      commit(next)
    }} />
}

function TitleCell({ row, field, width }: { row: DatabaseRowRecord; field: DatabaseProperty; width: number }) {
  const { peek } = useDatabase()
  const reduced = useReducedMotion()
  const [hovered, hover] = useState(false)
  const [focus, setFocus] = useState<'editor' | 'peek'>()
  const show = focus === 'peek' || (hovered && !focus)
  const label = `打开 ${row.title || '未命名记录'}`
  return <div className="db-cell db-title-cell" onPointerEnter={() => hover(true)} onPointerLeave={() => hover(false)}
    onFocus={event => setFocus(event.target instanceof HTMLButtonElement ? 'peek' : 'editor')}
    onBlur={() => setFocus(undefined)}>
    {width >= 104 && <Glyph name={row.icon} size={15} />}
    <CellEditor row={row} field={field} />
    <motion.button type="button" className="db-peek-chip" title={label} aria-label={label} onClick={() => peek(row.id)}
      whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
      <motion.span initial={false} animate={{ opacity: show ? 1 : 0, x: show || reduced ? 0 : 6 }}
        transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
        {width >= 136 && '打开'}<ArrowUpRight size={12} />
      </motion.span>
    </motion.button>
  </div>
}

function SummaryCell({ field }: { field: DatabaseProperty }) {
  const { result, view, configure } = useDatabase()
  const reduced = useReducedMotion()
  const summaries = view.config.summaries ?? {}
  const active = summaries[field.id] ?? 'none'
  const value = result.summaries[field.id]
  const choices: Summary[] = ['none', 'count']
  if (['number', 'formula', 'rollup'].includes(field.type)) choices.push('sum', 'avg', 'min', 'max')
  if (field.type === 'checkbox') choices.push('percent_checked')
  const text = typeof value === 'number' ? formatNumber(value, active === 'count' ? undefined : field, active === 'percent_checked') : '—'
  const label = (key: Summary) => key === 'none' ? '不汇总' : key === 'percent_checked' ? '勾选率' : aggregationNames[key]
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild>
      <motion.button type="button" className="db-btn db-summary" aria-label={field.name + '统计'}
        title={active === 'none' ? '选择汇总方式' : label(active) + ' ' + text}
        whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
        {active === 'none' ? <span className="db-reveal">汇总</span> :
          <><span className="db-clip">{label(active)}</span><b className="db-clip">{text}</b></>}
      </motion.button>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content asChild side="top" align="start" sideOffset={6} collisionPadding={12} aria-label={field.name + '汇总方式'}>
        <motion.div className="db-pop db-summary-menu" initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
          <Menu.Label className="db-menu-head">{field.name} · {result.rows.length} 条记录</Menu.Label>
          <Menu.RadioGroup value={active}>
            {choices.map(key => <Menu.RadioItem key={key} value={key} className="db-btn db-menu-item"
              onSelect={() => configure({ summaries: { ...summaries, [field.id]: key } })}>
              {label(key)}{key === 'percent_checked' && '%'}
              <Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
            </Menu.RadioItem>)}
          </Menu.RadioGroup>
        </motion.div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

export function TableView() {
  const { visible, view, result, peek, create, manage } = useDatabase()
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const columns = useMemo(() => visible.map(field => ({
    id: field.id, accessorFn: (row: DatabaseRowRecord) => cellValue(row, field)
  })), [visible])
  const table = useTable({ features: {}, columns, data: result.rows, getRowId: row => row.id })
  const rows = table.getRowModel().rows
  const virtual = useVirtualizer({
    count: rows.length, getScrollElement: () => scroll.current, estimateSize: () => ROW_HEIGHT,
    overscan: 8, enabled: rows.length > 100, scrollMargin: 34
  })
  const items = virtual.getVirtualItems()
  const start = items[0]?.index ?? 0
  const end = (items.at(-1)?.index ?? (rows.length > 100 ? 24 : rows.length - 1)) + 1
  const widths = visible.map(p => resizing?.id === p.id ? resizing.width : view.config.columnWidths?.[p.id] ?? baseWidth(p))
  const total = widths.reduce((sum, n) => sum + n, 40)
  const spacer = (height: number) => height > 0 && <tr aria-hidden>
    <td colSpan={visible.length + 1} style={{ height }} />
  </tr>
  return <div className="db-table-scroll" ref={scroll}>
    <table className="db-table" aria-label={view.name} style={{ width: total }} aria-rowcount={rows.length + 3}>
      <colgroup>{visible.map((field, i) => <col key={field.id} style={{ width: widths[i] }} />)}<col /></colgroup>
      <thead><tr>
        {visible.map((field, i) => <th scope="col" key={field.id}>
          <ColumnMenu field={field} />
          <ResizeHandle field={field} width={widths[i]!}
            preview={width => setResizing(width === null ? null : { id: field.id, width })} />
        </th>)}
        <th><Button label="新建属性" onClick={() => manage()}><Plus size={15} /></Button></th>
      </tr></thead>
      <tbody>
        {spacer(start * ROW_HEIGHT)}
        {rows.slice(start, end).map(row => <tr key={row.id} className="db-record" aria-rowindex={row.index + 2}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
              event.preventDefault()
              peek(row.original.id)
            }
          }}>
          {row.getAllCells().map((cell, i) => {
            const field = visible[i]!
            return <td key={cell.id}>{field.type === 'title'
              ? <TitleCell row={row.original} field={field} width={widths[i]!} />
              : <div className="db-cell"><CellEditor row={row.original} field={field} /></div>}
            </td>
          })}
          <td />
        </tr>)}
        {spacer((rows.length - end) * ROW_HEIGHT)}
        <tr><td colSpan={visible.length + 1}>
          <Button className="db-create" onClick={() => create()}><Plus size={15} />新建记录</Button>
        </td></tr>
      </tbody>
      <tfoot><tr>{visible.map(field => <td key={field.id}><SummaryCell field={field} /></td>)}<td /></tr></tfoot>
    </table>
  </div>
}
