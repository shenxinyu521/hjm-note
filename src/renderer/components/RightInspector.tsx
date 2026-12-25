import { useEffect, useSyncExternalStore } from 'react'
import { Check, CheckSquare, Command, FilePlus2, Folder, FolderOpen, FolderPlus, Maximize, PanelsTopLeft, Plus, Table2, Trash2 } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { displayTitle } from '../../shared/text'
import type { DocumentDetail, DocumentSummary } from '../../shared/types'
import { SPRING_SNAPPY } from '../motion'
import { viewInfo } from '../features/database/ui'
import { VersionHistoryPanel } from '../features/portability'
import { BacklinksPanel } from '../features/knowledge'
import { treeTitle } from '../features/workbench/treeModel'
import { isTreePage } from '../stores/workspaceLayout'
import { useWorkspace } from '../stores/workspaceStore'
import { formatBytes, formatDate, IconButton, inspectorPanels as panels, Kbd, PageIcon } from './common'

function PageList({ pages }: { pages: (Pick<DocumentSummary, 'id' | 'icon' | 'title'> & Partial<Pick<DocumentSummary, 'kind'>>)[] }) {
  const open = useWorkspace(state => state.open)
  return pages.map(item => <button key={item.id} className="linked-page" onClick={() => void open(item.id)}>
    {item.kind === 'folder' ? <Folder size={15} /> : <PageIcon icon={item.icon} size={15} />}
    <span className="truncate">{treeTitle({ kind: item.kind ?? 'page', title: item.title })}</span>
  </button>)
}

function OutlinePanel({ page }: { page: DocumentDetail }) {
  const { run } = useWorkspace.getState()
  const docs = useWorkspace(state => state.docs)
  const headings = useWorkspace(state => state.headings)
  const activeHeading = useWorkspace(state => state.activeHeading)
  const minLevel = Math.min(...headings.map(heading => heading.level))
  const children = docs.filter(doc => doc.parentId === page.id && isTreePage(doc))
  const jump = (blockId: string | null) => useWorkspace.setState({ jump: { blockId }, activeHeading: blockId })
  return <>
    {page.kind !== 'folder' && <div className="page-outline">
      <button className="outline-title" title={displayTitle(page.title)} onClick={() => jump(null)}>
        {displayTitle(page.title)}
      </button>
      {headings.length ? <div className="outline-list">
        {headings.map(({ blockId, level, text }) => <button key={blockId} aria-current={
          blockId === (activeHeading ?? headings[0]?.blockId) ? 'location' : undefined}
          style={{ paddingLeft: 16 + (level - minLevel) * 12 }} onClick={() => jump(blockId)}>
          <span className="truncate">{text || '无标题'}</span>
        </button>)}
      </div> : <p className="empty-hint mt-2">在行首输入 # 和空格添加标题，即可在此导航。</p>}
    </div>}
    {isTreePage(page) && <section className="inspector-section">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="label">子页面<span className="count">{children.length}</span></h3>
        <IconButton label="新建子页面" hotkey="child" onClick={() => run('child')}><Plus size={15} /></IconButton>
      </div>
      <PageList pages={children} />
      {!children.length && <button className="empty-hint" onClick={() => run('child')}>在此文档下创建子页面</button>}
    </section>}
  </>
}

function VaultFacts() {
  const status = useWorkspace(state => state.status)
  if (!status) return null
  const { stats, activeVault } = status
  return <section className="inspector-section">
    <h3 className="label mb-4">{activeVault.name}</h3>
    <dl className="facts">
      <dt>文档</dt><dd>{stats.documentCount}</dd>
      <dt>内容块</dt><dd>{stats.blockCount}</dd>
      <dt>标签</dt><dd>{stats.tagCount}</dd>
      <dt>数据库大小</dt><dd>{formatBytes(stats.dbSizeBytes)}</dd>
    </dl>
  </section>
}

function InfoPanel({ page }: { page: DocumentDetail }) {
  return <>
    <h3 className="label mb-4">页面信息</h3>
    <dl className="facts">
      <dt>字数</dt><dd>{page.wordCount.toLocaleString()}</dd>
      <dt>字符数</dt><dd>{Array.from(page.plainText).length.toLocaleString()}</dd>
      <dt>创建时间</dt><dd>{formatDate(page.createdAt)}</dd>
      <dt>修改时间</dt><dd>{formatDate(page.updatedAt)}</dd>
      <dt>修订版本</dt><dd>{page.revision}</dd>
    </dl>
    <div className="mt-4 text-xs text-secondary">文档 ID · UUIDv7</div>
    <code className="mt-1 block select-text font-mono text-xs leading-5">{page.id}</code>
    <VaultFacts />
  </>
}

function FolderInspector({ page }: { page: DocumentSummary }) {
  const docs = useWorkspace(state => state.docs)
  const databases = useWorkspace(state => state.databases)
  const canvases = useWorkspace(state => state.canvases)
  const { createDoc, createDatabase, createCanvas } = useWorkspace.getState()
  const reduced = useReducedMotion()
  const children = docs.filter(doc => doc.parentId === page.id && isTreePage(doc))
  const pages = children.filter(doc => doc.kind !== 'folder')
  const actions = [
    ['新建子文档', FilePlus2, () => createDoc({ parentId: page.id })],
    ['新建子文件夹', FolderPlus, () => createDoc({ kind: 'folder', parentId: page.id })],
    ['新建数据库', Table2, () => createDatabase(page.id)],
    ['新建白板', PanelsTopLeft, () => createCanvas(page.id)]
  ] as const
  return <>
    <h2 className="inspector-tabs collection-title"><FolderOpen size={15} />
      <span className="truncate">{treeTitle(page)}</span>
    </h2>
    <div className="inspector-body">
      <h3 className="label mb-4">文件夹概览</h3>
      <dl className="facts" aria-label="目录统计">
        <dt>子文件夹</dt><dd>{children.length - pages.length}</dd>
        <dt>文档</dt><dd>{pages.length}</dd>
        <dt>数据库</dt><dd>{databases.filter(db => db.docId === page.id && db.deletedAt === null).length}</dd>
        <dt>白板</dt><dd>{canvases.filter(board => board.parentId === page.id && board.deletedAt === null).length}</dd>
        <dt>总字数</dt><dd>{pages.reduce((sum, doc) => sum + doc.wordCount, 0).toLocaleString()}</dd>
        <dt>创建时间</dt><dd>{formatDate(page.createdAt)}</dd>
        <dt>修改时间</dt><dd>{formatDate(page.updatedAt)}</dd>
      </dl>
      <section className="inspector-section">
        <h3 className="label mb-2">快速新建</h3>
        {actions.map(([label, Icon, create]) => <motion.button key={label} type="button" className="linked-page"
          whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY} onClick={() => void create()}>
          <Icon size={15} />{label}
        </motion.button>)}
      </section>
      <VaultFacts />
    </div>
  </>
}

