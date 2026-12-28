import { lazy, Suspense, useEffect, useLayoutEffect, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { AlertCircle, X } from 'lucide-react'
import { useWorkspace } from './stores/workspaceStore'
import { useCloudAiBridge, useCloudAiStore } from './stores/cloudAiStore'
import { SPRING_PANEL } from './motion'
import { LeftSidebar } from './components/LeftSidebar'
import { SidebarToggle, Titlebar } from './components/Titlebar'
import { RightInspector } from './components/RightInspector'
import { DocumentStage, EmptyStage } from './components/DocumentStage'
import { CommandPalette } from './components/CommandPalette'
import { VaultSwitcherModal } from './components/VaultSwitcherModal'
import { IconButton } from './components/common'

import type { PaneTab } from '../shared/contracts/workbench'
import { richDocToMarkdown } from '../shared/contracts/portability'
import { localDateKey } from '../shared/text'
import { VaultAssistantDrawer } from './features/ai/assistant'
import { DesktopProvider } from './features/desktop'
import { ImportExportModal, VersionHistoryModal } from './features/portability'
import { ConflictResolverModal, SyncAccountModal } from './features/sync'
import { TasksView } from './features/tasks'
import { DatabaseWorkspace } from './features/database'
import { KnowledgeGraphView } from './features/knowledge'
import {
  SplitWorkbench, TagManagerModal, TemplatesModal, TrashManagerView, UnifiedSearchModal, useSplitStore
} from './features/workbench'
import { RowDocument } from './components/EditorSurface'

const CanvasWorkspace = lazy(async () => ({
  default: (await import('./features/canvas/CanvasWorkspace')).CanvasWorkspace
}))

function TrashTab() {
  const docs = useWorkspace(state => state.docs)
  const { replaceTree, acceptPage } = useWorkspace.getState()
  return <TrashManagerView documents={docs} onDocumentsChange={replaceTree} onRestored={doc => acceptPage(doc, true)} />
}

function renderTabContent(tab: PaneTab, active: boolean) {
  const { navigate, open, registerCommands, registerDatabase, selectDatabaseView,
    canvasSession, registerCanvas, registerCanvasCommands, registerTaskCommands, refreshLibrary } = useWorkspace.getState()
  switch (tab.kind) {
    case 'document': return <DocumentStage tabId={tab.id} docId={tab.refId} active={active} />
    case 'database': return <DatabaseWorkspace databaseId={tab.refId} initialViewId={tab.viewId} onViewChange={selectDatabaseView}
      renderRowDocument={docId => <RowDocument key={docId} docId={docId} />}
      registerSession={registerDatabase} registerCommands={active ? registerCommands : undefined}
      onOpenDocument={open} />
    case 'canvas': return <Suspense fallback={<div className="wb-blank" role="status">正在打开白板…</div>}>
      <CanvasWorkspace canvasId={tab.refId} session={canvasSession(tab.refId)}
        registerSession={registerCanvas} registerCommands={active ? registerCanvasCommands : undefined}
        onOpenDocument={navigate} renderDocumentCard={docId => <RowDocument key={docId} docId={docId} />} />
    </Suspense>
    case 'graph': return <KnowledgeGraphView activeDocId={tab.refId} onOpenDocument={navigate} />
    case 'tasks': return <TasksView onOpenDocument={navigate} onDocumentChanged={refreshLibrary}
      registerCommands={active ? registerTaskCommands : undefined} />
    case 'trash': return <TrashTab />
    default: return <EmptyStage />
  }
}

function newTab(paneId: string) {
  useSplitStore.getState().focusPane(paneId)
  useWorkspace.getState().run('new')
}

function Templates() {
  const { acceptPage, showModal, flush } = useWorkspace.getState()
  const modal = useWorkspace(state => state.modal)
  const currentDocId = useWorkspace(state => state.target ?? state.activeId)
  const vaultId = useWorkspace(state => state.status?.activeVault.id)
  return <TemplatesModal open={modal === 'templates' || modal === 'saveTemplate'} vaultId={vaultId}
    startSaving={modal === 'saveTemplate'} currentDocId={currentDocId}
    beforeSave={flush} onClose={() => showModal(null)}
    onSaved={page => acceptPage(page)} onCreated={page => acceptPage(page, true)} />
}

function closeModal() { useWorkspace.getState().showModal(null) }

function onCaptured(id: string) {
  void useWorkspace.getState().refreshLibrary(id).catch(() => {
    useWorkspace.setState({ error: '速记已保存，暂时无法刷新文档列表' })
  })
}

function UnifiedSearch() {
  const modal = useWorkspace(state => state.modal)
  const vaultId = useWorkspace(state => state.status?.activeVault.id)
  const docs = useWorkspace(state => state.docs)
  const databases = useWorkspace(state => state.databases)
  const canvases = useWorkspace(state => state.canvases)
  const tags = useWorkspace(state => state.tags)
  const { flush, open, openDatabase, openCanvas } = useWorkspace.getState()
  const folders = docs.filter(doc => doc.deletedAt === null && doc.kind === 'folder')
  const recentItems = [
    ...docs.filter(doc => doc.deletedAt === null && (doc.kind === 'page' || doc.kind === 'daily' || doc.kind === 'folder'))
      .map(doc => ({ id: doc.id, entityType: doc.kind as 'page' | 'daily' | 'folder', title: doc.title, icon: doc.icon, updatedAt: doc.updatedAt })),
    ...databases.filter(db => db.deletedAt === null)
      .map(db => ({ id: db.id, entityType: 'database' as const, title: db.title || '未命名数据库', icon: db.icon, updatedAt: db.updatedAt })),
    ...canvases.filter(board => board.deletedAt === null)
      .map(board => ({ id: board.id, entityType: 'canvas' as const, title: board.title || '未命名白板', icon: board.icon, updatedAt: board.updatedAt }))
  ].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6)

  return <UnifiedSearchModal open={modal === 'search'} vaultId={vaultId}
    onClose={closeModal} queryUnified={window.hjmnote.search.queryUnified}
    onFlush={async () => { await flush() }} tags={tags} folders={folders} recentItems={recentItems}
    onSelectHit={hit => {
      if (hit.entityType === 'database') openDatabase(hit.id)
      else if (hit.entityType === 'canvas') openCanvas(hit.id)
      else void open(hit.id, true, hit.matchedBlockId ?? undefined)
    }} />
}

