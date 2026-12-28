import {
  useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type Ref
} from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTable } from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ArrowUpRight, Check, Copy, Ellipsis, Plus, Settings2, Trash2, X } from 'lucide-react'
import type { DatabaseProperty, DatabaseRowRecord, SortRule, Summary } from '../../../../shared/contracts/database'
import { cellValue } from '../../../../shared/formula'
import { SPRING_SNAPPY } from '../../../motion'
import { BulkBar } from '../BulkBar'
import { GridNavigation, useGridNavigation } from './gridNavigation'
import { CellEditor, formatNumber } from '../Cell'
import { useDatabase } from '../context'
import { aggregationNames, Button, Editable, fieldInfo, Glyph, Popover, Toggle } from '../ui'

const ROW_HEIGHT = 38
const SELECT_WIDTH = 36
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

function RowMenu({ row, focusGrid }: { row: DatabaseRowRecord; focusGrid: () => void }) {
  const { session, peek } = useDatabase()
  return <Popover label={'记录操作 · ' + (row.title || '未命名记录')} placement="bottom-end"
    className="db-btn db-record-actions" trigger={<Ellipsis size={15} />}>
    {close => <>
      <Button className="db-menu-item" onClick={() => { close(); peek(row.id) }}>
        <ArrowUpRight size={14} />打开记录
      </Button>
      <Button className="db-menu-item" onClick={() => { close(); session.duplicateRows([row.id]) }}>
        <Copy size={14} />复制副本
      </Button>
      <Button className="db-menu-item db-danger" onClick={() => { close(); focusGrid(); session.deleteRow(row.id) }}>
        <Trash2 size={14} />删除记录
      </Button>
    </>}
  </Popover>
}

export interface TableActions {
  selectAll: () => void
  clear: () => void
  edit: () => void
  duplicate: () => void
  remove: () => void
}