function CollectionInspector({ databaseId }: { databaseId?: string }) {
  const db = useWorkspace(state => state.databases.find(db => db.id === databaseId))
  const commands = useWorkspace(state => state.databaseCommands)
  const docs = useWorkspace(state => state.docs)
  const trash = docs.filter(page => page.deletedAt !== null)
  const Icon = db ? Table2 : Trash2
  return <>
    <h2 className="inspector-tabs collection-title"><Icon size={15} />
      <span className="truncate">{db ? db.title || '未命名数据库' : '回收站'}</span>
    </h2>
    <div className="inspector-body">
      {db ? <>
        <h3 className="label mb-2">视图</h3>
        {commands.map(({ id, view, run }) => {
          if (!view) return null
          const Glyph = viewInfo[view.type][1]
          return <button key={id} className="linked-page" aria-label={'切换到' + view.name}
            aria-pressed={view.selected} onClick={run}>
            <Glyph size={15} /><span className="truncate">{view.name}</span>
            {view.selected && <Check className="ml-auto" size={14} />}
          </button>
        })}
        <section className="inspector-section">
          <h3 className="label mb-4">数据库信息</h3>
          <dl className="facts">
            <dt>全部记录</dt><dd>{db.rowCount.toLocaleString()}</dd>
            <dt>创建时间</dt><dd>{formatDate(db.createdAt)}</dd>
            <dt>修改时间</dt><dd>{formatDate(db.updatedAt)}</dd>
          </dl>
        </section>
      </> : <>
        <h3 className="label mb-4">已移入回收站</h3>
        <dl className="facts">
          <dt>文档</dt><dd>{trash.filter(page => page.kind === 'page').length}</dd>
          <dt>文件夹</dt><dd>{trash.filter(page => page.kind === 'folder').length}</dd>
          <dt>日记</dt><dd>{trash.filter(page => page.kind === 'daily').length}</dd>
          <dt>数据库记录</dt><dd>{trash.filter(page => page.kind === 'database_row').length}</dd>
          <dt>模板</dt><dd>{trash.filter(page => page.kind === 'template').length}</dd>
        </dl>
      </>}
      <VaultFacts />
    </div>
  </>
}

function TasksInspector() {
  const overview = useWorkspace(state => state.tasksOverview)
  const commands = useWorkspace(state => state.taskCommands)
  const run = useWorkspace(state => state.run)
  return <>
    <h2 className="inspector-tabs collection-title"><CheckSquare size={15} />待办概览</h2>
    <div className="inspector-body">
      {overview && <dl className="facts">
        <dt>今日剩余</dt><dd>{overview.todayCount - overview.todayCompleted}</dd>
        <dt>今日完成</dt><dd>{overview.todayCompleted}</dd>
        <dt>全部未完成</dt><dd>{overview.totalOpen}</dd>
        <dt>全部已完成</dt><dd>{overview.totalCompleted}</dd>
      </dl>}
      <section className="inspector-section">
        <button className="linked-page" onClick={() => run('daily')}>打开今日日记<span className="grow" /><Kbd id="daily" /></button>
        {commands.filter(item => item.id === 'tasks.refresh' || item.id === 'tasks.rollover').map(item =>
          <button key={item.id} className="linked-page" onClick={item.run}>{item.label}</button>)}
      </section>
    </div>
  </>
}