function TagManager() {
  const modal = useWorkspace(state => state.modal)
  const vaultId = useWorkspace(state => state.status?.activeVault.id)
  const { setTagsState } = useWorkspace.getState()
  return <TagManagerModal open={modal === 'tagManager'} vaultId={vaultId}
    api={window.hjmnote.organization} onClose={closeModal} onTagsChange={setTagsState} />
}

function CloudAndAiSurfaces({ vaultId }: { vaultId: string }) {
  const syncState = useCloudAiStore(state => state.syncState)
  const aiEnabled = useCloudAiStore(state => state.aiSettings.enabled)
  const accountOpen = useCloudAiStore(state => state.accountOpen)
  const conflictsOpen = useCloudAiStore(state => state.conflictsOpen)
  const assistantOpen = useCloudAiStore(state => state.assistantOpen)
  const assistantTab = useCloudAiStore(state => state.assistantTab)
  const { setSyncState, closeAccount, closeConflicts, openConflicts, closeAssistant } = useCloudAiStore.getState()
  const docs = useWorkspace(state => state.docs)
  const activeId = useWorkspace(state => state.activeId)
  const activeDoc = docs.find(doc => doc.id === activeId && doc.deletedAt === null)
  const currentDocument = activeDoc && activeDoc.kind !== 'folder'
    ? { id: activeDoc.id, title: activeDoc.title } : null
  const folderDoc = activeDoc
    ? (activeDoc.kind === 'folder' ? activeDoc : docs.find(doc => doc.id === activeDoc.parentId && doc.kind === 'folder'))
    : undefined
  const currentFolder = folderDoc ? { id: folderDoc.id, title: folderDoc.title } : null

  async function appendMarkdown(docId: string, block: string, openAfter = false) {
    const { flush, acceptPage } = useWorkspace.getState()
    await flush()
    const doc = await window.hjmnote.documents.get(docId)
    if (!doc) throw new Error('文档不存在或已被删除')
    const base = richDocToMarkdown(doc.content, doc.plainText).trimEnd()
    const next = base ? `${base}\n\n${block}` : block
    const updated = await window.hjmnote.documents.update(docId, { plainText: next })
    acceptPage(updated, openAfter)
  }

  return <>
    {window.hjmnote?.sync && <>
      <SyncAccountModal open={accountOpen} api={window.hjmnote.sync} state={syncState}
        onClose={closeAccount} onStateChange={setSyncState} onOpenConflicts={openConflicts} />
      <ConflictResolverModal open={conflictsOpen} api={window.hjmnote.sync} state={syncState}
        onClose={closeConflicts} onStateChange={setSyncState} />
    </>}
    {aiEnabled && window.hjmnote?.ai && <VaultAssistantDrawer
      vaultId={vaultId} open={assistantOpen} initialTab={assistantTab}
      onOpenChange={open => { if (!open) closeAssistant() }}
      currentDocument={currentDocument} currentFolder={currentFolder}
      api={window.hjmnote.ai} onStreamEvent={window.hjmnote.window.onAiStreamEvent}
      onOpenCitation={(docId, blockId) => { void useWorkspace.getState().open(docId, false, blockId ?? undefined) }}
      onSaveAsDocument={async (title, markdown) => {
        const created = await window.hjmnote.documents.create({ title, plainText: markdown })
        useWorkspace.getState().acceptPage(created, true)
      }}
      onAppendToDaily={async markdown => {
        const daily = await window.hjmnote.workbench.openOrCreateDaily(localDateKey())
        await appendMarkdown(daily.id, markdown, true)
      }}
      onApplyTags={async (docId, additions) => {
        const { flush, acceptPage } = useWorkspace.getState()
        await flush()
        const doc = await window.hjmnote.documents.get(docId)
        if (!doc) throw new Error('文档不存在或已被删除')
        const merged = Array.from(new Set([...doc.tags.map(tag => tag.name), ...additions]))
        const updated = await window.hjmnote.documents.update(docId, { tagNames: merged })
        acceptPage(updated)
      }}
      onInsertLinks={async (docId, titles) => {
        const lines = titles.map(title => `- [[${title}]]`).join('\n')
        await appendMarkdown(docId, `## 相关笔记\n\n${lines}`)
      }}
      onAppendTasks={async (docId, tasks) => {
        const lines = tasks.map(task => `- [ ] ${task}`).join('\n')
        await appendMarkdown(docId, `## 行动项\n\n${lines}`)
      }}
    />}
  </>
}

