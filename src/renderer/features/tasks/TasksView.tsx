import {
  startTransition, useCallback, useEffect, useId, useMemo, useOptimistic, useRef, useState, useTransition
} from 'react'
import { ArrowRight, ArrowUpRight, CalendarDays, Check, CornerDownLeft, FileText, Plus, RefreshCw, X } from 'lucide-react'
import { AnimatePresence, LayoutGroup, motion, MotionConfig, useIsPresent, useReducedMotion } from 'motion/react'
import type { TaskItemRecord, TasksApi, TasksOverview } from '../../../shared/contracts/tasks'
import { displayTitle, localDateKey } from '../../../shared/text'
import { SPRING_SNAPPY } from '../../motion'
import { useWorkspace } from '../../stores/workspaceStore'
import './tasks.css'

export interface TaskCommand { id: string; label: string; run: () => void }
export interface TasksViewProps {
  api?: TasksApi
  onOpenDocument?: (docId: string, blockId?: string) => void
  onDocumentChanged?: (docId: string) => void | Promise<void>
  registerCommands?: (commands: TaskCommand[]) => void | (() => void)
}

const tabs = ['今日', '全部未完成', '已完成', '按来源文档'] as const
type Filter = typeof tabs[number]
const empty: TasksOverview = {
  items: [], todayCount: 0, todayCompleted: 0, totalOpen: 0, totalCompleted: 0, yesterdayRolloverCount: 0
}
const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })

function Completion({ count, done }: { count: number; done: number }) {
  const reduced = useReducedMotion()
  const progress = count ? done / count : 0
  return <div className="tasks-completion" role="progressbar" aria-label="今日完成度"
    aria-valuenow={Math.round(progress * 100)} aria-valuetext={`已完成 ${done} 项，共 ${count} 项`}>
    <svg width="68" height="68" viewBox="0 0 68 68" fill="none" strokeWidth={4} aria-hidden>
      <circle cx={34} cy={34} r={29} stroke="var(--border-subtle)" />
      <motion.circle cx={34} cy={34} r={29} stroke="var(--accent)" strokeLinecap="round" transform="rotate(-90 34 34)"
        initial={reduced ? false : { pathLength: 0 }} animate={{ pathLength: progress, opacity: progress ? 1 : 0 }}
        transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />
    </svg>
    <strong>{Math.round(progress * 100)}<span>%</span></strong>
  </div>
}

function TaskRow({ item, toggle, open }: {
  item: TaskItemRecord; toggle: () => void; open: () => void
}) {
  const reduced = useReducedMotion()
  const present = useIsPresent()
  // The transient quick-add row is replaced by the saved row in the same frame.
  if (!present && !item.docId) return null
  const { checked, text, docTitle, docKind } = item
  const Icon = docKind === 'daily' ? CalendarDays : FileText
  return <motion.li className="tasks-row" layout={reduced ? false : 'position'} data-checked={checked} inert={!present}
    initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
    <motion.button type="button" disabled={!item.docId} className="tasks-check" role="checkbox" aria-checked={checked}
      aria-label={text || '空白待办'} whileTap={reduced ? undefined : { scale: .9 }} onClick={toggle}>
      <span><AnimatePresence>{checked && <motion.span initial={reduced ? false : { scale: .6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }} exit={{ opacity: 0 }}><Check size={13} strokeWidth={3} /></motion.span>}
      </AnimatePresence></span>
    </motion.button>
    <motion.span className="tasks-text" initial={false}
      animate={{ textDecorationColor: checked ? 'var(--text-muted)' : 'transparent' }}>
      {text || '空白待办'}
    </motion.span>
    <motion.button type="button" disabled={!item.docId} className="tasks-source" whileTap={reduced ? undefined : { scale: .97 }}
      aria-label={`前往原文 · ${displayTitle(docTitle)}`} title={displayTitle(docTitle)} onClick={open}>
      <Icon size={13} /><span>{displayTitle(docTitle)}</span><ArrowUpRight size={12} />
    </motion.button>
  </motion.li>
}

function filtered(items: TaskItemRecord[], tab: Filter, today: string) {
  const groups = new Map<string, TaskItemRecord[]>()
  if (tab !== '按来源文档') {
    const matches = items.filter(item => tab === '今日' ? item.dailyKey === today
      : tab === '已完成' ? item.checked : !item.checked)
    if (matches.length) groups.set('', matches)
    return groups
  }
  for (const item of items) {
    const group = groups.get(item.docId) ?? []
    group.push(item)
    groups.set(item.docId, group)
  }
  return groups
}

type Change =
  | { kind: 'check'; key: string; checked: boolean }
  | { kind: 'add'; text: string }
  | { kind: 'roll' }

