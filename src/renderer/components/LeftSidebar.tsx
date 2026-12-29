import { useEffect, useMemo, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  ArrowUpCircle, ArrowUpDown, ArrowUpRight, CalendarDays, CheckSquare, ChevronDown, ChevronRight, ChevronsUpDown,
  CircleAlert, Copy, Ellipsis, Feather, FilePlus2, FoldVertical, FolderPlus, FolderUp, Hash, LayoutTemplate, MessageSquarePlus, Network, PanelLeft,
  PanelsTopLeft, Pencil, Pin, Plus, Search, Settings, Settings2, SquarePen, Star, Table2, Trash2, UnfoldVertical
} from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { DOCUMENT_MIME, FOLDER_MIME, MAX_FOLDER_CARDS } from '../features/canvas/drops'
import { shortDayTag } from '../features/workbench/calendar'
import {
  filterKnowledgeTreeDocs, listRecentDailyDocs, treeTitle, type CollectionItem, type UnifiedTreeItem
} from '../features/workbench/treeModel'
import { localDateKey } from '../../shared/text'
import type { DocumentSummary, TagWithCount } from '../../shared/types'
import { useDesktop } from '../features/desktop'
import { shortcutKeys } from '../features/desktop/capture'
import { DailyCalendarWidget, DraggableDocTree } from '../features/workbench'
import { SPRING_PANEL, SPRING_SNAPPY } from '../motion'
import { useWorkspace } from '../stores/workspaceStore'
import { IconButton, Kbd, MenuAction, MenuSeparator, Popup } from './common'

function VaultMark() {
  return <svg aria-hidden className="vault-mark" width="31" height="31" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="8" fill="var(--accent)" />
    <g fill="none" stroke="var(--accent-foreground)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
      <path d="M8 9.5 15.8 7l8.2 2.5v14L16 21l-8 2.5zM16 7v14M12 12v6.5M20 12v6.5M12 15.5l4-1.2 4 1.2" />
    </g>
  </svg>
}

function CreateItems({ parentId, onCreate }: { parentId?: string; onCreate?: () => void }) {
  const { run, createDoc, createDatabase, createCanvas } = useWorkspace.getState()
  const items = [
    ['new', FilePlus2, parentId ? '新建子文档' : '新建文档', () => createDoc({ parentId })],
    ['newFolder', FolderPlus, parentId ? '新建子文件夹' : '新建文件夹', () => createDoc({ kind: 'folder', parentId })],
    ['newDatabase', Table2, '新建数据库', () => createDatabase(parentId)],
    ['newCanvas', PanelsTopLeft, '新建白板', () => createCanvas(parentId)]
  ] as const
  return items.map(([command, Icon, label, create]) => <MenuAction key={command} icon={Icon} label={label}
    hotkey={parentId ? undefined : command} onSelect={() => {
      onCreate?.()
      if (parentId) void create()
      else run(command)
    }} />)
}

function CollectionMenu({ item, onRename }: { item: CollectionItem; onRename?: () => void }) {
  const { openDatabase, openCanvas, moveDatabase, moveCanvas, deleteDatabase, deleteCanvas } = useWorkspace.getState()
  const database = item.entityType === 'database'
  return <>
    <MenuAction icon={ArrowUpRight} label="打开" onSelect={() => (database ? openDatabase : openCanvas)(item.id)} />
    {onRename && <MenuAction icon={Pencil} label="重命名" onSelect={onRename} />}
    {item.parentId !== null && <MenuAction icon={FolderUp} label="移出到根目录"
      onSelect={() => void (database ? moveDatabase : moveCanvas)(item.id, null)} />}
    <MenuSeparator />
    <MenuAction icon={Trash2} label={database ? '删除数据库' : '删除白板'} danger
      onSelect={() => void (database ? deleteDatabase : deleteCanvas)(item.id)} />
  </>
}

function TreeMenu({ page, onRename }: { page: DocumentSummary; onRename?: () => void }) {
  const { patch, trash, showModal, duplicateDoc } = useWorkspace.getState()
  return <>
    <CreateItems parentId={page.id} />
    <MenuSeparator />
    {onRename && <MenuAction icon={Pencil} label="重命名" onSelect={onRename} />}
    <MenuAction icon={Copy} label="创建副本" onSelect={() => void duplicateDoc(page.id)} />
    <MenuAction icon={Star} label={page.isFavorite ? '取消收藏' : '加入收藏'} onSelect={() =>
      patch(page.id, { isFavorite: !page.isFavorite }, true)} />
    {page.kind !== 'folder' && <MenuAction icon={LayoutTemplate} label="存为模板"
      onSelect={() => showModal('saveTemplate', page.id)} />}
    <MenuSeparator />
    <MenuAction icon={Trash2} label="移入回收站" danger onSelect={() => void trash(page.id)} />
  </>
}

