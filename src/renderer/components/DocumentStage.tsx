import { useLayoutEffect, useRef, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { BookOpen, Check, ChevronRight, Clock3, Ellipsis, FileOutput, FilePlus2, FolderOpen, Hash, History, Image, ImageOff,
  LayoutTemplate, NotebookPen, PencilLine, Plus, Star, StretchHorizontal, Tags, Trash2 } from 'lucide-react'
import { displayTitle } from '../../shared/text'
import { fontFamilies, type DocumentDetail } from '../../shared/types'
import { DailyNavigationBar } from '../features/workbench'
import { isTreePage } from '../stores/workspaceLayout'
import { useWorkspace } from '../stores/workspaceStore'
import { fontLabels, formatDate, IconButton, Kbd, MenuAction, MenuSeparator, pageIcons, PageIcon, Popup } from './common'
import { StudioEditor, useDocumentDetail } from './EditorSurface'
import { MountainCover } from './MountainCover'

function PageToolbar({ page, active }: { page: DocumentDetail; active: boolean }) {
  const { open, run, patch, trash, showModal } = useWorkspace.getState()
  const vaultName = useWorkspace(state => state.status?.activeVault.name)
  const docs = useWorkspace(state => state.docs)
  const settings = useWorkspace(state => state.settings)
  const editing = useWorkspace(state => active && state.editing)
  const fontFamily = page.fontFamily ?? settings.fontFamily
  const fullWidth = page.fullWidth ?? settings.fullWidth
  const parents = []
  let parent = docs.find(item => item.id === page.parentId)
  while (parent) {
    parents.unshift(parent)
    const next = parent.parentId
    parent = docs.find(item => item.id === next)
  }
  return <div className="page-toolbar">
    <nav aria-label="面包屑" className="breadcrumbs">
      <button onClick={() => run('vault')}><FolderOpen size={14} /><span>{vaultName}</span></button>
      {parents.map(item => <span key={item.id} className="parent-crumb"><ChevronRight size={12} />
        <button className="truncate" onClick={() => void open(item.id)}>{displayTitle(item.title)}</button>
      </span>)}
      <ChevronRight size={12} /><span className="truncate">{displayTitle(page.title)}</span>
    </nav>
    <div className="flex shrink-0 items-center gap-1">
      <IconButton label={editing ? '阅读模式' : '编辑正文'} hotkey="edit" active={editing} onClick={() => run('edit')}>
        {editing ? <BookOpen size={16} /> : <PencilLine size={16} />}
      </IconButton>
      <Popup label="页面样式" trigger={<IconButton label="页面样式"><span className="type-icon">Aa</span></IconButton>}>
        {fontFamilies.map(font => <MenuAction key={font} checked={fontFamily === font}
          label={fontLabels[font]} onSelect={() => patch(page.id, { fontFamily: font }, true)} />)}
        <MenuSeparator />
        <MenuAction icon={StretchHorizontal} label="全宽显示" checked={fullWidth}
          onSelect={() => patch(page.id, { fullWidth: !fullWidth }, true)} />
      </Popup>
      <IconButton label={page.isFavorite ? '取消收藏' : '加入收藏'} hotkey="favorite" active={page.isFavorite}
        aria-pressed={page.isFavorite} onClick={() => run('favorite')}>
        <Star size={16} fill={page.isFavorite ? 'currentColor' : 'none'} />
      </IconButton>
      <Popup label="页面操作" trigger={<IconButton label="更多页面操作"><Ellipsis size={18} /></IconButton>}>
        {isTreePage(page) && <MenuAction label="新建子页面" hotkey="child" icon={FilePlus2} onSelect={() => run('child')} />}
        <MenuAction label="存为模板" hotkey="saveTemplate" icon={LayoutTemplate} onSelect={() => run('saveTemplate')} />
        <MenuAction label={page.cover ? '移除封面' : '添加封面'} icon={page.cover ? ImageOff : Image}
          onSelect={() => patch(page.id, { cover: page.cover ? null : 'mountains' }, true)} />
        <MenuAction label={page.isFavorite ? '取消收藏' : '加入收藏'} icon={Star} hotkey="favorite"
          onSelect={() => run('favorite')} />
        <MenuSeparator />
        <MenuAction label="查看版本历史" icon={History} hotkey="history"
          onSelect={() => showModal('history', page.id)} />
        <MenuAction label="导出文档 (Markdown / HTML / PDF)…" icon={FileOutput}
          onSelect={() => showModal('document', page.id)} />
        <MenuSeparator />
        <MenuAction label="移入回收站" icon={Trash2} danger onSelect={() => void trash(page.id)} />
      </Popup>
    </div>
  </div>
}

function IconPicker({ page }: { page: DocumentDetail }) {
  const patch = useWorkspace(state => state.patch)
  const choices = [...Object.keys(pageIcons), '🌿', '🌙', '✨', '🌱', '✏️', '📚', '💡', '☕️', '📌', '🪴', '🧭']
  return <Popup label="选择页面图标" align="start"
    trigger={<IconButton label="更换页面图标" className="page-icon"><PageIcon icon={page.icon} size={30} /></IconButton>}>
    <div className="icon-grid">
      {choices.map(icon => <Menu.Item key={icon} className="icon-choice" aria-label={'图标 ' + icon}
        onSelect={() => patch(page.id, { icon }, true)}>
        <PageIcon icon={icon} size={19} />
      </Menu.Item>)}
    </div>
    <MenuSeparator />
    <MenuAction label="恢复默认图标" onSelect={() => patch(page.id, { icon: null }, true)} />
  </Popup>
}

function PageTags({ page }: { page: DocumentDetail }) {
  const { patch, showModal } = useWorkspace.getState()
  const tags = useWorkspace(state => state.tags)
  const [name, setName] = useState('')
  const names = page.tags.map(tag => tag.name)

  function toggle(value: string) {
    const trimmed = value.trim()
    if (!trimmed) return
    const tagNames = names.includes(trimmed) ? names.filter(item => item !== trimmed) : [...names, trimmed]
    patch(page.id, { tagNames }, true)
    setName('')
  }

  return <>
    {page.tags.map(tag => <button key={tag.id} className="page-tag" onClick={() => showModal('tag', tag.id)}>
      <Hash size={12} /><span className="truncate">{tag.name}</span>
    </button>)}
    <Popup label="管理标签" align="start" trigger={<IconButton label="管理标签" className="tag-add">
      {page.tags.length ? <Plus size={14} /> : <Tags size={15} />}
    </IconButton>}>
      <form className="tag-form" onSubmit={event => { event.preventDefault(); toggle(name) }}>
        <input aria-label="新标签" autoFocus value={name} maxLength={100} placeholder="输入标签名称"
          onKeyDown={event => { if (event.key !== 'Escape') event.stopPropagation() }}
          onChange={event => setName(event.target.value)} />
        <IconButton label="确认标签" type="submit" disabled={!name.trim()}><Check size={14} /></IconButton>
      </form>
      {tags.length > 0 && <MenuSeparator />}
      {tags.map(tag => <MenuAction key={tag.id} icon={Hash} label={tag.name}
        checked={names.includes(tag.name)} onSelect={() => toggle(tag.name)} />)}
    </Popup>
  </>
}

function PageCanvas({ page, active, tabId }: { page: DocumentDetail; active: boolean; tabId: string }) {
  const { savePage, patch, selectDate, run, scrollPosition, rememberScroll } = useWorkspace.getState()
  const scroller = useRef<HTMLDivElement>(null)
  const settings = useWorkspace(state => state.settings)
  const editing = useWorkspace(state => active && state.editing)
  const title = useRef<HTMLInputElement>(null)
  const save = useWorkspace(state => state.saves[page.id] ?? 'saved')

  useLayoutEffect(() => {
    const top = scrollPosition(tabId)
    if (top) scroller.current?.scrollTo({ top, behavior: 'instant' })
    if (active && editing && !page.title) title.current?.focus()
  }, [tabId, page.id])

  const empty = !page.plainText && page.content.content.every(node => node.type === 'paragraph' && !node.content?.length)

  return <>
    <PageToolbar page={page} active={active} />
    <div ref={scroller} className="stage-scroll" onScroll={event => rememberScroll(tabId, event.currentTarget.scrollTop)}>
      <div className="page-canvas" data-font={page.fontFamily ?? settings.fontFamily}
        data-full={page.fullWidth ?? settings.fullWidth} data-cover={!!page.cover}>
        {page.cover && <MountainCover />}
        {page.kind === 'daily' && page.dailyKey && <DailyNavigationBar dailyKey={page.dailyKey} onSelectDate={selectDate} />}
        <IconPicker page={page} />
        <input ref={title} className="page-title" aria-label="文档标题" autoComplete="off" spellCheck={false}
          placeholder="未命名文档" maxLength={1024} value={page.title}
          onChange={event => patch(page.id, { title: event.target.value })} onBlur={() => savePage(page.id)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            useWorkspace.setState({ editing: true })
            queueMicrotask(() => {
              const { editor, activeId } = useWorkspace.getState()
              if (activeId === page.id && editor && !editor.isDestroyed) editor.commands.focus('start')
            })
          }} />
        <div className="page-metadata">
          <PageTags page={page} />
          <span className="meta-divider" />
          <span className="page-stats">
            <time dateTime={new Date(page.updatedAt).toISOString()} title={formatDate(page.updatedAt)}>
              <Clock3 size={13} /><span className="updated-prefix">更新于</span>{formatDate(page.updatedAt, false)}
            </time>
            <span className="meta-dot" /><span className="word-count">{page.wordCount.toLocaleString()} 字</span>
          </span>
        </div>
        <StudioEditor page={page} active={active} />
        {empty && <button className="use-template" onClick={() => run('templates')}>
          <LayoutTemplate size={14} />使用模板
        </button>}
        <div className="page-save caption">
          {save === 'failed' ? <button className="text-danger" onClick={() => savePage(page.id)}>保存失败，点按重试</button>
            : save === 'saved' ? <><Check size={13} />已保存至本地</> : '正在保存…'}
        </div>
      </div>
    </div>
  </>
}

export function DocumentStage({ docId, active, tabId }: { docId: string; active: boolean; tabId: string }) {
  const page = useDocumentDetail(docId)
  return <main className="document-stage" data-doc={docId}>
    {page ? <PageCanvas key={page.id} tabId={tabId} page={page} active={active} /> :
      <p className="empty-stage text-muted">正在打开文档…</p>}
  </main>
}

export function EmptyStage() {
  const { run } = useWorkspace.getState()
  return <div className="document-stage">
    <div className="empty-stage">
      <NotebookPen size={36} className="text-accent" />
      <h1>从一篇笔记开始</h1>
      <button onClick={() => run('new')}>新建文档<Kbd id="new" /></button>
      <button onClick={() => run('switcher')}>打开文档<Kbd id="switcher" /></button>
      <button onClick={() => run('palette')}>命令面板<Kbd id="palette" /></button>
    </div>
  </div>
}