function preview(data: TasksOverview, change: Change): TasksOverview {
  if (change.kind === 'roll') return { ...data, yesterdayRolloverCount: 0 }
  if (change.kind === 'add') return { ...data, totalOpen: data.totalOpen + 1, todayCount: data.todayCount + 1,
    items: [{ key: 'draft', dailyKey: localDateKey(), docId: '', docTitle: '今日日记', docKind: 'daily',
      blockId: '', taskIndex: 0, text: change.text, checked: false, tags: [], updatedAt: Date.now() }, ...data.items] }
  const task = data.items.find(item => item.key === change.key)
  if (!task || task.checked === change.checked) return data
  const delta = change.checked ? 1 : -1
  return { ...data, totalOpen: data.totalOpen - delta, totalCompleted: data.totalCompleted + delta,
    todayCompleted: data.todayCompleted + (task.dailyKey === localDateKey() ? delta : 0),
    items: data.items.map(item => item === task ? { ...item, checked: change.checked } : item) }
}

function Inbox({ api, onOpenDocument, onDocumentChanged, registerCommands }: TasksViewProps & { api: TasksApi }) {
  const [local, setSnapshot] = useState<TasksOverview>()
  const shared = useWorkspace(state => api === window.hjmnote.tasks ? state.tasksOverview : undefined)
  const snapshot = shared ?? local
  const [data, project] = useOptimistic(snapshot ?? empty, preview)
  const [pending, start] = useTransition()
  const [filter, setFilter] = useState<Filter>('今日')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string>()
  const picked = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const layoutId = useId()
  const reduced = useReducedMotion()
  const today = localDateKey()
  const groups = useMemo(() => filtered(data.items, filter, today), [data.items, filter, today])
  const press = reduced ? undefined : { scale: .97 }
  const report = (reason: unknown) => setError(reason instanceof Error ? reason.message : '操作失败，请重试')
  const chooseFilter = useCallback((next: Filter) => {
    picked.current = true
    setFilter(next)
  }, [])

  // Avoid landing on an empty "Today" tab when the vault already has open tasks elsewhere.
  useEffect(() => {
    if (!snapshot || picked.current) return
    if (snapshot.todayCount === 0 && snapshot.totalOpen > 0) setFilter('全部未完成')
  }, [snapshot])

  const refresh = useCallback(async () => {
    const version = ++request.current
    try {
      const workspace = useWorkspace.getState()
      if (workspace.status && api === window.hjmnote.tasks) return await workspace.refreshTasks()
      const next = await api.list()
      if (version === request.current) startTransition(() => setSnapshot(next))
    } catch (reason) { if (version === request.current) report(reason) }
  }, [api])
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    const midnight = new Date()
    midnight.setHours(24, 0, 0, 0)
    const timer = window.setTimeout(refresh, midnight.getTime() - Date.now() + 50)
    return () => {
      request.current++
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, today])

  const save = useCallback((change: Change, write: () => Promise<string>) => {
    setError(undefined)
    start(async () => {
      project(change)
      const workspace = useWorkspace.getState()
      const owner = workspace.status?.activeVault.id
      let docId: string
      try {
        if (workspace.status && !await workspace.flush()) throw new Error('请先保存当前文档')
        if (owner !== useWorkspace.getState().status?.activeVault.id) return
        docId = await write()
      } catch (reason) {
        report(reason)
        if (change.kind === 'add') setDraft(value => value || change.text)
        return
      }
      if (owner !== useWorkspace.getState().status?.activeVault.id) return
      try {
        const sync = onDocumentChanged ?? (workspace.status ? workspace.refreshLibrary : undefined)
        // The workspace refresh already rebuilds the shared task snapshot.
        if (api === window.hjmnote.tasks && sync === workspace.refreshLibrary) await sync(docId)
        else await Promise.all([refresh(), sync?.(docId)])
      } catch {
        // The transaction is committed. Restoring a draft could cause a duplicate on retry.
        setError('待办已保存，原文刷新失败。请重新打开文档。')
      }
    })
  }, [api, project, refresh, onDocumentChanged])
  const roll = useCallback(() => {
    chooseFilter('今日')
    save({ kind: 'roll' }, async () => (await api.rolloverYesterday()).dailyDocId)
  }, [api, chooseFilter, save])
  const canRoll = data.yesterdayRolloverCount > 0
  const commands = useMemo<TaskCommand[]>(() => [
    { id: 'tasks.add', label: '添加今日待办', run: () => input.current?.focus() },
    { id: 'tasks.refresh', label: '刷新待办', run: () => void refresh() },
    ...(canRoll ? [{ id: 'tasks.rollover', label: '一键顺延至今日', run: roll }] : []),
    ...tabs.map((tab, index) => ({ id: 'tasks.filter.' + index, label: '待办 · ' + tab, run: () => chooseFilter(tab) }))
  ], [refresh, canRoll, roll, chooseFilter])
  useEffect(() => registerCommands?.(commands), [registerCommands, commands])

  function quickAdd() {
    const text = draft.trim()
    if (!text || pending) return
    setDraft('')
    chooseFilter('今日')
    save({ kind: 'add', text }, async () => (await api.quickAdd({ text })).docId)
    input.current?.focus()
  }

  return <section className="tasks-view" aria-label="今日与待办">
    <div className="tasks-page">
      <header className="tasks-heading">
        <div><h1>今日与待办</h1>
          <p><time dateTime={today}>{dateLabel.format(new Date())}</time>
            <span>已完成 {data.todayCompleted} / {data.todayCount}</span></p>
        </div>
        <Completion count={data.todayCount} done={data.todayCompleted} />
      </header>
      <AnimatePresence>
        {canRoll && <motion.div className="tasks-roll" initial={reduced ? false : { opacity: 0, y: 4, scale: .97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }}>
          <CalendarDays size={16} /><span>昨日还有 {data.yesterdayRolloverCount} 项未完待办</span>
          <motion.button type="button" whileTap={press} onClick={roll}>一键顺延至今日<ArrowRight size={14} /></motion.button>
        </motion.div>}
      </AnimatePresence>
      <div className="tasks-input">
        <Plus size={18} />
        <input ref={input} value={draft} onChange={event => setDraft(event.currentTarget.value)}
          placeholder="添加今日待办，输入 #标签" aria-label="添加今日待办" maxLength={10000}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            quickAdd()
          }} />
        <motion.button type="button" aria-label="记入今日日记" title="记入今日日记" disabled={!draft.trim() || pending}
          whileTap={press} onClick={quickAdd}><CornerDownLeft size={15} /></motion.button>
      </div>
      {error && <div className="tasks-error" role="alert"><span>{error}</span>
        <button type="button" aria-label="重试加载" onClick={() => { setError(undefined); void refresh() }}><RefreshCw size={15} /></button>
        <button type="button" aria-label="关闭提示" onClick={() => setError(undefined)}><X size={15} /></button>
      </div>}
      <LayoutGroup id={layoutId}>
        <div className="tasks-tabs" role="tablist" aria-label="待办筛选">
          {tabs.map((tab, index) => {
            const active = tab === filter
            const count = [data.todayCount, data.totalOpen, data.totalCompleted][index]
            return <motion.button type="button" role="tab" tabIndex={active ? 0 : -1} aria-selected={active}
              key={tab} onClick={() => chooseFilter(tab)} whileTap={press}
              onKeyDown={event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                event.preventDefault()
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                  : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length
                chooseFilter(tabs[next]!)
                event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
              }}>
              {active && <motion.span layoutId="filter" className="tasks-indicator" />}
              {tab}{count !== undefined && <small>{count}</small>}
            </motion.button>
          })}
        </div>
        <div role="tabpanel" aria-label={filter} aria-busy={pending || !snapshot}>
          {!snapshot && !error && <p className="tasks-empty">正在整理待办…</p>}
          {snapshot && !groups.size &&
            <p className="tasks-empty">{filter === '今日' ? '今天还没有待办。在上方记下第一件事。'
              : filter === '全部未完成' ? '所有待办都已完成。' : filter === '已完成' ? '还没有已完成的待办。' : '暂无待办。'}</p>}
          {[...groups].map(([id, items]) => <div key={id}>
            {id && <h2>{displayTitle(items[0]!.docTitle)}<small>{items.length}</small></h2>}
            <ul><AnimatePresence initial={false}>
              {items.map(item => <TaskRow key={item.key} item={item}
                open={() => { if (item.docId) (onOpenDocument ?? useWorkspace.getState().navigate)(item.docId, item.blockId) }}
                toggle={() => {
                  if (!item.docId) return
                  const { docId, blockId, taskIndex } = item
                  const checked = !item.checked
                  save({ kind: 'check', key: item.key, checked },
                    async () => (await api.toggle({ docId, blockId, taskIndex, checked })).docId)
                }} />)}
            </AnimatePresence></ul>
          </div>)}
        </div>
      </LayoutGroup>
    </div>
  </section>
}

export function TasksView(props: TasksViewProps) {
  const api = props.api ?? window.hjmnote.tasks
  const vaultId = useWorkspace(state => state.status?.activeVault.id)
  const reduced = useReducedMotion()
  if (!api) return <p role="status" className="tasks-empty">待办服务尚未连接</p>
  return <MotionConfig reducedMotion="user" transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
    <Inbox key={vaultId} {...props} api={api} />
  </MotionConfig>
}