function TreeActions({ page, onRename }: { page: DocumentSummary; onRename: () => void }) {
  return <Popup label="文档选项" trigger={<IconButton label={'更多操作 ' + treeTitle(page)}><Ellipsis size={15} /></IconButton>}>
    <TreeMenu page={page} onRename={onRename} />
  </Popup>
}

function SavedStatus() {
  const saves = useWorkspace(state => state.saves)
  const flush = useWorkspace(state => state.flush)
  const canvasSaving = useWorkspace(state => state.canvasSaving)
  const canvasError = useWorkspace(state => state.canvasError)
  const states = Object.values(saves)
  const failed = canvasError || states.includes('failed')
  const pending = canvasSaving || states.some(state => state === 'pending' || state === 'saving')
  if (failed) return <button className="caption flex items-center gap-1 text-danger" onClick={() => void flush()}>
    <CircleAlert size={12} />重试保存</button>
  return <span className="caption flex items-center gap-1.5 text-secondary" role="status">
    <span className={'size-1.5 rounded-full ' + (pending ? 'bg-accent' : 'bg-success')} />
    {pending ? '保存中…' : '本地已保存'}
  </span>
}

export function LeftSidebar() {
  const reduced = useReducedMotion()
  const isMac = useWorkspace(state => state.isMac)
  const docs = useWorkspace(state => state.docs)
  const tags = useWorkspace(state => state.tags)
  const pinnedTagIds = useWorkspace(state => state.pinnedTagIds)
  const status = useWorkspace(state => state.status)
  const databases = useWorkspace(state => state.databases)
  const canvases = useWorkspace(state => state.canvases)
  const { openCapture, openSettings, state: desktop, updateState } = useDesktop()
  const hasUpdate = updateState?.status === 'available' || updateState?.status === 'downloaded'
  const active = useWorkspace(state => state.activeTab)
  const pendingTreeRenameId = useWorkspace(state => state.pendingTreeRenameId)
  const {
    run, showModal, selectDate, open, move, patch, renameCollection, togglePinTag,
    openDatabase, openCanvas, moveDatabase, moveCanvas, clearPendingTreeRename
  } = useWorkspace.getState()
  const activeItem = active && (active.kind === 'document' || active.kind === 'database' || active.kind === 'canvas')
    ? { kind: active.kind, id: active.refId } : null
  const openTasks = useWorkspace(state => state.tasksOverview?.totalOpen)
  const [context, setContext] = useState<{
    x: number; y: number
  } & ({ page: DocumentSummary } | { collection: CollectionItem } | { tag: TagWithCount })>()
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [showAllDaily, setShowAllDaily] = useState(false)
  const [documentsOpen, setDocumentsOpen] = useState(true)
  const [tagsOpen, setTagsOpen] = useState(true)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [sortMode, setSortMode] = useState<'manual' | 'updated' | 'title'>('manual')
  const [expandSignal, setExpandSignal] = useState<{ mode: 'expand' | 'collapse'; token: number }>()
  useEffect(() => {
    if (!pendingTreeRenameId) return
    setDocumentsOpen(true)
    // Radix closes after onSelect and restores focus in a timer on unmount.
    // Queue the rename after that commit so the trigger cannot blur the input.
    let timer: number | undefined
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        setRenamingId(pendingTreeRenameId)
        clearPendingTreeRename()
      }, 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
    }
  }, [pendingTreeRenameId, clearPendingTreeRename])

  const tree = useMemo(() => filterKnowledgeTreeDocs(docs, databases, canvases), [docs, databases, canvases])
  const sortedTags = useMemo(() => {
    const pinned = new Set(pinnedTagIds)
    return [...tags].sort((a, b) => {
      const pa = pinned.has(a.id) ? pinnedTagIds.indexOf(a.id) : Number.MAX_SAFE_INTEGER
      const pb = pinned.has(b.id) ? pinnedTagIds.indexOf(b.id) : Number.MAX_SAFE_INTEGER
      if (pa !== pb) return pa - pb
      return b.count - a.count || (a.id < b.id ? -1 : 1)
    })
  }, [tags, pinnedTagIds])

  async function commitRename(item: UnifiedTreeItem, nextTitle: string) {
    setRenamingId(null)
    if (item.entityType === 'document') patch(item.id, { title: nextTitle }, true)
    else await renameCollection(item.entityType, item.id, nextTitle)
  }
  const dailyDocs = useMemo(() => listRecentDailyDocs(docs), [docs])
  const activeDaily = active?.kind === 'document'
    ? dailyDocs.find(page => page.id === active.refId)
    : undefined
  const dailyKey = activeDaily?.dailyKey
  const todayKey = localDateKey()
  const visibleDailyDocs = showAllDaily ? dailyDocs : dailyDocs.slice(0, 6)
  const dates = useMemo(() => dailyDocs.flatMap(page => page.dailyKey ?
    [{ docId: page.id, dailyKey: page.dailyKey, wordCount: page.wordCount }] : []), [dailyDocs])
  const trashCount = docs.filter(doc => doc.deletedAt !== null).length
  const vault = status?.activeVault

  return <aside aria-label="侧边栏" className="sidebar">
    <div className="sidebar-chrome drag" style={{ paddingLeft: isMac ? 76 : 16 }}>
      <span className="brand">HJM·NOTE</span>
      <IconButton label="收起侧边栏" hotkey="sidebar" onClick={() => run('sidebar')}><PanelLeft size={17} /></IconButton>
    </div>
    <div className="vault-row">
      <motion.button className="vault-selector" aria-label="切换知识库" title={vault?.path}
        onClick={() => run('vault')} whileTap={reduced ? undefined : { scale: 0.97 }} transition={SPRING_SNAPPY}>
        <span className="relative shrink-0"><VaultMark /><span className="local-dot" /></span>
        <span className="truncate">{vault?.name}</span><ChevronsUpDown size={14} className="text-muted" />
      </motion.button>
      <IconButton label="新建文档" hotkey="new" onClick={() => run('new')}><SquarePen size={17} /></IconButton>
    </div>
    <button className="search-trigger" onClick={() => run('search')}>
      <Search size={15} /><span className="grow truncate text-left">搜索文档与内容…</span><Kbd id="search" />
    </button>
    <div className="sidebar-scroll">
      <nav aria-label="快捷访问" className="quick-nav">
        <motion.button aria-label="闪念速记" onClick={openCapture}
          whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
          <Feather /><span className="grow">闪念速记</span>
          <kbd>{shortcutKeys(desktop.preferences.quickCaptureShortcut, isMac).join(isMac ? '' : '+')}</kbd>
        </motion.button>
        <div className="daily-shortcut" data-active={activeDaily ? 'true' : undefined}>
          <button aria-label="今日日记" aria-current={activeDaily ? 'page' : undefined} onClick={() => run('daily')}>
            <CalendarDays /><span className="grow">今日日记</span>
          </button>
          <button type="button" className="daily-toggle"
            aria-label={calendarOpen ? '收起日记日历' : '展开日记日历'}
            title={calendarOpen ? '收起日记日历' : `展开日记日历${dailyDocs.length ? `（共 ${dailyDocs.length} 篇）` : ''}`}
            aria-expanded={calendarOpen} onClick={() => setCalendarOpen(!calendarOpen)}>
            {dailyDocs.length > 0 && <span className="count">{dailyDocs.length}</span>}
            <motion.span className="daily-chevron" initial={false} animate={{ rotate: calendarOpen ? 90 : 0 }}
              transition={reduced ? { duration: 0 } : SPRING_SNAPPY}><ChevronRight size={14} /></motion.span>
          </button>
        </div>
        <AnimatePresence initial={false}>
          {calendarOpen && <motion.div className="calendar-wrap"
            initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_PANEL}>
            <div className="daily-drawer">
              <DailyCalendarWidget dailyKey={dailyKey} dates={dates} onSelectDate={selectDate} />
              {dailyDocs.length > 0 && <div className="daily-recent" role="region" aria-label="近期日记">
                <div className="daily-recent-head">
                  <span>近期日记</span>
                  {dailyDocs.length > 6 && <button type="button" className="daily-recent-more"
                    onClick={() => setShowAllDaily(value => !value)}>
                    {showAllDaily ? '收起' : `全部 (${dailyDocs.length})`}
                  </button>}
                </div>
                <div className="daily-recent-list" data-expanded={showAllDaily || undefined}>
                  {visibleDailyDocs.map(doc => {
                    const key = doc.dailyKey ?? doc.title
                    const tag = doc.dailyKey ? shortDayTag(doc.dailyKey, todayKey) : ''
                    const current = active?.kind === 'document' && active.refId === doc.id
                    return <button key={doc.id} type="button" className="daily-recent-item"
                      aria-current={current ? 'page' : undefined}
                      onClick={() => open(doc.id)}
                      onContextMenu={event => {
                        event.preventDefault()
                        setContext({ page: doc, x: event.clientX, y: event.clientY })
                      }}>
                      <span className="daily-recent-dot" aria-hidden />
                      <span className="daily-recent-key">{key}</span>
                      {tag && <span className="daily-recent-tag" data-today={tag === '今天' || undefined}>{tag}</span>}
                      <span className="daily-recent-words">{doc.wordCount} 字</span>
                    </button>
                  })}
                </div>
              </div>}
            </div>
          </motion.div>}
        </AnimatePresence>
        <motion.button aria-label="今日与待办" aria-current={active?.kind === 'tasks' ? 'page' : undefined}
          onClick={() => run('tasks')} whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
          <CheckSquare /><span className="grow">今日与待办</span>
          {openTasks !== undefined && <span className="count" aria-label={openTasks + ' 项未完成'}>{openTasks}</span>}
        </motion.button>
        <button aria-label="知识图谱" aria-current={active?.kind === 'graph' ? 'page' : undefined}
          onClick={() => run('graph')}><Network /><span className="grow">知识图谱</span><Kbd id="graph" /></button>
        <button onClick={() => showModal('favorites')}><Star />收藏夹</button>
      </nav>
      <section>
        <div className="section-head">
          <button className="label" aria-expanded={documentsOpen} onClick={() => setDocumentsOpen(!documentsOpen)}>
            知识目录<ChevronDown size={12} />
          </button>
          <div className="section-actions">
            <Popup label="目录排序与展开" trigger={<IconButton label="目录排序与展开"><ArrowUpDown size={14} /></IconButton>}>
              <MenuAction label="手动排序" checked={sortMode === 'manual'} onSelect={() => setSortMode('manual')} />
              <MenuAction label="最近更新" checked={sortMode === 'updated'} onSelect={() => setSortMode('updated')} />
              <MenuAction label="按名称排序" checked={sortMode === 'title'} onSelect={() => setSortMode('title')} />
              <MenuSeparator />
              <MenuAction icon={UnfoldVertical} label="全部展开"
                onSelect={() => { setDocumentsOpen(true); setExpandSignal(s => ({ mode: 'expand', token: (s?.token ?? 0) + 1 })) }} />
              <MenuAction icon={FoldVertical} label="全部折叠"
                onSelect={() => { setDocumentsOpen(true); setExpandSignal(s => ({ mode: 'collapse', token: (s?.token ?? 0) + 1 })) }} />
            </Popup>
            <Popup label="新建内容" trigger={<IconButton label="新建内容"><Plus size={16} /></IconButton>}>
              <CreateItems onCreate={() => setDocumentsOpen(true)} />
            </Popup>
          </div>
        </div>
        {documentsOpen && <DraggableDocTree documents={tree} databases={databases} canvases={canvases}
          activeItem={activeItem} onOpen={open} onOpenDatabase={openDatabase} onOpenCanvas={openCanvas}
          onMove={move} onMoveDatabase={moveDatabase} onMoveCanvas={moveCanvas}
          renamingId={renamingId} onStartRename={item => setRenamingId(item.id)}
          onCommitRename={commitRename} onCancelRename={() => setRenamingId(null)}
          sortMode={sortMode} expandSignal={expandSignal}
          renderActions={page => <TreeActions page={page} onRename={() => setRenamingId(page.id)} />}
          renderCollectionActions={item => <Popup label={item.entityType === 'database' ? '数据库选项' : '白板选项'}
            trigger={<IconButton label={'更多操作 ' + item.title}><Ellipsis size={15} /></IconButton>}>
            <CollectionMenu item={item} onRename={() => setRenamingId(item.id)} />
          </Popup>}
          onCollectionContextMenu={(collection, event) => {
            event.preventDefault()
            setContext({ collection, x: event.clientX, y: event.clientY })
          }}
          onContextMenu={(page, event) => {
            event.preventDefault()
            setContext({ page, x: event.clientX, y: event.clientY })
          }}
          onExportDrag={(page, data) => {
            if (page.kind !== 'folder') return data.setData(DOCUMENT_MIME, page.id)
            const childDocIds = tree.filter(child => child.parentId === page.id && child.kind !== 'folder')
              .slice(0, MAX_FOLDER_CARDS).map(child => child.id)
            data.setData(FOLDER_MIME, JSON.stringify({ folderTitle: treeTitle(page), childDocIds }))
          }} />}
        {context && <Menu.Root open modal={false} onOpenChange={open => { if (!open) setContext(undefined) }}>
          <Menu.Trigger className="wb-menu-anchor" tabIndex={-1} aria-hidden style={{ left: context.x, top: context.y }} />
          <Menu.Portal>
            <Menu.Content aria-label={'page' in context ? '文档选项' : 'tag' in context ? '标签选项' : '项目选项'} align="start" collisionPadding={10} asChild
              onCloseAutoFocus={event => event.preventDefault()}>
              <motion.div className="popup" initial={reduced ? false : { scale: .97, y: 4, opacity: 0 }}
                animate={{ scale: 1, y: 0, opacity: 1 }} transition={SPRING_SNAPPY}>
                {'page' in context
                  ? <TreeMenu page={context.page} onRename={context.page.kind !== 'daily' ? () => setRenamingId(context.page.id) : undefined} />
                  : 'tag' in context
                    ? <>
                      <MenuAction icon={Pin} label={pinnedTagIds.includes(context.tag.id) ? '取消置顶' : '置顶标签'}
                        onSelect={() => void togglePinTag(context.tag.id)} />
                      <MenuAction icon={Settings2} label="管理全部标签…" onSelect={() => showModal('tagManager')} />
                    </>
                    : <CollectionMenu item={context.collection} onRename={() => setRenamingId(context.collection.id)} />}
              </motion.div>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>}
      </section>
      {sortedTags.length > 0 && <section>
        <div className="section-head">
          <button className="label" aria-expanded={tagsOpen} onClick={() => setTagsOpen(!tagsOpen)}>
            标签<ChevronDown size={12} />
          </button>
          <IconButton label="管理全部标签" onClick={() => showModal('tagManager')}><Settings2 size={14} /></IconButton>
        </div>
        {tagsOpen && <nav aria-label="标签" className="tag-nav">{sortedTags.map(tag => {
          const pinned = pinnedTagIds.includes(tag.id)
          return <button key={tag.id} className="wb-tag-tone" data-color={tag.color || undefined}
            onClick={() => showModal('tag', tag.id)}
            onContextMenu={event => {
              event.preventDefault()
              setContext({ tag, x: event.clientX, y: event.clientY })
            }}>
            {tag.color ? <span className="wb-tag-dot sidebar-tag-dot" aria-hidden /> : <Hash size={14} />}
            <span className="truncate">{tag.name}</span>
            {pinned && <Pin size={11} className="sidebar-tag-pin" aria-label="已置顶" />}
            <span className="count ml-auto">{tag.count}</span>
          </button>
        })}</nav>}
      </section>}
      <nav className="secondary-nav" aria-label="知识库工具">
        <button onClick={() => run('templates')}><LayoutTemplate size={15} />模板库</button>
        <button aria-label="回收站" aria-current={active?.kind === 'trash' ? 'page' : undefined}
          onClick={() => run('trashView')}><Trash2 size={15} />回收站
          {!!trashCount && <span className="count ml-auto">{trashCount}</span>}
        </button>
      </nav>
    </div>
    <div className="sidebar-foot">
      <nav className="sidebar-tools" aria-label="桌面工具">
        <IconButton label="偏好设置" hotkey="preferences" onClick={() => openSettings()}><Settings size={16} /></IconButton>
        <IconButton label="问题反馈" hotkey="feedback" onClick={() => run('feedback')}><MessageSquarePlus size={16} /></IconButton>
        {hasUpdate && <IconButton
          label={updateState.status === 'downloaded' ? '更新已就绪，点击重启安装' : `发现新版本 v${updateState.availableVersion ?? ''}`}
          title={updateState.status === 'downloaded' ? '更新已就绪 · 点击重启安装' : `发现新版本 v${updateState.availableVersion ?? ''}`}
          onClick={() => openSettings('updates')}>
          <ArrowUpCircle size={16} className="text-accent" />
        </IconButton>}
      </nav>
      <SavedStatus />
    </div>
  </aside>
}
