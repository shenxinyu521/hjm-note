import { Command } from 'cmdk'
import {
  ArrowLeft, ArrowRight, PanelsTopLeft, Table2, Check, CheckSquare, Copy, Focus, Folder, ChevronsLeftRight, Command as CommandIcon, FilePlus2, Files, FolderOpen,
  Hash, Image, ImageOff, ListTree, Maximize, Moon, PanelLeft, PanelRight, PenLine, Plus, Save, Search, Star,
  StretchHorizontal, Tags, Trash2, Type, X, type LucideIcon
} from 'lucide-react'
import { commands } from '../../shared/commands'
import type { MenuCommand } from '../../shared/ipc'
import { treeTitle } from '../features/workbench/treeModel'
import { localDateKey } from '../../shared/text'
import { fontFamilies, themes } from '../../shared/types'
import { usePage, useWorkspace, type PaletteMode } from '../stores/workspaceStore'
import { agentWorkbenchRef, notificationBellRef, useCloudAiStore } from '../stores/cloudAiStore'
import { AgentWorkbenchCommands } from '../features/ai/agent'
import { InlineAiCommands } from '../features/ai/inline'
import { CommunityCommands } from '../features/community'
import { SyncCommands } from '../features/sync'
import { editorCommands, runEditorCommand } from '../features/editor'
import { KnowledgeCommands } from '../features/knowledge'
import { DesktopCommands, useDesktop } from '../features/desktop'
import { PortabilityCommands } from '../features/portability'
import { WorkbenchCommands } from '../features/workbench'
import { isTreePage } from '../stores/workspaceLayout'
import { fontLabels, inspectorPanels, Kbd, PageIcon, themeInfo } from './common'
import { EscapeKey, ModalFrame, ModalKeys } from './Modal'

const titles: Record<PaletteMode, string> = {
  palette: '命令面板', switcher: '快速切换', all: '全部文档', favorites: '收藏夹',
  tag: '标签', boards: '打开白板'
}

const actionGroups: Array<{ label: string; requiresPage?: boolean; entries: [MenuCommand, LucideIcon, string][] }> = [
  { label: '常用操作', entries: [
    ['new', FilePlus2, 'new document page'], ['child', Plus, 'new child'], ['search', Search, 'search'],
    ['tasks', CheckSquare, 'tasks today 今日 待办'], ['switcher', ChevronsLeftRight, 'open switcher'], ['newDatabase', Table2, 'new database'],
    ['newCanvas', PanelsTopLeft, 'new canvas whiteboard']
  ] },
  { label: '工作区', entries: [
    ['navigateBack', ArrowLeft, 'back history 后退'], ['navigateForward', ArrowRight, 'forward history 前进'],
    ['manageTags', Tags, 'tags color merge 管理标签'],
    ['sidebar', PanelLeft, 'sidebar'], ['inspector', PanelRight, 'inspector'], ['focus', Maximize, 'focus'],
    ['vault', FolderOpen, 'vault'], ['theme', Moon, 'theme'],
    ['previousTab', ChevronsLeftRight, 'previous tab'], ['nextTab', ChevronsLeftRight, 'next tab'],
    ['closeTab', X, 'close tab']
  ] },
  { label: '当前文档', requiresPage: true, entries: [
    ['find', Search, 'find search'], ['typewriter', Focus, 'typewriter spotlight'],
    ['copyMarkdown', Copy, 'copy markdown 复制'], ['duplicateDoc', Copy, 'duplicate clone 副本'],
    ['edit', PenLine, 'edit preview'], ['favorite', Star, 'favorite'], ['save', Save, 'save']
  ] }
]

