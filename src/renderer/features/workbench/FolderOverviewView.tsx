import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight, ChevronDown, Copy, Ellipsis, FilePlus2, Folder, FolderOpen, FolderPlus, LayoutGrid, List,
  PanelsTopLeft, Pencil, Plus, Search, Table2
} from 'lucide-react'
import { motion } from 'motion/react'
import type { CanvasSummary } from '../../../shared/contracts/canvas'
import type { DatabaseSummary } from '../../../shared/contracts/database'
import type { DocumentSummary } from '../../../shared/types'
import { MenuAction, PageIcon, Popup } from '../../components/common'
import { InlineRenameInput } from './DraggableDocTree'
import { errorMessage } from './api'
import { DocumentMeta, MiniCover, TagStrip } from './DocumentMeta'
import { folderItemCounts, indexUnifiedTree, treeTitle, type UnifiedEntityType, type UnifiedTreeItem } from './treeModel'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import { WorkbenchSearch } from './WorkbenchDialog'

export interface FolderOverviewViewProps {
  folder: DocumentSummary
  childrenDocs: DocumentSummary[]
  allDocs: DocumentSummary[]
  databases?: DatabaseSummary[]
  canvases?: CanvasSummary[]
  onOpenDatabase?: (id: string) => void
  onOpenCanvas?: (id: string) => void
  onCreateDatabase?: (parentId: string) => void
  onCreateCanvas?: (parentId: string) => void
  onOpen: (id: string) => void
  onCreatePage: (parentId: string) => void
  onCreateFolder: (parentId: string) => void
  onRename?: (id: string, title: string) => void
  onDuplicate?: (id: string) => void
}

const filters = [['all', '全部'], ['document', '文档'], ['database', '数据库'], ['canvas', '白板']] as const
const views = [['grid', '网格', LayoutGrid], ['list', '列表', List]] as const
type View = typeof views[number][0]

function EditableTitle({ folder, onRename }: Pick<FolderOverviewViewProps, 'folder' | 'onRename'>) {
  const [draft, setDraft] = useState<string>()
  const cancelled = useRef(false)
  return <h1>
    <input data-commit-on-blur readOnly={!onRename} autoFocus={!!onRename && !folder.title} aria-label="文件夹名称" placeholder="未命名文件夹" maxLength={1024} autoComplete="off" spellCheck={false}
      title={treeTitle(folder)} value={draft ?? folder.title} onChange={event => setDraft(event.target.value)}
      onFocus={event => { cancelled.current = false; event.currentTarget.select() }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || !['Escape', 'Enter'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        cancelled.current = event.key === 'Escape'
        event.currentTarget.blur()
      }}
      onBlur={() => {
        const title = draft?.trim()
        if (!cancelled.current && title && title !== folder.title) onRename?.(folder.id, title)
        setDraft(undefined)
      }} />
  </h1>
}

function itemInfo(item: UnifiedTreeItem, counts: Map<string, number>) {
  switch (item.entityType) {
    case 'database': return {
      label: '数据库', icon: <Table2 size={19} />, updatedAt: item.database.updatedAt,
      count: item.database.rowCount.toLocaleString() + ' 条记录'
    }
    case 'canvas': return {
      label: '白板', icon: <PanelsTopLeft size={19} />, updatedAt: item.canvas.updatedAt,
      count: item.canvas.nodeCount.toLocaleString() + ' 个元素'
    }
    case 'document': return item.doc.kind === 'folder' ? {
      label: '文件夹', icon: <Folder size={19} />, updatedAt: item.doc.updatedAt,
      count: (counts.get(item.id) ?? 0).toLocaleString() + ' 个项目'
    } : {
      label: null, icon: <PageIcon icon={item.doc.icon} size={18} />, updatedAt: item.doc.updatedAt,
      count: item.doc.wordCount.toLocaleString() + ' 字'
    }
  }
}

