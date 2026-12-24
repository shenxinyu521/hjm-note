import { memo, useMemo, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronRight, ChevronsUpDown, CircleAlert, Ellipsis, Files, Hash,
  PanelLeft, Plus, Search, SquarePen, Star, Trash2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { displayTitle } from '../../shared/text'
import type { DocumentSummary } from '../../shared/types'
import { SPRING_SNAPPY } from '../motion'
import { useWorkspace } from '../stores/workspaceStore'
import { IconButton, Kbd, MenuAction, MenuSeparator, PageIcon, Popup, themeInfo } from './common'

function VaultMark() {
  return <svg aria-hidden className="vault-mark" width="31" height="31" viewBox="0 0 32 32">
    <rect width="32" height="32" rx="8" fill="var(--accent)" />
    <g fill="none" stroke="var(--accent-foreground)" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
      <path d="M8 9.5 15.8 7l8.2 2.5v14L16 21l-8 2.5zM16 7v14M12 12v6.5M20 12v6.5M12 15.5l4-1.2 4 1.2" />
    </g>
  </svg>
}

const TreeRow = memo(function TreeRow({ page, depth, hasChildren, expanded }: {
  page: DocumentSummary; depth: number; hasChildren: boolean; expanded: boolean
}) {
  const active = useWorkspace(state => state.activeId === page.id)
  const { toggleBranch, open, patch, trash, createDoc } = useWorkspace.getState()
  const title = displayTitle(page.title)
  return <div className="tree-row" data-active={active} style={{ paddingLeft: Math.min(4, depth) * 16 + 4 }}>
      {hasChildren ? <IconButton className="tree-chevron" label={(expanded ? '收起 ' : '展开 ') + title}
        aria-expanded={expanded} onClick={() => toggleBranch(page.id)}>
        <ChevronRight size={13} />
      </IconButton> : <span className="w-4 shrink-0" />}
      <button className="tree-link" aria-current={active ? 'page' : undefined} title={title}
        onClick={() => void open(page.id)}
        onKeyDown={event => {
          if (hasChildren && ((event.key === 'ArrowLeft' && expanded) || (event.key === 'ArrowRight' && !expanded))) {
            event.preventDefault()
            toggleBranch(page.id)
          }
        }}>
        <PageIcon icon={page.icon} /><span className="truncate">{title}</span>
      </button>
      <div className="tree-actions">
        <Popup label="文档选项" trigger={<IconButton label={'更多操作 ' + title}><Ellipsis size={15} /></IconButton>}>
          <MenuAction icon={Star} label={page.isFavorite ? '取消收藏' : '加入收藏'} onSelect={() =>
            patch(page.id, { isFavorite: !page.isFavorite }, true)} />
          <MenuAction icon={Plus} label="新建子页面" onSelect={() => void createDoc({ parentId: page.id })} />
          <MenuSeparator />
          <MenuAction icon={Trash2} label="移入回收站" danger onSelect={() => void trash(page.id, 'softDelete')} />
        </Popup>
        <IconButton label={'在 ' + title + ' 下新建子页面'} onClick={() => void createDoc({ parentId: page.id })}>
          <Plus size={15} />
        </IconButton>
      </div>
    </div>
})

function TreeItem({ page, depth, tree }: {
  page: DocumentSummary; depth: number; tree: Map<string | null, DocumentSummary[]>
}) {
  const expanded = useWorkspace(state => !state.collapsed.includes(page.id))
  const children = tree.get(page.id)
  return <li>
    <TreeRow page={page} depth={depth} hasChildren={!!children} expanded={expanded} />
    {children && expanded && <ul>{children.map(child =>
      <TreeItem key={child.id} page={child} depth={depth + 1} tree={tree} />)}</ul>}
  </li>
}

function SavedStatus() {
  const saves = useWorkspace(state => state.saves)
  const flush = useWorkspace(state => state.flush)
  const states = Object.values(saves)
  const failed = states.includes('failed')
  const pending = states.some(state => state === 'pending' || state === 'saving')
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
  const status = useWorkspace(state => state.status)
  const settings = useWorkspace(state => state.settings)
  const { run, showModal } = useWorkspace.getState()
  const [documentsOpen, setDocumentsOpen] = useState(true)
  const [tagsOpen, setTagsOpen] = useState(true)
  const tree = useMemo(() => {
    const nodes = new Map<string | null, DocumentSummary[]>()
    for (const page of docs) {
      if (page.deletedAt !== null) continue
      const siblings = nodes.get(page.parentId) ?? []
      siblings.push(page)
      nodes.set(page.parentId, siblings)
    }
    return nodes
  }, [docs])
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
        <button onClick={() => run('daily')}><CalendarDays />今日日记</button>
        <button onClick={() => showModal('favorites')}><Star />收藏夹</button>
        <button onClick={() => showModal('trash')}><Trash2 />回收站
          <span className="count ml-auto">{docs.filter(doc => doc.deletedAt !== null).length}</span>
        </button>
      </nav>
      <section>
        <div className="section-head">
          <button className="label" aria-expanded={documentsOpen} onClick={() => setDocumentsOpen(!documentsOpen)}>
            文档<ChevronDown size={12} />
          </button>
          <IconButton label="新建根文档" onClick={() => { setDocumentsOpen(true); run('new') }}><Plus size={15} /></IconButton>
        </div>
        {documentsOpen && <nav aria-label="文档树">
          <ul>{tree.get(null)?.map(doc => <TreeItem key={doc.id} page={doc} tree={tree} depth={0} />)}</ul>
          {!tree.size && <button className="empty-hint px-2 py-1" onClick={() => run('new')}>新建第一篇文档</button>}
        </nav>}
      </section>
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
      <button onClick={() => run('theme')} title="切换主题" aria-label={'切换主题，当前' + theme.label}>
        <theme.Icon size={15} />{theme.label}
      </button>
      <SavedStatus />
    </div>
  </aside>
}
