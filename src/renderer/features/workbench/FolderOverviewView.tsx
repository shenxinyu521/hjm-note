import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, FilePlus2, Folder, FolderOpen, FolderPlus, LayoutGrid, List, Search } from 'lucide-react'
import { motion } from 'motion/react'
import type { DocumentSummary } from '../../../shared/types'
import { PageIcon } from '../../components/common'
import { DocumentMeta, MiniCover, TagStrip } from './DocumentMeta'
import { folderDocumentCounts, isTreeKind, treeTitle } from './treeModel'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import { WorkbenchSearch } from './WorkbenchDialog'

export interface FolderOverviewViewProps {
  folder: DocumentSummary
  childrenDocs: DocumentSummary[]
  allDocs: DocumentSummary[]
  onOpen: (id: string) => void
  onCreatePage: (parentId: string) => void
  onCreateFolder: (parentId: string) => void
  onRename: (id: string, title: string) => void
}

const views = [['grid', '网格', LayoutGrid], ['list', '列表', List]] as const
type View = typeof views[number][0]

function EditableTitle({ folder, onRename }: Pick<FolderOverviewViewProps, 'folder' | 'onRename'>) {
  const [draft, setDraft] = useState<string>()
  const cancelled = useRef(false)
  return <h1>
    <input data-commit-on-blur autoFocus={!folder.title} aria-label="文件夹名称" placeholder="未命名文件夹" maxLength={1024} autoComplete="off" spellCheck={false}
      title={treeTitle(folder)} value={draft ?? folder.title} onChange={event => setDraft(event.target.value)}
      onFocus={event => { cancelled.current = false; event.currentTarget.select() }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !['Escape', 'Enter'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        cancelled.current = event.key === 'Escape'
        event.currentTarget.blur()
      }}
      onBlur={() => {
        const title = draft?.trim()
        if (!cancelled.current && title && title !== folder.title) onRename(folder.id, title)
        setDraft(undefined)
      }} />
  </h1>
}

function FolderContent({ folder, childrenDocs, allDocs, onOpen, onCreatePage, onCreateFolder, onRename }:
  FolderOverviewViewProps) {
  const [view, setView] = useState<View>('grid')
  const [query, setQuery] = useState('')
  const [now, setNow] = useState(Date.now)
  const { reduced, spring } = useWorkbenchMotion()
  const indicator = useId()
  const counts = useMemo(() => folderDocumentCounts(allDocs), [allDocs])
  const items = useMemo(() => childrenDocs.filter(doc =>
    doc.parentId === folder.id && doc.deletedAt === null && isTreeKind(doc.kind)), [childrenDocs, folder.id])
  const term = query.trim().toLocaleLowerCase()
  const visible = term ? items.filter(doc => treeTitle(doc).toLocaleLowerCase().includes(term)
    || doc.tags.some(tag => tag.name.toLocaleLowerCase().includes(term))) : items

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const create = <div className="wb-folder-create">
    <button type="button" className="wb-action" onClick={() => onCreateFolder(folder.id)}>
      <FolderPlus size={15} />新建子文件夹
    </button>
    <button type="button" className="wb-action wb-primary" onClick={() => onCreatePage(folder.id)}>
      <FilePlus2 size={15} />新建文档
    </button>
  </div>

  return <section className="wb-folder" aria-label="文件夹总览">
    <div className="wb-folder-inner">
      <header className="wb-folder-head">
        <div className="wb-folder-name">
          <div className="wb-folder-kicker"><FolderOpen size={16} />文件夹
            <span aria-live="polite">{term ? visible.length + ' / ' : ''}{items.length} 个项目</span>
          </div>
          <EditableTitle folder={folder} onRename={onRename} />
        </div>
        {!!items.length && create}
      </header>
      {!!items.length && <div className="wb-folder-tools">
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
      {visible.length ? <motion.ul key={view} className="wb-folder-items" data-view={view}
        initial={reduced ? false : { opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
        {visible.map(doc => {
          const isFolder = doc.kind === 'folder'
          const title = treeTitle(doc)
          const count = isFolder ? (counts.get(doc.id) ?? 0).toLocaleString() + ' 篇文档'
            : doc.wordCount.toLocaleString() + ' 字'
          return <li key={doc.id}>
            <motion.button type="button" className="wb-folder-item" onClick={() => onOpen(doc.id)}
              title={title} whileHover={reduced || view === 'list' ? undefined : { y: -3 }}
              whileTap={reduced ? undefined : { scale: .98 }} transition={spring}>
              {view === 'grid' && <MiniCover cover={doc.cover} />}
              <span className="wb-folder-symbol" data-folder={isFolder}>
                {isFolder ? <><Folder size={19} /><span className="wb-kind-badge">文件夹</span></>
                  : <PageIcon icon={doc.icon} size={18} />}
              </span>
              <span className="wb-folder-label">{title}</span>
              <TagStrip tags={doc.tags} />
              <DocumentMeta label={count} updatedAt={doc.updatedAt} now={now} />
              <ArrowUpRight size={15} className="wb-folder-arrow" aria-hidden />
            </motion.button>
          </li>
        })}
      </motion.ul> : <motion.div className="wb-folder-empty" initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }} transition={spring}>
        {items.length ? <>
          <Search size={28} /><h2>没有匹配的项目</h2>
          <button type="button" className="wb-action" onClick={() => setQuery('')}>清除筛选</button>
        </> : <>
          <FolderOpen size={42} /><h2>这个文件夹还是空的</h2>
          <p>写下第一篇文档，或用子文件夹整理主题。</p>
          {create}
        </>}
      </motion.div>}
    </div>
  </section>
}

/** Keep drafts, filters and scroll position local to the current folder and split pane. */
export function FolderOverviewView(props: FolderOverviewViewProps) {
  return <FolderContent key={props.folder.id} {...props} />
}