function Actions() {
  const { openSettings } = useDesktop()
  const { run, showModal, settings, updateSettings, trash, patch, tags, docs, selectDate, move,
    editor, databaseCommands, canvasCommands, taskCommands, createDoc } = useWorkspace()
  const syncState = useCloudAiStore(state => state.syncState)
  const aiEnabled = useCloudAiStore(state => state.aiSettings.enabled)
  const { setSyncState, openAccount, openConflicts, openAssistant, openFeedback } = useCloudAiStore.getState()
  const page = usePage()
  const article = page && page.kind !== 'folder' ? page : undefined
  const close = () => showModal(null)
  return <>
    {actionGroups.map(group => <Command.Group heading={group.label} key={group.label}>
      {group.entries.map(([id, Icon, english]) => {
        if ((!page && group.requiresPage) || ((id === 'child' || id === 'duplicateDoc') && (!page || !isTreePage(page)))) return null
        if (['edit', 'find', 'typewriter', 'copyMarkdown'].includes(id) && !article) return null
        const label = commands[id][0]
        return <Command.Item key={id} value={label} keywords={english.split(' ')} onSelect={() => run(id)}>
          <Icon size={16} /><span className="grow">{label}</span><Kbd id={id} />
        </Command.Item>
      })}
    </Command.Group>)}
    {!!taskCommands.length && <Command.Group heading="今日与待办">
      {taskCommands.map(item => <Command.Item key={item.id} value={item.label}
        onSelect={() => { close(); requestAnimationFrame(item.run) }}>
        <CheckSquare size={16} />{item.label}
      </Command.Item>)}
    </Command.Group>}
    <Command.Group heading="白板">
      <Command.Item value="打开白板…" keywords={['canvas', 'whiteboard']} onSelect={() => showModal('boards')}>
        <PanelsTopLeft size={16} />打开白板…
      </Command.Item>
      {!editor && canvasCommands.map(item => <Command.Item key={item.id} value={'白板 ' + item.label}
        keywords={['canvas', item.shortcut ?? '']} onSelect={() => { close(); requestAnimationFrame(item.run) }}>
        <PanelsTopLeft size={16} /><span className="grow">{item.label}</span>
        {item.shortcut && <kbd>{item.shortcut}</kbd>}
      </Command.Item>)}
    </Command.Group>
    <PortabilityCommands onDismiss={close}
      onTransfer={tab => showModal(tab === 'vault' ? 'backup' : tab, page?.id)}
      onHistory={article ? creating => showModal(creating ? 'checkpoint' : 'history', article.id) : undefined} />
    <DesktopCommands onDismiss={close} editor={editor} onCreateNote={title => createDoc({ title })}
      onOpenDaily={() => selectDate(localDateKey())} onError={error => useWorkspace.setState({ error })} />
    {window.hjmnote?.sync && <SyncCommands api={window.hjmnote.sync} state={syncState}
      onStateChange={setSyncState} onOpenAccount={openAccount} onOpenConflicts={openConflicts}
      onDismiss={close} onError={error => useWorkspace.setState({ error: error instanceof Error ? error.message : '同步失败' })} />}
    <CommunityCommands
      signedIn={Boolean(syncState.user)}
      onDismiss={close}
      onOpenFeedback={tab => openFeedback({ tab })}
      bellRef={notificationBellRef}
      onOpenUpdates={() => openSettings('updates')}
    />
    {aiEnabled && <AgentWorkbenchCommands onOpen={openAssistant} onDismiss={close}
      workbenchRef={agentWorkbenchRef} onOpenSettings={() => openSettings('ai')} />}
    {aiEnabled && editor?.isEditable && <Command.Group heading="写作 AI">
      <InlineAiCommands editor={editor} enabled={aiEnabled} onDismiss={close} />
    </Command.Group>}
    {!editor && !!databaseCommands.length && <Command.Group heading="当前数据库">
      {databaseCommands.map(item => <Command.Item key={item.id} value={item.label} onSelect={() => {
        close()
        requestAnimationFrame(item.run)
      }}><Table2 size={16} />{item.label}</Command.Item>)}
    </Command.Group>}
    <WorkbenchCommands onDismiss={close} documents={docs.filter(isTreePage)} onSelectDate={selectDate}
      onCreateFolder={parentId => void createDoc({ kind: 'folder', parentId })}
      onMove={input => { void move(input).catch(error => useWorkspace.setState({ error: String(error) })) }}
      onTemplates={() => run('templates')} onSaveAsTemplate={() => run('saveTemplate')}
      onTrash={() => run('trashView')} onFavorites={() => showModal('favorites')} />
    <KnowledgeCommands editor={editor} onClose={close} onOpenGlobalGraph={() => run('graph')}
      onOpenBacklinks={page ? () => {
        useWorkspace.setState({ panel: 'links', focus: false })
        if (!settings.inspectorOpen) updateSettings({ inspectorOpen: true })
      } : undefined} />
    {editor?.isEditable && <Command.Group heading="编辑内容块">
      {editorCommands.filter(([key]) => key !== 'typewriter' && key !== 'find').map(([key, label, Icon, aliases, hint]) => <Command.Item key={key}
        value={'内容块 ' + label} keywords={aliases.split(' ')} onSelect={() => {
          close()
          if (!editor.isDestroyed) runEditorCommand(editor, key, undefined, () =>
            editor.view.dom.closest('.hjm-editor')?.querySelector<HTMLInputElement>('input[type=file]')?.click())
        }}><Icon size={16} /><span className="grow">{label}</span><kbd>{hint}</kbd></Command.Item>)}
    </Command.Group>}
    <Command.Group heading="外观">
      {themes.map(theme => {
        const { Icon, label } = themeInfo[theme]
        return <Command.Item key={theme} value={'切换主题 ' + label} keywords={theme.split('-')}
          onSelect={() => { updateSettings({ theme }); showModal(null) }}>
          <Icon size={16} /><span className="grow">切换主题 · {label}</span>
          {settings.theme === theme && <Check size={16} />}
        </Command.Item>
      })}
      {article && fontFamilies.map(font => <Command.Item key={font} value={'页面字体 ' + fontLabels[font]}
        keywords={['font', font]} onSelect={() => {
          patch(article.id, { fontFamily: font }, true)
          showModal(null)
        }}>
        <Type size={16} /><span className="grow">页面字体 · {fontLabels[font]}</span>
        {(article.fontFamily ?? settings.fontFamily) === font && <Check size={16} />}
      </Command.Item>)}
      {article && <Command.Item keywords={['width']} onSelect={() => {
        patch(article.id, { fullWidth: !(article.fullWidth ?? settings.fullWidth) }, true)
        showModal(null)
      }}>
        <StretchHorizontal size={16} /><span className="grow">切换全宽显示</span>
        {(article.fullWidth ?? settings.fullWidth) && <Check size={16} />}
      </Command.Item>}
      {article && <Command.Item value="封面工作室" keywords={['cover', 'studio', '上传封面']}
        onSelect={() => showModal('cover', article.id)}>
        <Image size={16} />封面工作室…
      </Command.Item>}
      {article && <Command.Item keywords={['cover']} onSelect={() => {
        patch(article.id, { cover: article.cover ? null : 'mountains' }, true)
        showModal(null)
      }}>
        {article.cover ? <ImageOff size={16} /> : <Image size={16} />}{article.cover ? '移除封面' : '添加封面'}
      </Command.Item>}
    </Command.Group>
    {page && <Command.Group heading="检查器">
      {inspectorPanels.map(({ id, name, Icon }) => <Command.Item key={id} keywords={[id]} onSelect={() => {
        useWorkspace.setState({ panel: id, focus: false })
        if (!settings.inspectorOpen) updateSettings({ inspectorOpen: true })
        showModal(null)
      }}>
        <Icon size={16} />查看页面{name}
      </Command.Item>)}
    </Command.Group>}
    <Command.Group heading="浏览">
      <Command.Item onSelect={() => showModal('all')}><Files size={16} />全部文档</Command.Item>
      {page && <Command.Item onSelect={() => void trash(page.id)}>
        <Trash2 size={16} />移入回收站
      </Command.Item>}
    </Command.Group>
    {!!tags.length && <Command.Group heading="按标签浏览">
      {tags.map(tag => <Command.Item key={tag.id} value={'标签 ' + tag.name}
        keywords={['tag']} onSelect={() => showModal('tag', tag.id)}>
        <Hash size={16} /><span className="grow truncate">{tag.name}</span><span className="count">{tag.count}</span>
      </Command.Item>)}
    </Command.Group>}
  </>
}

