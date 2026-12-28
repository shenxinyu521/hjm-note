import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { FloatingTree } from '@floating-ui/react'
import * as Dialog from '@radix-ui/react-dialog'
import { Command } from 'cmdk'
import { ArrowUpRight, CircleAlert, Command as CommandIcon, CornerDownLeft, X } from 'lucide-react'
import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react'
import type {
  CellValue, DatabaseApi, DatabaseDetail, DatabaseProperty, DatabaseView
} from '../../../shared/contracts/database'
import { DatabaseQueryEngine } from '../../../shared/formula'
import { SPRING_MODAL, SPRING_SNAPPY } from '../../motion'
import type { CsvActions } from './CsvTransfer'
import { DatabaseContext } from './context'
import { DatabaseSession } from '../../../shared/formula/databaseSession'
import { RowPeek } from './RowPeek'
import { defaultConfig, Toolbar, type Panel } from './Toolbar'
import { Button, Editable, Glyph, IconPicker } from './ui'
import { TableView, type TableActions } from './views/TableView'
import { BoardView } from './views/BoardView'
import { CalendarView } from './views/CalendarView'
import { GalleryView } from './views/GalleryView'
import { ListView } from './views/ListView'
import './database.css'

export interface DatabaseCommand {
  id: string
  label: string
  view?: Pick<DatabaseView, 'name' | 'type'> & { selected: boolean }
  run: () => void
}
export interface DatabaseWorkspaceProps {
  databaseId: string
  mode?: 'standalone' | 'inline'
  initialViewId?: string
  onViewChange?: (databaseId: string, viewId: string) => void
  /** Defaults to window.hjmnote.databases when the host binds the feature's IPC contract. */
  api?: DatabaseApi
  renderRowDocument?: (docId: string) => ReactNode
  onOpenDocument?: (docId: string) => void | Promise<void>
  onOpenFull?: (databaseId: string, viewId: string) => void
  onOpenUrl?: (url: string) => void
  registerSession?: (session: DatabaseSession) => () => void
  registerCommands?: (commands: DatabaseCommand[]) => void | (() => void)
}

const views = { table: TableView, board: BoardView, calendar: CalendarView, gallery: GalleryView, list: ListView }

function useRelated(session: DatabaseSession, properties: DatabaseProperty[]) {
  const ids = properties.flatMap(p => p.type === 'relation' && p.config.targetDatabaseId ? [p.config.targetDatabaseId] : [])
    .filter(id => id !== session.id).join(',')
  const [related, setRelated] = useState<DatabaseDetail[]>([])
  useEffect(() => {
    let version = 0
    let targets = new Set<string>()
    async function load() {
      const current = ++version
      const seen = new Set([session.id])
      const pending = new Set(ids ? ids.split(',') : [])
      const results: DatabaseDetail[] = []
      for (const id of pending) {
        if (seen.has(id)) continue
        seen.add(id)
        const detail = await session.api.get(id)
        if (current !== version) return
        if (!detail) continue
        results.push(detail)
        for (const p of detail.properties) {
          if (p.type === 'relation' && p.config.targetDatabaseId) pending.add(p.config.targetDatabaseId)
        }
      }
      targets = pending
      setRelated(results)
    }
    const refresh = () => { void load().catch(session.report) }
    const unsubscribe = session.observeWrites(writer => {
      if (writer.id !== session.id && targets.has(writer.id)) refresh()
    })
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      version++
      unsubscribe()
      window.removeEventListener('focus', refresh)
    }
  }, [session, ids])
  return related
}

function visibleFields(properties: DatabaseProperty[], view: DatabaseView) {
  const ids = view.config.visiblePropertyIds
  const title = properties.find(field => field.type === 'title')
  const visible = properties.filter(field => field !== title && (!ids || ids.includes(field.id)))
  return title ? [title, ...visible] : visible
}

function activeView(detail: DatabaseDetail, id?: string) {
  const view = detail.views.find(item => item.id === id) ?? detail.views[0]!
  if ((view.type === 'board' && !view.config.groupByPropertyId) || (view.type === 'calendar' && !view.config.datePropertyId)) {
    return { ...view, config: { ...view.config, ...defaultConfig(view.type, detail.properties) } }
  }
  return view
}

