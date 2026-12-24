import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { DndContext, DragOverlay, useDraggable, useDroppable } from '@dnd-kit/core'
import { Plus } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { DatabaseRowRecord } from '../../../../shared/contracts/database'
import { SPRING_SNAPPY } from '../../../motion'
import { useDatabase } from '../context'
import { MonthControls } from '../DatePicker'
import { monthGrid, monthLabel, weekdays, type Day } from '../../../../shared/formula/calendar'
import { Button, Choice } from '../ui'
import { calendarCoordinates, dropTarget, useDragSensors } from './drag'

function EventLabel({ row }: { row: DatabaseRowRecord }) {
  const { detail } = useDatabase()
  const state = detail.properties.find(p => p.type === 'status') ?? detail.properties.find(p => p.type === 'select')
  const option = state?.config.options?.find(o => o.id === row.values[state.id])
  return <span className="db-event-label db-tint" data-tone={option?.color ?? 'gray'}>
    <i aria-hidden /><span className="db-clip">{row.title || '未命名记录'}</span>
  </span>
}

function Event({ row }: { row: DatabaseRowRecord }) {
  const { peek } = useDatabase()
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: row.id })
  return <button type="button" className="db-event" title={row.title} data-lifted={isDragging}
    ref={setNodeRef} {...attributes} {...listeners} onClick={() => peek(row.id)}>
    <EventLabel row={row} />
  </button>
}

function DateCell({ day, rows, fieldId }: { day: Day; rows?: DatabaseRowRecord[]; fieldId: string }) {
  const { create } = useDatabase()
  const { isOver, setNodeRef } = useDroppable({ id: day.key })
  return <div className="db-day" ref={setNodeRef} data-outside={day.outside} data-over={isOver} data-date={day.key}>
    <header className="db-flex db-between">
      <span aria-current={day.today ? 'date' : undefined}>{day.day}</span>
      <Button className="db-reveal" label={`在 ${day.key} 新建记录`} onClick={() => create({ [fieldId]: day.key })}>
        <Plus size={14} />
      </Button>
    </header>
    {rows?.map(row => <Event key={row.id} row={row} />)}
  </div>
}

export function CalendarView() {
  const { detail, view, result, session, manage, configure } = useDatabase()
  const [month, setMonth] = useState(() => new Date())
  const [active, setActive] = useState<DatabaseRowRecord | null>(null)
  const sensors = useDragSensors(calendarCoordinates)
  const reduced = useReducedMotion()
  const fieldId = view.config.datePropertyId
  const dates = detail.properties.filter(p => p.type === 'date')
  const byDate = useMemo(() => {
    const map = new Map<string, DatabaseRowRecord[]>()
    if (fieldId) for (const row of result.rows) {
      const value = row.values[fieldId]
      const key = typeof value === 'string' ? value : ''
      if (!map.has(key)) map.set(key, [])
      map.get(key)!.push(row)
    }
    return map
  }, [result.rows, fieldId])
  if (!fieldId) return <div className="db-empty">添加日期属性，为记录安排时间。
    <Button onClick={() => manage()}><Plus size={15} />新建属性</Button>
  </div>
  return <DndContext sensors={sensors} collisionDetection={dropTarget}
    onDragStart={event => setActive(result.rows.find(row => row.id === event.active.id) ?? null)}
    onDragCancel={() => setActive(null)}
    onDragEnd={({ active, over }) => {
      setActive(null)
      const current = result.rows.find(row => row.id === active.id)
      if (over && current && current.values[fieldId] !== over.id) {
        session.updateRow(current.id, { values: { [fieldId]: String(over.id) } })
      }
    }}
    accessibility={{ screenReaderInstructions: { draggable: '按空格抓取日程，方向键选择日期，再按空格改期。' } }}>
    <div className="db-calendar">
      <div className="db-flex db-calendar-bar">
        <h2 className="db-push" aria-live="polite">{monthLabel(month)}</h2>
        <Choice label="日历日期属性" value={fieldId} options={dates.map(p => ({ value: p.id, label: p.name }))}
          onChange={datePropertyId => configure({ datePropertyId })} />
        <MonthControls month={month} setMonth={setMonth} />
      </div>
      <div className="db-weekdays">{weekdays.map(day => <span key={day}>周{day}</span>)}</div>
      <motion.div className="db-month" key={monthLabel(month)} initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }} transition={SPRING_SNAPPY}>
        {monthGrid(month).map(day => <DateCell key={day.key} day={day} fieldId={fieldId} rows={byDate.get(day.key)} />)}
      </motion.div>
      {byDate.has('') && <div className="db-unscheduled"><span className="db-label">未安排</span>
        {byDate.get('')!.map(row => <Event row={row} key={row.id} />)}
      </div>}
    </div>
    {createPortal(<DragOverlay dropAnimation={reduced ? null : undefined}>
      {active && <div className="db-event db-lift"><EventLabel row={active} /></div>}
    </DragOverlay>, document.body)}
  </DndContext>
}