function FolderContent({ folder, childrenDocs, allDocs, databases, canvases, onOpen, onOpenDatabase,
  onOpenCanvas, onCreatePage, onCreateFolder, onCreateDatabase, onCreateCanvas, onRename, onDuplicate }: FolderOverviewViewProps) {
  const [editing, setEditing] = useState<string>()
  const [pending, setPending] = useState<{ id: string; title?: string }>()
  const [error, setError] = useState('')
  const cards = useRef<HTMLUListElement>(null)
  const [view, setView] = useState<View>('grid')
  const [filter, setFilter] = useState<'all' | UnifiedEntityType>('all')
  const [query, setQuery] = useState('')
  const [now, setNow] = useState(Date.now)
  const { reduced, spring } = useWorkbenchMotion()
  const indicator = useId()
  const filterIndicator = useId()
  const tree = useMemo(() => indexUnifiedTree(allDocs, databases, canvases), [allDocs, databases, canvases])
  const counts = useMemo(() => folderItemCounts(tree), [tree])
  const items = useMemo(() => {
    const direct = tree.groups.get(folder.id) ?? []
    if (childrenDocs === allDocs) return direct
    const included = new Set(childrenDocs.map(doc => doc.id))
    return direct.filter(item => item.entityType !== 'document' || included.has(item.id))
  }, [tree, folder.id, childrenDocs, allDocs])
  const term = query.trim().toLocaleLowerCase()
  const visible = items.filter(item => {
    if (filter !== 'all' && (item.entityType !== filter ||
        (item.entityType === 'document' && item.doc.kind === 'folder'))) return false
    return !term || item.title.toLocaleLowerCase().includes(term) ||
      (item.entityType === 'document' && item.doc.tags.some(tag => tag.name.toLocaleLowerCase().includes(term)))
  })

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  async function act(id: string, title?: string) {
    if (pending) return
    setError('')
    setPending({ id, title })
    try {
      if (title) await onRename?.(id, title)
      else await onDuplicate?.(id)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally { setPending(undefined) }
  }

  const create = [
    ['新建文档', FilePlus2, onCreatePage], ['新建子文件夹', FolderPlus, onCreateFolder],
    ['新建数据库', Table2, onCreateDatabase], ['新建白板', PanelsTopLeft, onCreateCanvas]
  ] as const

  return <section className="wb-folder" aria-label="文件夹总览">
    <div className="wb-folder-inner">
      <header className="wb-folder-head">
        <div className="wb-folder-name">
          <div className="wb-folder-kicker"><FolderOpen size={16} />文件夹
            <span aria-live="polite">{term || filter !== 'all' ? visible.length + ' / ' : ''}{items.length} 个项目</span>
          </div>
          <EditableTitle folder={folder} onRename={onRename} />
        </div>
        <Popup label="在当前文件夹中新建" trigger={
          <motion.button type="button" className="wb-action wb-primary wb-folder-new" aria-label="新建"
            whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
            <Plus size={15} />新建<ChevronDown size={13} />
          </motion.button>}>
          {create.map(([label, Icon, action]) => action && <MenuAction key={label} icon={Icon}
            label={label} onSelect={() => action(folder.id)} />)}
        </Popup>
      </header>
      {!!items.length && <div className="wb-folder-tools">
        <div className="wb-folder-views wb-folder-filters" role="group" aria-label="类型筛选">
          {filters.map(([id, label]) => <motion.button key={id} type="button" aria-pressed={filter === id}
            onClick={() => setFilter(id)} whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
            {id === filter && <motion.span className="wb-view-indicator" layoutId={filterIndicator} transition={spring} />}
            {label}
          </motion.button>)}
        </div>
        <WorkbenchSearch value={query} setValue={setQuery} label="筛选标题或标签" />
        <div className="wb-folder-views" role="group" aria-label="显示方式">
          {views.map(([id, label, Icon]) => <motion.button key={id} type="button" aria-label={label}
            aria-pressed={id === view} title={label} onClick={() => setView(id)}
            whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
            {id === view && <motion.span className="wb-view-indicator" layoutId={indicator} transition={spring} />}
            <Icon size={14} /><span>{label}</span>
          </motion.button>)}
        </div>
      </div>}
      {error && <p role="alert" className="wb-error">{error}</p>}
      {visible.length ? <motion.ul ref={cards} key={view} className="wb-folder-items" data-view={view}
        initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
        {visible.map(item => {
          const { icon, label, count, updatedAt } = itemInfo(item, counts)
          const doc = item.entityType === 'document' ? item.doc : null
          const open = item.entityType === 'document' ? onOpen : item.entityType === 'database' ? onOpenDatabase : onOpenCanvas
          const renaming = editing === item.id
          const title = pending?.id === item.id ? pending.title ?? item.title : item.title
          const Card = renaming ? motion.div : motion.button
          return <li key={item.id} data-card-id={item.id} aria-busy={pending?.id === item.id}>
            <Card type={renaming ? undefined : 'button'} className="wb-folder-item"
              onClick={renaming ? undefined : () => open?.(item.id)} data-entity={item.entityType} title={title}
              whileHover={reduced || renaming || view === 'list' ? undefined : { y: -3 }}
              whileTap={reduced || renaming ? undefined : { scale: .97 }} transition={spring}>
              {view === 'grid' && doc && doc.kind !== 'folder' && <MiniCover cover={doc.cover} />}
              <span className="wb-folder-symbol" data-accent={!!label}>
                {icon}{label && <span className="wb-kind-badge">{label}</span>}
              </span>
              {renaming && doc ? <InlineRenameInput title={doc.title} label={'重命名 ' + item.title}
                onFinish={(next, keyboard) => {
                  setEditing(undefined)
                  if (next) void act(doc.id, next)
                  if (keyboard) requestAnimationFrame(() => cards.current
                    ?.querySelector<HTMLButtonElement>(`[data-card-id="${doc.id}"] .wb-folder-item`)?.focus())
                }} /> : <span className="wb-folder-label">{title}</span>}
              {doc && <TagStrip tags={doc.tags} />}
              <DocumentMeta label={count} updatedAt={updatedAt} now={now} />
              <ArrowUpRight size={15} className="wb-folder-arrow" aria-hidden />
            </Card>
            {doc && !renaming && (onRename || onDuplicate) && <Popup label={'管理 ' + item.title} trigger={
              <motion.button type="button" className="wb-icon wb-folder-menu" aria-label={'更多操作 ' + item.title}
                disabled={!!pending} whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
                <Ellipsis size={16} />
              </motion.button>}>
              {onRename && <MenuAction icon={Pencil} label="重命名" onSelect={() => setEditing(doc.id)} />}
              {onDuplicate && <MenuAction icon={Copy} label="创建副本" onSelect={() => void act(doc.id)} />}
            </Popup>}
          </li>
        })}
      </motion.ul> : <motion.div className="wb-folder-empty" initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }} transition={spring}>
        {items.length ? <>
          <Search size={28} /><h2>没有匹配的项目</h2>
          <button type="button" className="wb-action" onClick={() => { setQuery(''); setFilter('all') }}>清除筛选</button>
        </> : <>
          <FolderOpen size={42} /><h2>这个文件夹还是空的</h2>
          <div className="wb-folder-create">
            {create.map(([label, Icon, action]) => action && <motion.button type="button" className="wb-action"
              key={label} onClick={() => action(folder.id)} whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
              <Icon size={15} />{label}
            </motion.button>)}
          </div>
        </>}
      </motion.div>}
    </div>
  </section>
}

/** Keep drafts, filters and scroll position local to the current folder and split pane. */
export function FolderOverviewView(props: FolderOverviewViewProps) {
  return <FolderContent key={props.folder.id} {...props} />
}