function Commands({ commands, close }: { commands: DatabaseCommand[]; close: () => void }) {
  const reduced = useReducedMotion()
  return <Dialog.Root open onOpenChange={next => { if (!next) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay asChild>
        <motion.div className="db-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          transition={reduced ? { duration: 0 } : SPRING_MODAL} />
      </Dialog.Overlay>
      <Dialog.Content asChild aria-describedby={undefined}>
        <motion.div className="db-palette" initial={reduced ? false : { y: 4, opacity: 0, scale: .97 }}
          animate={{ y: 0, opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_MODAL}>
          <Dialog.Title className="db-sr">数据库命令</Dialog.Title>
          <Command label="数据库命令" loop>
            <div className="db-flex"><CommandIcon size={17} />
              <Command.Input autoFocus placeholder="搜索数据库命令…" /><kbd>Esc</kbd>
            </div>
            <Command.List>
              <Command.Empty>没有匹配的命令</Command.Empty>
              {commands.map(item => <Command.Item key={item.id} value={item.id} keywords={[item.label]} onSelect={() => {
                close()
                item.run()
              }}>{item.label}<CornerDownLeft size={13} /></Command.Item>)}
            </Command.List>
          </Command>
        </motion.div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function historyKey(event: KeyboardEvent, session: DatabaseSession) {
  const target = event.target
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey ||
    !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z' ||
    !(target instanceof HTMLElement) || target.isContentEditable ||
    target.closest('input,textarea,[role="textbox"],.db-body-slot')) return false
  event.preventDefault()
  event.stopPropagation()
  if (event.shiftKey) session.redo()
  else session.undo()
  return true
}

function Surface({ session, source, mode = 'standalone', initialViewId, renderRowDocument, onOpenDocument, onOpenFull,
  onOpenUrl, onViewChange, registerCommands }: DatabaseWorkspaceProps & { session: DatabaseSession; source: DatabaseDetail }) {
  const [active, setActive] = useState(initialViewId)
  useEffect(() => setActive(initialViewId), [initialViewId])
  const [peekId, peek] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [property, setProperty] = useState<DatabaseProperty | 'new'>()
  const [search, setSearch] = useState('')
  const [commandsOpen, setCommandsOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const csv = useRef<CsvActions>(null)
  const table = useRef<TableActions>(null)
  const [hasSelection, setHasSelection] = useState(false)
  const workspaceRef = useRef<HTMLElement>(null)
  const reduced = useReducedMotion()
  const related = useRelated(session, source.properties)
  const engine = useMemo(() => new DatabaseQueryEngine(source, related), [source, related])
  const detail = useMemo(() => ({ ...source, rows: engine.rows }), [source, engine])
  const { database } = detail
  const view = useMemo(() => activeView(detail, active), [detail, active])
  const visible = useMemo(() => visibleFields(detail.properties, view), [detail.properties, view])
  const result = useMemo(() => engine.query(view.config, search), [engine, view, search])
  const View = views[view.type]
  const row = detail.rows.find(item => item.id === peekId)

  function activate(id: string) {
    setActive(id)
    onViewChange?.(session.id, id)
    setPanel(null)
  }
  function selectPanel(next: Panel | null) {
    setProperty(undefined)
    setPanel(next)
  }
  function manage(field?: DatabaseProperty) {
    setProperty(field ?? 'new')
    setPanel('properties')
  }
  function create(values?: Record<string, CellValue>) { peek(session.createRow(values)) }

  const commands = useMemo<DatabaseCommand[]>(() => {
    const entry = (id: string, label: string, run: () => void) => ({ id: `database.${session.id}.${id}`, label, run })
    return [
      entry('new', '新建记录', () => peek(session.createRow())),
      entry('undo', '撤销数据库操作', () => session.undo()),
      entry('redo', '重做数据库操作', () => session.redo()),
      entry('export', '导出当前视图为 CSV', () => csv.current?.download()),
      entry('import', '导入 CSV 记录…', () => csv.current?.choose()),
      entry('search', '搜索记录', () => searchRef.current?.focus()),
      entry('filter', '筛选记录', () => selectPanel('filter')),
      entry('sort', '设置排序', () => selectPanel('sort')),
      entry('properties', '管理属性', () => selectPanel('properties')),
      entry('add-property', '新建属性', () => manage()),
      entry('add-view', '添加视图', () => selectPanel('add-view')),
      entry('settings', '视图设置', () => selectPanel('settings')),
      entry('row-template', '设置默认行模板', () => selectPanel('template')),
      ...(view.type === 'table' ? [
        entry('select-all', '全选当前视图记录', () => table.current?.selectAll()),
        ...(hasSelection ? [
          entry('set', '批量设置属性', () => table.current?.edit()),
          entry('duplicate', '复制所选记录副本', () => table.current?.duplicate()),
          entry('delete', '批量删除记录', () => table.current?.remove()),
          entry('clear', '取消选择记录', () => table.current?.clear())
        ] : []),
        entry('summary', '设置列汇总', () => workspaceRef.current?.querySelector<HTMLButtonElement>('.db-summary')?.focus()),
        entry('resize', '调整列宽', () => workspaceRef.current?.querySelector<HTMLElement>('.db-resizer')?.focus())
      ] : []),
      ...(onOpenFull ? [entry('full', '完整打开数据库', () => onOpenFull(session.id, view.id))] : []),
      ...detail.views.map(item => ({
        ...entry('view.' + item.id, '切换视图 · ' + item.name, () => activate(item.id)),
        view: { name: item.name, type: item.type, selected: item.id === view.id }
      }))
    ]
  }, [session, detail.views, view.id, view.type, onViewChange, onOpenFull, hasSelection])
  useEffect(() => registerCommands?.(commands), [registerCommands, commands])
  useEffect(() => {
    // A disabled undo button or a filtered-out record can leave focus on body.
    // Only the active standalone pane owns that case, never a sibling or embed.
    if (!registerCommands || commandsOpen || row) return
    const fallback = (event: KeyboardEvent) => {
      if (event.target === document.body) historyKey(event, session)
    }
    window.addEventListener('keydown', fallback)
    return () => window.removeEventListener('keydown', fallback)
  }, [registerCommands, commandsOpen, row, session])

  return <DatabaseContext.Provider value={{ session, detail, view, result, visible, related, manage, peek, create,
    configure: patch => session.updateView(view.id, patch), openUrl: onOpenUrl }}>
    <section ref={workspaceRef} className="db-workspace" data-mode={mode} aria-label={database.title || '数据库'} tabIndex={-1}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented || commandsOpen ||
          !(event.metaKey || event.ctrlKey) || event.altKey) return
        if (historyKey(event.nativeEvent, session)) return
        if (row) return
        if (event.key.toLowerCase() === 'k' && !registerCommands) {
          event.preventDefault()
          selectPanel(null)
          setCommandsOpen(true)
        } else if (event.key.toLowerCase() === 'f' && !event.shiftKey) {
          event.preventDefault()
          searchRef.current?.focus()
        }
      }}>
      {onOpenFull ? <header className="db-flex db-inline-heading">
        <Glyph name={database.icon ?? 'table'} size={16} />
        <strong className="db-clip db-push">{database.title || '未命名数据库'}</strong>
        <motion.button type="button" className="db-btn" onClick={() => onOpenFull(database.id, view.id)}
          whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
          完整打开<ArrowUpRight size={14} />
        </motion.button>
      </header> : <header className="db-heading">
        <div className="db-flex">
          <IconPicker value={database.icon} onChange={icon => session.update({ icon })} size={mode === 'inline' ? 17 : 26} />
          <Editable value={database.title} label="数据库标题" className="db-name" placeholder="未命名数据库"
            onCommit={title => session.update({ title })} />
        </div>
        <Editable value={database.description ?? ''} label="数据库描述" multiline maxLength={10_000}
          className="db-description" placeholder="添加描述…" onCommit={description => session.update({ description })} />
      </header>}
      <Toolbar csv={csv} panel={panel} selectPanel={selectPanel} property={property}
        search={search} setSearch={setSearch} searchRef={searchRef} activate={activate} />
      <motion.div role="tabpanel" aria-label={view.name} className="db-viewport" key={view.id}
        initial={reduced ? false : { y: 3, opacity: .55 }} animate={{ y: 0, opacity: 1 }} transition={SPRING_SNAPPY}>
        {!result.rows.length && !!detail.rows.length && <div className="db-no-results">
          没有符合条件的记录
          <Button onClick={() => {
            setSearch('')
            session.updateView(view.id, { filter: { conjunction: 'and', conditions: [] } })
          }}>清除筛选与搜索</Button>
        </div>}
        {view.type === 'table' ? <TableView ref={table} onSelectionChange={setHasSelection} /> : <View />}
      </motion.div>
      <AnimatePresence>
        {row && <RowPeek key={row.id} row={row} renderRowDocument={renderRowDocument} onOpenDocument={onOpenDocument}
          close={() => { peek(null); void session.flush().then(() => session.load()) }} />}
        {commandsOpen && <Commands key="commands" commands={commands} close={() => setCommandsOpen(false)} />}
      </AnimatePresence>
    </section>
  </DatabaseContext.Provider>
}

function Connected({ api, ...props }: DatabaseWorkspaceProps & { api: DatabaseApi }) {
  const session = useMemo(() => new DatabaseSession(api, props.databaseId,
    api === window.hjmnote?.databases ? window.hjmnote.documents.restore : undefined), [api, props.databaseId])
  const { detail, error, loading } = useSyncExternalStore(session.subscribe, session.snapshot)
  useEffect(() => props.registerSession?.(session), [session, props.registerSession])
  useEffect(() => {
    const refresh = () => { void session.load() }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [session])
  return <>
    {detail ? <Surface {...props} session={session} source={detail} /> :
      <div className="db-empty">{loading ? '正在打开数据库…' : error}
        {!loading && <Button onClick={() => void session.load()}>重新加载</Button>}
      </div>}
    <AnimatePresence>
      {detail && error && <motion.div className="db-alert db-flex" role="alert"
        initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={SPRING_SNAPPY}>
        <CircleAlert size={15} />{error}
        <Button label="关闭提示" onClick={session.dismiss}><X size={14} /></Button>
      </motion.div>}
    </AnimatePresence>
  </>
}

export function DatabaseWorkspace(props: DatabaseWorkspaceProps) {
  const api = props.api ?? window.hjmnote.databases
  if (!api) return <div className="db-empty" role="status">数据库服务尚未连接</div>
  return <MotionConfig reducedMotion="user" transition={SPRING_SNAPPY}>
    <FloatingTree><Connected key={props.databaseId} {...props} api={api} /></FloatingTree>
  </MotionConfig>
}
