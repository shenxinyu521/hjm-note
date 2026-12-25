import { useMemo, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { ArrowRightLeft, ArrowUpCircle, CalendarDays, CheckSquare, ChevronDown, ChevronRight, ChevronsUpDown, CircleAlert, Ellipsis, Feather, Files, FolderPlus, Hash,
  LayoutTemplate, Network, PanelLeft, PanelsTopLeft, Plus, Search, Settings, SquarePen, Star, Table2, Trash2 } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { DOCUMENT_MIME, FOLDER_MIME, MAX_FOLDER_CARDS } from '../features/canvas/drops'
import { treeTitle } from '../features/workbench/treeModel'
import type { DocumentSummary } from '../../shared/types'
import { useDesktop } from '../features/desktop'
import { shortcutKeys } from '../features/desktop/capture'
import { DailyCalendarWidget, DraggableDocTree } from '../features/workbench'
import { isTreePage } from '../stores/workspaceLayout'
import { SPRING_PANEL, SPRING_SNAPPY } from '../motion'
import { useWorkspace } from '../stores/workspaceStore'
import { IconButton, Kbd, MenuAction, MenuSeparator, Popup, themeInfo } from './common'

function VaultMark() {
  return <svg aria-hidden className="vault-mark" width="31" height="31" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="8" fill="var(--accent)" />
    <g fill="none" stroke="var(--accent-foreground)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
      <path d="M8 9.5 15.8 7l8.2 2.5v14L16 21l-8 2.5zM16 7v14M12 12v6.5M20 12v6.5M12 15.5l4-1.2 4 1.2" />
    </g>
  </svg>
}

function TreeMenu({ page }: { page: DocumentSummary }) {
  const { patch, createDoc, trash, showModal } = useWorkspace.getState()
  return <>
    <MenuAction icon={Plus} label="新建子文档" onSelect={() => void createDoc({ parentId: page.id })} />
    <MenuAction icon={FolderPlus} label="新建子文件夹"
      onSelect={() => void createDoc({ kind: 'folder', parentId: page.id })} />
    <MenuSeparator />
    <MenuAction icon={Star} label={page.isFavorite ? '取消收藏' : '加入收藏'} onSelect={() =>
      patch(page.id, { isFavorite: !page.isFavorite }, true)} />
    {page.kind !== 'folder' && <MenuAction icon={LayoutTemplate} label="存为模板"
      onSelect={() => showModal('saveTemplate', page.id)} />}
    <MenuSeparator />
    <MenuAction icon={Trash2} label="移入回收站" danger onSelect={() => void trash(page.id)} />
  </>
}

function TreeActions({ page }: { page: DocumentSummary }) {
  const { createDoc } = useWorkspace.getState()
  const title = treeTitle(page)
  return <>
    <Popup label="文档选项" trigger={<IconButton label={'更多操作 ' + title}><Ellipsis size={15} /></IconButton>}>
      <TreeMenu page={page} />
    </Popup>
    <IconButton label={'在 ' + title + ' 下新建子页面'} onClick={() => void createDoc({ parentId: page.id })}>
      <Plus size={15} />
    </IconButton>
  </>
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

function CollectionSection({ kind }: { kind: 'canvas' | 'database' }) {
  const [expanded, setExpanded] = useState(true)
  const reduced = useReducedMotion()
  const canvas = kind === 'canvas'
  const title = canvas ? '白板' : '数据库'
  const command = canvas ? 'newCanvas' : 'newDatabase'
  const Glyph = canvas ? PanelsTopLeft : Table2
  const items = useWorkspace(state => canvas ? state.canvases : state.databases)
  const active = useWorkspace(state => state.activeTab)
  const { run, openDatabase, openCanvas } = useWorkspace.getState()
  return <section>
    <div className="section-head">
      <button className="label" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {title}<ChevronDown size={12} />
      </button>
      <IconButton label={'新建' + title} hotkey={command} onClick={() => {
        setExpanded(true)
        run(command)
      }}><Plus size={15} /></IconButton>
    </div>
    <AnimatePresence initial={false}>
      {expanded && <motion.nav aria-label={title} className={'library-nav ' + kind + '-nav'}
        initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
        exit={{ height: 0, opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_PANEL}>
        {items.map(item => {
          const name = item.title.trim() || '未命名' + title
          return <motion.button key={item.id} title={name}
            aria-current={active?.kind === kind && active.refId === item.id ? 'page' : undefined}
            whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}
            onClick={() => (canvas ? openCanvas : openDatabase)(item.id)}>
            <Glyph size={15} /><span className="truncate">{name}</span>
          </motion.button>
        })}
      </motion.nav>}
    </AnimatePresence>
  </section>
}

export function LeftSidebar() {
  const reduced = useReducedMotion()
  const isMac = useWorkspace(state => state.isMac)
  const docs = useWorkspace(state => state.docs)
  const tags = useWorkspace(state => state.tags)
  const status = useWorkspace(state => state.status)
  const settings = useWorkspace(state => state.settings)
  const { openCapture, openSettings, state: desktop, updateState } = useDesktop()
  const hasUpdate = updateState?.status === 'available' || updateState?.status === 'downloaded'
  const active = useWorkspace(state => state.activeTab)
  const activeId = useWorkspace(state => state.activeId)
  const { run, showModal, selectDate, open, move } = useWorkspace.getState()
  const openTasks = useWorkspace(state => state.tasksOverview?.totalOpen)
  const [context, setContext] = useState<{ page: DocumentSummary; x: number; y: number }>()
  const [calendarOpen, setCalendarOpen] = useState(false)
  const [documentsOpen, setDocumentsOpen] = useState(true)
  const [tagsOpen, setTagsOpen] = useState(true)
  const tree = useMemo(() => docs.filter(isTreePage), [docs])
  const dailyKey = tree.find(page => page.id === activeId)?.dailyKey
  const dates = useMemo(() => tree.flatMap(page => page.dailyKey ?
    [{ docId: page.id, dailyKey: page.dailyKey, wordCount: page.wordCount }] : []), [tree])
  const trashCount = docs.filter(doc => doc.deletedAt !== null).length
  const theme = themeInfo[settings.theme]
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
        <button onClick={() => showModal('all')}><Files />全部文档</button>
        <div className="daily-shortcut">
          <button onClick={() => run('daily')}><CalendarDays />今日日记</button>
          <IconButton label={calendarOpen ? '收起日记日历' : '展开日记日历'} aria-expanded={calendarOpen}
            onClick={() => setCalendarOpen(!calendarOpen)}>
            <motion.span initial={false} animate={{ rotate: calendarOpen ? 90 : 0 }}
              transition={reduced ? { duration: 0 } : SPRING_SNAPPY}><ChevronRight size={14} /></motion.span>
          </IconButton>
        </div>
        <AnimatePresence initial={false}>
          {calendarOpen && <motion.div className="calendar-wrap"
            initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_PANEL}>
            <DailyCalendarWidget dailyKey={dailyKey} dates={dates} onSelectDate={selectDate} />
          </motion.div>}
        </AnimatePresence>
        <motion.button aria-label="今日与待办" aria-current={active?.kind === 'tasks' ? 'page' : undefined}
          onClick={() => run('tasks')} whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
          <CheckSquare /><span className="grow">今日与待办</span>
          {openTasks !== undefined && <span className="count" aria-label={openTasks + ' 项未完成'}>{openTasks}</span>}
        </motion.button>
        <button aria-label="知识图谱" aria-current={active?.kind === 'graph' ? 'page' : undefined}
          onClick={() => run('graph')}><Network /><span className="grow">知识图谱</span><Kbd id="graph" /></button>
        <button onClick={() => run('templates')}><LayoutTemplate />模板库</button>
        <button onClick={() => showModal('favorites')}><Star />收藏夹</button>
        <button aria-label="回收站" aria-current={active?.kind === 'trash' ? 'page' : undefined}
          onClick={() => run('trashView')}><Trash2 />回收站
          {!!trashCount && <span className="count ml-auto">{trashCount}</span>}
        </button>
      </nav>
      <section>
        <div className="section-head">
          <button className="label" aria-expanded={documentsOpen} onClick={() => setDocumentsOpen(!documentsOpen)}>
            文档<ChevronDown size={12} />
          </button>
          <div className="flex items-center">
            <IconButton label="新建文件夹" hotkey="newFolder" onClick={() => { setDocumentsOpen(true); run('newFolder') }}>
              <FolderPlus size={15} />
            </IconButton>
            <IconButton label="新建根文档" hotkey="new" onClick={() => { setDocumentsOpen(true); run('new') }}>
              <Plus size={15} />
            </IconButton>
          </div>
        </div>
        {documentsOpen && <DraggableDocTree documents={tree} activeId={activeId} onOpen={open}
          onMove={move} renderActions={page => <TreeActions page={page} />}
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
            <Menu.Content aria-label="文档选项" align="start" collisionPadding={10} asChild
              onCloseAutoFocus={event => event.preventDefault()}>
              <motion.div className="popup" initial={reduced ? false : { scale: .97, y: 4, opacity: 0 }}
                animate={{ scale: 1, y: 0, opacity: 1 }} transition={SPRING_SNAPPY}>
                <TreeMenu page={context.page} />
              </motion.div>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>}
      </section>
      <CollectionSection kind="database" />
      <CollectionSection kind="canvas" />
      {tags.length > 0 && <section>
        <div className="section-head">
          <button className="label" aria-expanded={tagsOpen} onClick={() => setTagsOpen(!tagsOpen)}>
            标签<ChevronDown size={12} />
          </button>
        </div>
        {tagsOpen && <nav aria-label="标签" className="tag-nav">{tags.map(tag =>
          <button key={tag.id} onClick={() => showModal('tag', tag.id)}>
            <Hash size={14} /><span className="truncate">{tag.name}</span><span className="count ml-auto">{tag.count}</span>
          </button>)}</nav>}
      </section>}
    </div>
    <div className="sidebar-foot">
      <nav className="sidebar-tools" aria-label="桌面工具">
        <IconButton label="偏好设置" hotkey="preferences" onClick={() => openSettings()}><Settings size={16} /></IconButton>
        <IconButton label="导入与导出" hotkey="transfer" onClick={() => run('transfer')}><ArrowRightLeft size={15} /></IconButton>
        <IconButton label="闪念速记" title={'闪念速记  ' +
          shortcutKeys(desktop.preferences.quickCaptureShortcut, isMac).join(isMac ? '' : '+')}
          onClick={openCapture}><Feather size={16} /></IconButton>
        <IconButton label={'切换主题，当前' + theme.label} hotkey="theme" onClick={() => run('theme')}>
          <theme.Icon size={16} />
        </IconButton>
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
