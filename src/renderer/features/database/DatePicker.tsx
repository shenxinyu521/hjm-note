import { useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { localDateKey } from '../../../shared/text'
import { changeMonth, monthGrid, monthLabel, shortDate, weekdays } from '../../../shared/formula/calendar'
import { Button, Popover } from './ui'

export function MonthControls({ month, setMonth }: { month: Date; setMonth: (date: Date) => void }) {
  return <div className="db-flex db-month-controls">
    <Button label="上个月" onClick={() => setMonth(changeMonth(month, -1))}><ChevronLeft size={15} /></Button>
    <Button onClick={() => setMonth(new Date())}>今天</Button>
    <Button label="下个月" onClick={() => setMonth(changeMonth(month, 1))}><ChevronRight size={15} /></Button>
  </div>
}

function DateGrid({ value, pick }: { value: string | null; pick: (day: string | null) => void }) {
  const [month, setMonth] = useState(() => value ? new Date(value + 'T12:00:00') : new Date())
  return <div className="db-date-grid">
    <div className="db-flex db-between"><strong aria-live="polite">{monthLabel(month)}</strong>
      <MonthControls month={month} setMonth={setMonth} />
    </div>
    <div className="db-dates">
      {weekdays.map(day => <span key={day}>{day}</span>)}
      {monthGrid(month).map(day =>
        <Button key={day.key} label={day.key} data-outside={day.outside} aria-pressed={day.key === value}
          data-picker-start={(value ? day.key === value : day.today) || undefined}
          aria-current={day.today ? 'date' : undefined} onClick={() => pick(day.key)}>{day.day}</Button>)}
    </div>
    <div className="db-flex db-between">
      <Button onClick={() => pick(localDateKey())}>设为今天</Button>
      <Button onClick={() => pick(null)}>清除日期</Button>
    </div>
  </div>
}

export function DatePicker({ value, onChange, label }: {
  value: string | null; onChange: (day: string | null) => void; label: string
}) {
  return <Popover label={label} className="db-cell-btn" trigger={value
    ? <span className="db-date"><CalendarDays size={13} />{shortDate(value)}</span>
    : <span className="db-empty-value">选择日期</span>}>
    {close => <DateGrid value={value} pick={day => {
      if (day !== value) onChange(day)
      close()
    }} />}
  </Popover>
}