function LibraryDialogs() {
  const modal = useWorkspace(state => state.modal)
  const vaultName = useWorkspace(state => state.status?.activeVault.name)
  const page = useWorkspace(state => {
    const id = state.target ?? state.activeId
    return id ? state.details[id] : undefined
  })
  const { flush, acceptPage, refreshLibrary } = useWorkspace.getState()
  return <>
    <ImportExportModal open={modal === 'import' || modal === 'document' || modal === 'backup'}
      initialTab={modal === 'backup' ? 'vault' : modal === 'document' ? 'document' : 'import'}
      currentDocument={page} vaultName={vaultName} flush={flush} onImported={() => refreshLibrary()}
      pickSavePath={window.hjmnote.portability.openSaveDialog} onClose={closeModal} />
    {page && <VersionHistoryModal open={modal === 'history' || modal === 'checkpoint'}
      startCreating={modal === 'checkpoint'} document={page} flush={flush}
      onRestored={acceptPage} onClose={closeModal} />}
  </>
}

function useWindowWidth() {
  const [width, setWidth] = useState(window.innerWidth)
  useEffect(() => {
    const update = () => setWidth(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return width
}

export function App() {
  const settings = useWorkspace(state => state.settings)
  const vaultId = useWorkspace(state => state.status?.activeVault.id)
  useCloudAiBridge(vaultId)
  const vaultName = useWorkspace(state => state.status?.activeVault.name)
  const isMac = useWorkspace(state => state.isMac)
  const error = useWorkspace(state => state.error)
  const focus = useWorkspace(state => state.focus)
  const modal = useWorkspace(state => state.modal)
  const { initialize, updateSettings, flush, navigateHistory } = useWorkspace.getState()
  const reduced = useReducedMotion()
  const showSidebar = settings.sidebarOpen && !focus
  const showInspector = settings.inspectorOpen && !focus
  const [resizing, setResizing] = useState<number | null>(null)
  const maxWidth = Math.min(400, useWindowWidth() - (showInspector ? 704 : 424))
  const clamp = (width: number) => Math.round(Math.max(212, Math.min(width, maxWidth)))
  const sidebarWidth = clamp(resizing ?? settings.sidebarWidth)
  const transition = reduced || resizing !== null ? { duration: 0 } : SPRING_PANEL
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = settings.theme
  }, [settings.theme])

  if (!vaultId) return <div className="drag flex h-full flex-col items-center justify-center gap-3">
    <strong className="brand">HJM·NOTE</strong>
    <p className="text-secondary">{error || '正在打开本地知识库…'}</p>
    {error && <button className="action" onClick={() => void initialize()}>重试</button>}
  </div>

  return <DesktopProvider key={vaultId} vaultName={vaultName} settings={settings} isMac={isMac}
    onUpdateSettings={updateSettings} settingsOpen={modal === 'preferences'} onSettingsClose={closeModal}
    onOpenImportExport={tab => useWorkspace.getState().showModal(tab)}
    beforeCapture={flush} onCaptured={onCaptured}>
    <div className="workspace" data-resizing={resizing !== null}>
      <motion.div className="side-frame" initial={false} animate={{ width: showSidebar ? sidebarWidth : 0 }}
        transition={transition} inert={!showSidebar} aria-hidden={!showSidebar}>
        <div style={{ width: sidebarWidth }} className="h-full">
          <LeftSidebar />
        </div>
        {showSidebar && <div role="separator" aria-orientation="vertical" aria-label="调整侧边栏宽度"
          aria-valuemin={212} aria-valuemax={maxWidth} aria-valuenow={sidebarWidth} tabIndex={0}
          className="resize-handle no-drag"
          onDoubleClick={() => updateSettings({ sidebarWidth: 256 })}
          onKeyDown={event => {
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              updateSettings({ sidebarWidth: clamp(sidebarWidth + (event.key === 'ArrowLeft' ? -8 : 8)) })
            }
          }}
          onPointerDown={event => {
            event.currentTarget.setPointerCapture(event.pointerId)
            setResizing(sidebarWidth)
          }}
          onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) setResizing(clamp(event.clientX))
          }}
          onPointerUp={event => {
            event.currentTarget.releasePointerCapture(event.pointerId)
            if (resizing !== null) updateSettings({ sidebarWidth })
            setResizing(null)
          }}
          onPointerCancel={() => setResizing(null)} />}
      </motion.div>
      <SplitWorkbench renderTabContent={renderTabContent} renderEmptyPane={() => <EmptyStage />}
        trafficLightClearance={isMac && !showSidebar} onNewTab={newTab} onNavigateHistory={navigateHistory}
        leading={!showSidebar && <SidebarToggle />} trailing={!showInspector && <Titlebar showInspector={false} />} />
      <motion.div className="inspector-frame" initial={false} animate={{ width: showInspector ? 280 : 0 }}
        transition={transition} inert={!showInspector} aria-hidden={!showInspector}>
        <div className="inspector-chrome drag">{showInspector && <Titlebar showInspector />}</div>
        <RightInspector />
      </motion.div>
      <Templates />
      <LibraryDialogs />
      <UnifiedSearch />
      <TagManager />
      <CloudAndAiSurfaces vaultId={vaultId} />
      {modal === 'vault' && <VaultSwitcherModal />}
      {(modal === 'palette' || modal === 'switcher' || modal === 'boards' || modal === 'all' ||
        modal === 'favorites' || modal === 'tag') && <CommandPalette key={modal} mode={modal} />}
      {error && modal !== 'vault' && <div className="error-toast" role="alert">
        <AlertCircle size={16} />{error}
        <IconButton label="关闭提示" onClick={() => useWorkspace.setState({ error: null })}><X size={15} /></IconButton>
      </div>}
    </div>
  </DesktopProvider>
}
