import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { DailyDate } from '../../../shared/contracts/workbench'
import { localDateKey } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import { SPRING_SNAPPY } from '../../motion'
import { errorMessage, workbenchApi } from './api'
import { calendarRows, dayLabel, dayOffset, monthLabel, monthOffset, weekdays } from './calendar'
import { useSplitStore } from './splitStore'

export interface DailyCalendarWidgetProps {
  dailyKey?: string | null
  /** Controlled activity. Omit to query the current vault month by month. */
  dates?: DailyDate[]
  onMonthChange?: (month: string) => void
  /** Supply this when the host owns daily navigation, including creation. */
  onSelectDate?: (key: string) => void | Promise<void>
  onOpenDocument?: (doc: DocumentDetail) => void
}

function useToday() {
  const [today, setToday] = useState(() => localDateKey())
  useEffect(() => {
    const refresh = () => setToday(localDateKey())
    const next = new Date()
    next.setHours(24, 0, 0, 50)
    const timer = setTimeout(refresh, next.getTime() - Date.now())
    window.addEventListener('focus', refresh)
    return () => { clearTimeout(timer); window.removeEventListener('focus', refresh) }
  }, [today])
  return today
}

export function DailyCalendarWidget({ dailyKey, dates, onMonthChange, onSelectDate,
  onOpenDocument }: DailyCalendarWidgetProps) {
  const today = useToday()
  const [selected, setSelected] = useState(dailyKey)
  const [cursor, setCursor] = useState(dailyKey || today)
  const [activity, setActivity] = useState<DailyDate[]>([])
  const [version, setVersion] = useState(0)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<string>()
  const request = useRef(0)
  const grid = useRef<HTMLDivElement>(null)
  const focusNext = useRef(false)
  const reduced = useReducedMotion()
  const month = cursor.slice(0, 7)
  const entries = new Map((dates ?? activity).map(entry => [entry.dailyKey, entry]))

  useLayoutEffect(() => {
    setSelected(dailyKey)
    if (dailyKey) setCursor(dailyKey)
  }, [dailyKey])
  const notifyMonth = useEffectEvent((value: string) => onMonthChange?.(value))
  useEffect(() => { notifyMonth(month) }, [month])
  useEffect(() => {
    if (dates) return
    let active = true
    async function load() {
      try {
        const result = await workbenchApi().listDailyDates(month)
        if (active) { setActivity(result); setError('') }
      } catch (reason) { if (active) setError(errorMessage(reason)) }
    }
    void load()
    return () => { active = false }
  }, [month, dailyKey, dates, version])
  useEffect(() => () => { request.current++ }, [])
  useLayoutEffect(() => {
    if (!focusNext.current) return
    focusNext.current = false
    grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus()
  }, [cursor])

  async function select(day: string) {
    const token = ++request.current
    const previous = selected
    setSelected(day)
    setCursor(day)
    setPending(day)
    setError('')
    try {
      if (onSelectDate) await onSelectDate(day)
      else {
        const doc = await workbenchApi().openOrCreateDaily(day)
        if (request.current !== token) return
        if (onOpenDocument) onOpenDocument(doc)
        else useSplitStore.getState().openTab({ id: doc.id, kind: 'document', refId: doc.id, title: doc.title })
      }
      if (request.current === token) setVersion(n => n + 1)
    } catch (reason) {
      if (request.current === token) { setSelected(previous); setError(errorMessage(reason)) }
    } finally {
      if (request.current === token) setPending(undefined)
    }
  }

  function navigate(event: KeyboardEvent, day: string, col: number) {
    let next: string
    switch (event.key) {
      case 'ArrowLeft': next = dayOffset(day, -1); break
      case 'ArrowRight': next = dayOffset(day, 1); break
      case 'ArrowUp': next = dayOffset(day, -7); break
      case 'ArrowDown': next = dayOffset(day, 7); break
      case 'Home': next = dayOffset(day, -col); break
      case 'End': next = dayOffset(day, 6 - col); break
      case 'PageUp': next = monthOffset(day, event.shiftKey ? -12 : -1); break
      case 'PageDown': next = monthOffset(day, event.shiftKey ? 12 : 1); break
      default: return
    }
    event.preventDefault()
    if (next !== cursor) { focusNext.current = true; setCursor(next) }
  }

  return <div className="wb-calendar">
    <div className="wb-month-head">
      <strong aria-live="polite">{monthLabel(month)}</strong>
      <button className="wb-icon wb-today" title="回到今天" aria-label="回到今天"
        onClick={() => {
          focusNext.current = cursor !== today
          setCursor(today)
          if (cursor === today) grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]')?.focus()
        }}>今</button>
      <button className="wb-icon" aria-label="上个月" title="上个月" onClick={() => setCursor(monthOffset(cursor, -1))}>
        <ChevronLeft size={15} />
      </button>
      <button className="wb-icon" aria-label="下个月" title="下个月" onClick={() => setCursor(monthOffset(cursor, 1))}>
        <ChevronRight size={15} />
      </button>
    </div>
    <div role="grid" aria-label={monthLabel(month) + '日记'} ref={grid}>
      <div role="row" className="wb-week wb-weekdays">
        {weekdays.map(day => <span key={day} role="columnheader">{day}</span>)}
      </div>
      <motion.div key={month} role="rowgroup" initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }} transition={SPRING_SNAPPY}>
        {calendarRows(month).map(week => <div className="wb-week" role="row" key={week[0]}>
          {week.map((day, i) => {
            const entry = entries.get(day)
            const label = dayLabel(day) + (entry ? '，已有日记，' + entry.wordCount + ' 字' : '')
            return <div key={day} role="gridcell" aria-selected={day === selected} className="wb-day">
              <button type="button" title={label} aria-label={label} aria-current={day === today ? 'date' : undefined}
                className="wb-date" data-outside={!day.startsWith(month)} data-selected={day === selected}
                tabIndex={cursor === day ? 0 : -1} onKeyDown={event => navigate(event, day, i)}
                onClick={() => void select(day)}>{Number(day.slice(-2))}</button>
              {(entry || day === pending) && <motion.span aria-hidden className="wb-day-dot"
                initial={reduced ? false : { scale: 0 }} animate={{ scale: 1 }} transition={SPRING_SNAPPY} />}
            </div>
          })}
        </div>)}
      </motion.div>
    </div>
    {error && <p className="wb-error" role="alert">{error}</p>}
  </div>
}

export interface DailyNavigationBarProps { dailyKey: string; onSelectDate: (key: string) => void }

export function DailyNavigationBar({ dailyKey, onSelectDate }: DailyNavigationBarProps) {
  const reduced = useReducedMotion()
  return <nav className="wb-daily-nav" aria-label="日记导航">
    <button className="wb-icon" aria-label="前一天" title="前一天" onClick={() => onSelectDate(dayOffset(dailyKey, -1))}>
      <ArrowLeft size={14} /><span>前一天</span>
    </button>
    <motion.time dateTime={dailyKey} key={dailyKey} aria-live="polite" initial={reduced ? false : { opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }} transition={SPRING_SNAPPY}>{dayLabel(dailyKey)}</motion.time>
    <button className="wb-icon" aria-label="后一天" title="后一天" onClick={() => onSelectDate(dayOffset(dailyKey, 1))}>
      <span>后一天</span><ArrowRight size={14} />
    </button>
  </nav>
}
