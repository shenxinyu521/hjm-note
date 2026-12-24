import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { useTable } from '@tanstack/react-table'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown, ArrowUp, ArrowUpRight, Check, Plus, Settings2, X } from 'lucide-react'
import type { DatabaseProperty, DatabaseRowRecord, SortRule, Summary } from '../../../../shared/contracts/database'
import { cellValue } from '../../../../shared/formula'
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
  const drag = useRef<{ start: number; width: number } | null>(null)
  const min = field.type === 'title' ? 164 : 76
  const clamp = (next: number) => Math.max(min, Math.min(1600, Math.round(next)))
  function commit(next: number) {
    drag.current = null
    preview(null)
    configure({ columnWidths: { ...view.config.columnWidths, [field.id]: clamp(next) } })
  }
  function current(event: PointerEvent) {
    return drag.current ? clamp(drag.current.width + event.clientX - drag.current.start) : width
  }
  return <button className="db-resizer" type="button" aria-label={`调整${field.name}列宽`} title="拖动调整列宽，双击还原"
    onPointerDown={event => {
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { width, start: event.clientX }
    }}
    onPointerMove={event => { if (drag.current) preview(current(event)) }}
    onPointerCancel={() => { drag.current = null; preview(null) }}
    onPointerUp={event => { if (drag.current) commit(current(event)) }}
    onDoubleClick={() => commit(baseWidth(field))}
    onKeyDown={event => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault()
        commit(width + (event.key === 'ArrowRight' ? 8 : -8))
      }
    }} />
}

function SummaryCell({ field }: { field: DatabaseProperty }) {
  const { result, view, configure } = useDatabase()
  const summaries = view.config.summaries ?? {}
  const active = summaries[field.id] ?? 'none'
  const value = result.summaries[field.id]
  const choices: Summary[] = ['none', 'count']
  if (['number', 'formula', 'rollup'].includes(field.type)) choices.push('sum', 'avg', 'min', 'max')
  if (field.type === 'checkbox') choices.push('percent_checked')
  const text = typeof value === 'number' ? formatNumber(value, active === 'count' ? undefined : field, active === 'percent_checked') : '—'
  return <Popover label={field.name + '统计'} className="db-btn db-summary" placement="top-start"
    trigger={active === 'none' ? <span className="db-reveal">计算</span> :
      <>{aggregationNames[active]}<b>{text}</b></>}>
    {close => choices.map(key => <Button className="db-menu-item" key={key} onClick={() => {
      configure({ summaries: { ...summaries, [field.id]: key } })
      close()
    }}>{aggregationNames[key]}{key === active && <Check size={14} />}</Button>)}
  </Popover>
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
    <table className="db-table" aria-label={view.name} style={{ width: total }} aria-rowcount={rows.length + 1}>
      <colgroup>{visible.map((field, i) => <col key={field.id} style={{ width: widths[i] }} />)}<col style={{ width: 40 }} /></colgroup>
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
            const title = field.type === 'title'
            return <td key={cell.id}><div className={title ? 'db-cell db-title-cell' : 'db-cell'}>
              {title && <Glyph name={row.original.icon} size={15} />}
              <CellEditor row={row.original} field={field} />
              {title && <Button className="db-peek-chip" label={`打开 ${row.original.title || '未命名记录'}`}
                onClick={() => peek(row.original.id)}>打开 <ArrowUpRight size={12} /></Button>}
            </div></td>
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