export function TableView({ ref, onSelectionChange }: {
  ref?: Ref<TableActions>; onSelectionChange?: (active: boolean) => void
}) {
  const { visible, view, result, peek, create, manage, session } = useDatabase()
  const [selected, setSelected] = useState(() => new Set<string>())
  const [editing, setEditing] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const [available, setAvailable] = useState(Infinity)
  const pivot = useRef<string | null>(null)
  const [resizing, setResizing] = useState<{ id: string; width: number } | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = scroll.current!
    const measure = () => setAvailable(element.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [])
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
  const ids = useMemo(() => result.rows.filter(row => selected.has(row.id)).map(row => row.id), [result.rows, selected])
  const all = ids.length > 0 && ids.length === rows.length
  useEffect(() => {
    if (ids.length !== selected.size) setSelected(new Set(ids))
    if (!ids.length) setEditing(false)
  }, [ids, selected.size])
  useEffect(() => { onSelectionChange?.(ids.length > 0) }, [onSelectionChange, ids.length])

  function toggleRow(index: number, range: boolean) {
    const id = rows[index]!.id
    const anchor = range ? rows.findIndex(row => row.id === pivot.current) : -1
    const next = new Set(selected)
    const checked = !selected.has(id)
    const from = anchor < 0 ? index : Math.min(anchor, index)
    for (let i = from; i <= Math.max(index, anchor); i++) {
      const key = rows[i]!.id
      if (checked) next.add(key)
      else next.delete(key)
    }
    if (anchor < 0) pivot.current = id
    setSelected(next)
  }

  function selectAll() {
    pivot.current = null
    setSelected(new Set(rows.map(row => row.id)))
  }
  function focusGrid() { scroll.current?.focus({ preventScroll: true }) }
  function clear() {
    pivot.current = null
    setSelected(new Set())
    setEditing(false)
    if (!scroll.current?.contains(document.activeElement)) focusGrid()
  }
  function duplicate() { session.duplicateRows(ids); clear() }
  function remove() { session.deleteRows(ids); clear() }
  useImperativeHandle(ref, () => ({ selectAll, clear, edit: () => setEditing(true), duplicate, remove }))

  const { navigate, ...navigation } = useGridNavigation({
    scroll, rowCount: rows.length, columnCount: visible.length, selectAll, toggleRow, clear,
    openRow: index => peek(rows[index]!.id), reveal: row => virtual.scrollToIndex(row, { align: 'center' })
  })
  const widths = visible.map(p => {
    const width = resizing?.id === p.id ? resizing.width : view.config.columnWidths?.[p.id] ?? baseWidth(p)
    // Keep the next column reachable in a narrow split, without changing the saved width.
    return p.type === 'title' && visible.length > 1 ? Math.min(width, Math.max(96, available - 168)) : width
  })
  const total = widths.reduce((sum, n) => sum + n, SELECT_WIDTH + 40)
  const spacer = (height: number) => height > 0 && <tr aria-hidden>
    <td colSpan={visible.length + 2} style={{ height }} />
  </tr>
  return <>
    <div className="db-table-scroll" ref={scroll} tabIndex={-1} data-scrolled={scrolled} data-bulk={!!ids.length}
      style={{ scrollPaddingInlineStart: SELECT_WIDTH + (widths[0] ?? 0) }}
      onScroll={event => setScrolled(event.currentTarget.scrollLeft > 2)} {...navigation}>
      <table className="db-table" aria-label={view.name} style={{ width: total }} aria-rowcount={rows.length + 3}>
        <colgroup>
          <col style={{ width: SELECT_WIDTH }} />
          {visible.map((field, i) => <col key={field.id} style={{ width: widths[i] }} />)}
          <col />
        </colgroup>
        <thead><tr>
          <th scope="col" className="db-row-check">
            <Toggle label="全选当前视图记录" checked={all || (ids.length ? 'mixed' : false)} disabled={!rows.length}
              onChange={checked => checked ? selectAll() : clear()} />
          </th>
          {visible.map((field, i) => <th scope="col" key={field.id} className={i === 0 ? 'db-frozen' : undefined}>
            <ColumnMenu field={field} />
            <ResizeHandle field={field} width={widths[i]!}
              preview={width => setResizing(width === null ? null : { id: field.id, width })} />
          </th>)}
          <th><Button label="新建属性" onClick={() => manage()}><Plus size={15} /></Button></th>
        </tr></thead>
        <GridNavigation value={navigate}><tbody>
          {spacer(start * ROW_HEIGHT)}
          {rows.slice(start, end).map(row => <tr key={row.id} className="db-record" data-row={row.index}
            aria-rowindex={row.index + 2} data-selected={selected.has(row.id)}>
            <td className="db-row-check">
              <Toggle label={'选择记录 · ' + (row.original.title || '未命名记录')} checked={selected.has(row.id)}
                onChange={(_, shift) => toggleRow(row.index, shift)} />
            </td>
            {row.getAllCells().map((cell, i) => {
              const field = visible[i]!
              return <td key={cell.id} data-col={i} tabIndex={row.index === start && i === 0 ? 0 : -1}
                className={i === 0 ? 'db-frozen' : undefined} aria-label={field.name}>
                {field.type === 'title'
                  ? <TitleCell row={row.original} field={field} width={widths[i]!} />
                  : <div className="db-cell"><CellEditor row={row.original} field={field} /></div>}
              </td>
            })}
            <td><RowMenu row={row.original} focusGrid={focusGrid} /></td>
          </tr>)}
          {spacer((rows.length - end) * ROW_HEIGHT)}
          <tr><td colSpan={visible.length + 2}>
            <Button className="db-create" onClick={() => create()}><Plus size={15} />新建记录</Button>
          </td></tr>
        </tbody></GridNavigation>
        <tfoot><tr>
          <td className="db-row-check" />
          {visible.map((field, i) => <td key={field.id} className={i === 0 ? 'db-frozen' : undefined}>
            <SummaryCell field={field} />
          </td>)}
          <td />
        </tr></tfoot>
      </table>
    </div>
    <AnimatePresence>
      {!!ids.length && <BulkBar ids={ids} editing={editing} edit={setEditing} duplicate={duplicate} remove={remove} clear={clear} />}
    </AnimatePresence>
  </>
}