export function CommandPalette({ mode }: { mode: PaletteMode }) {
  const { docs, tags, target, activeId, open, databases, openDatabase, canvases, openCanvas } = useWorkspace()
  const title = mode === 'tag' ? '# ' + (tags.find(tag => tag.id === target)?.name ?? '标签') : titles[mode]
  const palette = mode === 'palette'
  const boards = mode === 'boards'
  const byId = new Map(docs.map(doc => [doc.id, doc]))
  const pages = docs.filter(doc => {
    if (doc.kind === 'template') return false
    if (doc.deletedAt !== null) return false
    if (mode === 'favorites') return doc.isFavorite
    if (mode === 'tag') return doc.tags.some(tag => tag.id === target)
    return true
  })
  if (mode === 'switcher') {
    pages.sort((a, b) => b.updatedAt - a.updatedAt)
  }
  return <ModalFrame title={title}>
    <Command label={title} loop>
      <div className="command-input">
        {palette ? <CommandIcon size={19} /> : <ListTree size={19} />}
        <Command.Input autoFocus placeholder={palette ? '输入命令或搜索文档…' : boards ? '输入白板标题…' : mode === 'switcher' ? '搜索文档、数据库或白板…' : '输入文档标题…'} />
        <EscapeKey />
      </div>
      <Command.List>
        <Command.Empty>{boards && !canvases.length ? '还没有白板，按下新建白板快捷键开始' :
          !boards && !pages.length && !palette ? '这里还没有文档' : '没有匹配的结果'}</Command.Empty>
        {palette && <Actions />}
        {!boards && <Command.Group heading={palette ? '跳转到文档' : title}>
          {pages.map(page => {
            const name = treeTitle(page)
            const parent = page.parentId ? byId.get(page.parentId) : undefined
            return <Command.Item key={page.id} value={page.id} keywords={[name]} onSelect={() => void open(page.id)}>
              {page.kind === 'folder' ? <Folder size={16} /> : <PageIcon icon={page.icon} />}
              <span className="min-w-0 grow truncate">{name}</span>
              {parent && <span className="caption max-w-40 truncate text-secondary">{treeTitle(parent)}</span>}
              {page.id === activeId && <Check size={15} />}
            </Command.Item>
          })}
        </Command.Group>}
        {(boards || palette || mode === 'switcher') && !!canvases.length && <Command.Group heading="跳转到白板">
          {canvases.map(board => <Command.Item key={board.id} value={board.id}
            keywords={[board.title || '未命名白板', '白板', 'canvas']} onSelect={() => openCanvas(board.id)}>
            <PanelsTopLeft size={16} /><span className="grow truncate">{board.title || '未命名白板'}</span>
            <span className="caption text-secondary">{board.nodeCount} 个元素</span>
          </Command.Item>)}
        </Command.Group>}
        {(palette || mode === 'switcher') && databases.length > 0 && <Command.Group heading="跳转到数据库">
          {databases.map(db => <Command.Item key={db.id} value={db.id}
            keywords={[db.title || '未命名数据库', 'database']} onSelect={() => openDatabase(db.id)}>
            <Table2 size={16} /><span className="truncate">{db.title || '未命名数据库'}</span>
          </Command.Item>)}
        </Command.Group>}
      </Command.List>
      <ModalKeys action={palette ? '执行' : '打开'}>{title}</ModalKeys>
    </Command>
  </ModalFrame>
}
