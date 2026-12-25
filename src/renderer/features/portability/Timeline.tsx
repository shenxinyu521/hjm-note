import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Bookmark, Clock3, Download, History, Plus, ShieldCheck } from 'lucide-react'
import type { SnapshotSummary } from '../../../shared/contracts/portability'
import { displayTitle } from '../../../shared/text'
import { Button, useEntrance } from './ui'

const reasons = {
  auto: { label: '自动快照', Icon: Clock3 },
  manual: { label: '手动里程碑', Icon: Bookmark },
  pre_restore: { label: '恢复前备份', Icon: ShieldCheck },
  import: { label: '导入版本', Icon: Download }
}
const dayFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'long' })
const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hour12: false })

export function exactTime(time: number) { return dayFormat.format(time) + ' ' + timeFormat.format(time) }

function relative(time: number, now: number) {
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时前'
  return Math.floor(minutes / 1440) + ' 天前'
}

interface TimelineProps {
  entries?: SnapshotSummary[]
  inModal?: boolean
  activeId?: string
  pendingId?: string
  busy: boolean
  startCreating?: boolean
  onSelect: (id: string) => void
  onCreate: (label: string) => Promise<boolean>
}

export function Timeline({ entries, inModal, activeId, pendingId, busy, startCreating, onSelect, onCreate }: TimelineProps) {
  const [now, setNow] = useState(Date.now)
  const [creating, setCreating] = useState(!!startCreating)
  const [name, setName] = useState('')
  const button = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const events = useRef<HTMLDivElement>(null)
  const spring = useEntrance()
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (creating) input.current?.focus({ preventScroll: true })
  }, [creating])
  useEffect(() => {
    const list = events.current
    if (!list) return
    if (pendingId) list.scrollTop = 0
    else if (inModal && activeId) list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [activeId, inModal, pendingId])
  function reset() {
    setCreating(false)
    setName('')
    requestAnimationFrame(() => button.current?.focus())
  }
  const yesterday = new Date(now)
  yesterday.setDate(yesterday.getDate() - 1)
  const todayText = dayFormat.format(now)
  const yesterdayText = dayFormat.format(yesterday)
  return <section className="pt-timeline" aria-label="历史快照">
    <header>
      <h3>{inModal ? '全部快照' : '版本历史'}{entries && <span>{entries.length}</span>}</h3>
      <Button ref={button} className="pt-create" aria-expanded={creating}
        disabled={busy || !entries} onClick={() => creating ? reset() : setCreating(true)}>
        <Plus size={14} />创建快照
      </Button>
    </header>
    <AnimatePresence>
      {creating && <motion.form className="pt-checkpoint" {...spring} onSubmit={async event => {
        event.preventDefault()
        if (!busy && await onCreate(name.trim())) reset()
      }}>
        <input type="text" data-pt-initial data-pt-label aria-label="快照名称" placeholder="里程碑名称（可选）"
          disabled={busy} value={name} maxLength={120} ref={input} onChange={e => setName(e.target.value)}
          onKeyDown={event => {
            if (!event.nativeEvent.isComposing && event.key === 'Escape') {
              event.stopPropagation()
              event.preventDefault()
              reset()
            }
          }} />
        <div><Button disabled={busy} onClick={reset}>取消</Button>
          <Button disabled={busy || !entries} className="pt-primary" type="submit">保存快照</Button></div>
      </motion.form>}
    </AnimatePresence>
    <div className="pt-events" ref={events}>
      {!entries ? <p className="pt-empty" role="status">正在读取本地版本…</p> : !entries.length ?
        <div className="pt-empty"><History size={24} />暂无历史版本<br />创建快照，保存此刻的文稿。</div> :
        entries.map((entry, i) => {
          const { label, Icon } = reasons[entry.reason]
          const previous = entries[i + 1]
          const delta = previous ? entry.wordCount - previous.wordCount : 0
          const day = dayFormat.format(entry.createdAt)
          const first = !i || day !== dayFormat.format(entries[i - 1]!.createdAt)
          const last = !previous || day !== dayFormat.format(previous.createdAt)
          const pending = pendingId === entry.id
          const exact = exactTime(entry.createdAt)
          return <div className="pt-event" key={entry.id} data-first={first} data-last={last}>
            {first && <h4>{day === todayText ? '今天' : day === yesterdayText ? '昨天' : day}</h4>}
            <Button className="pt-entry" disabled={busy} aria-current={activeId === entry.id ? 'true' : undefined}
              data-reason={entry.reason} onClick={() => onSelect(entry.id)} title={exact + ' · ' + displayTitle(entry.title)}
              data-pt-initial={!creating && entry.id === activeId ? true : undefined}>
              <span className="pt-node" aria-hidden />
              <span className="pt-entry-meta">
                <span className="pt-tag"><Icon size={11} />{label}</span>
                <span>{pending ? '保存中…' : relative(entry.createdAt, now)}</span>
              </span>
              <strong>{displayTitle(entry.title)}</strong>
              <span className="pt-entry-meta">
                <time dateTime={new Date(entry.createdAt).toISOString()} aria-label={exact}>{timeFormat.format(entry.createdAt)}</time>
                <span>{entry.wordCount.toLocaleString()} 字
                  {!!delta && <span className="pt-delta" data-tone={delta < 0 ? 'minus' : 'plus'}>
                    {delta > 0 ? '+' : '−'}{Math.abs(delta).toLocaleString()}</span>}
                </span>
              </span>
            </Button>
          </div>
        })}
    </div>
  </section>
}