function CanvasInspector({ id }: { id: string }) {
  const session = useWorkspace.getState().canvasSession(id)
  const { detail } = useSyncExternalStore(session.subscribe, session.snapshot)
  const docs = useWorkspace(state => state.docs)
  const fit = useWorkspace(state => state.canvasCommands.find(item => item.id.endsWith('.fit')))
  const sources = new Set(detail?.nodes.map(node => node.refDocId).filter(Boolean))
  const pages = docs.filter(doc => sources.has(doc.id) && doc.deletedAt === null)
  return <>
    <h2 className="inspector-tabs collection-title"><PanelsTopLeft size={15} />
      <span className="truncate">{detail?.canvas.title || '未命名白板'}</span>
    </h2>
    <div className="inspector-body">
      <h3 className="label mb-4">白板概览</h3>
      <dl className="facts">
        <dt>元素</dt><dd>{detail?.nodes.length ?? 0}</dd>
        <dt>连线</dt><dd>{detail?.edges.length ?? 0}</dd>
        <dt>修改时间</dt><dd>{detail && formatDate(detail.canvas.updatedAt)}</dd>
      </dl>
      {!!pages.length && <section className="inspector-section">
        <h3 className="label mb-2">引用文档<span className="count">{pages.length}</span></h3>
        <PageList pages={pages} />
      </section>}
      {fit && <section className="inspector-section">
        <button className="linked-page" onClick={fit.run}><Maximize size={15} />
          适应画布<span className="grow" /><kbd>{fit.shortcut}</kbd></button>
      </section>}
    </div>
  </>
}

function DocumentInspector() {
  const panel = useWorkspace(state => state.panel)
  const { run, navigate, load, flush, acceptPage } = useWorkspace.getState()
  const graph = useWorkspace(state => state.activeTab?.kind === 'graph')
  const id = useWorkspace(state => state.activeTab?.kind === 'graph' ? state.activeTab.refId : state.activeId)
  const page = useWorkspace(state => id ? state.details[id] : undefined)
  const available = useWorkspace(state => state.docs.some(doc => doc.id === id && doc.deletedAt === null))
  useEffect(() => {
    if (graph && id && available && !page) void load(id)
  }, [graph, id, available, !!page, load])
  const reduced = useReducedMotion()
  return <>
    <div className="inspector-tabs" role="tablist" aria-label="文档检查器">
      {panels.map(({ id, name, Icon }, index) => <button key={id} role="tab" aria-selected={panel === id}
        aria-controls="panel" tabIndex={panel === id ? 0 : -1} id={'panel-' + id}
        onClick={() => useWorkspace.setState({ panel: id })}
        onKeyDown={event => {
          if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
          const next = panels[(index + (event.key === 'ArrowLeft' ? -1 : 1) + panels.length) % panels.length]!
          useWorkspace.setState({ panel: next.id })
          document.getElementById('panel-' + next.id)?.focus()
        }}>
        <Icon size={15} />{name}
        {panel === id && <motion.span layoutId="panel-indicator" className="panel-indicator"
          transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
      </button>)}
    </div>
    <div role="tabpanel" id="panel" aria-labelledby={'panel-' + panel} className="inspector-body" data-panel={panel} key={page?.id + panel}>
      {!page ? <p className="empty-hint">打开文档即可查看{panels.find(item => item.id === panel)?.name}。</p>
        : panel === 'outline' ? graph ? <PageList pages={[page]} /> : <OutlinePanel page={page} />
          : panel === 'info' ? <InfoPanel page={page} />
          : panel === 'history' ? <VersionHistoryPanel document={page} flush={flush} onRestored={acceptPage} />
            : <>
              {graph && <PageList pages={[page]} />}
              <BacklinksPanel docId={page.id} docTitle={page.title} onOpenDocument={navigate}
                beforeLink={flush} onOpenGlobalGraph={() => run('graph')} onMentionLinked={source => { void load(source) }} />
            </>}
    </div>
  </>
}

export function RightInspector() {
  const tab = useWorkspace(state => state.activeTab)
  const run = useWorkspace(state => state.run)
  const folder = useWorkspace(state => tab?.kind === 'document'
    ? state.docs.find(doc => doc.id === tab.refId && doc.kind === 'folder' && doc.deletedAt === null) : undefined)
  return <aside className="inspector" aria-label="检查器">
    {tab?.kind === 'tasks' ? <TasksInspector /> : tab?.kind === 'canvas' ? <CanvasInspector id={tab.refId} /> : tab?.kind === 'database' || tab?.kind === 'trash'
      ? <CollectionInspector databaseId={tab.kind === 'database' ? tab.refId : undefined} />
      : folder ? <FolderInspector page={folder} /> : <DocumentInspector />}
    <button className="inspector-command" onClick={() => run('palette')}><Command size={14} />命令面板
      <span className="grow" /><Kbd id="palette" />
    </button>
  </aside>
}
