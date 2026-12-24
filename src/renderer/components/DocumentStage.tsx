import { useLayoutEffect, useRef, useState, type UIEvent } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { BookOpen, Check, ChevronRight, Clock3, Ellipsis, FilePlus2, FolderOpen, Hash, Image, ImageOff,
  NotebookPen, PencilLine, Plus, Star, StretchHorizontal, Tags, Trash2 } from 'lucide-react'
import { displayTitle } from '../../shared/text'
import { fontFamilies, type DocumentDetail } from '../../shared/types'
import { usePage, useWorkspace } from '../stores/workspaceStore'
import { fontLabels, formatDate, IconButton, Kbd, MenuAction, MenuSeparator, pageIcons, PageIcon, Popup } from './common'
import { EditorSurface } from './EditorSurface'
import { MountainCover } from './MountainCover'

function PageToolbar({ page }: { page: DocumentDetail }) {
  const { status, docs, open, editing, run, settings, patch, trash } = useWorkspace()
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
      <button onClick={() => run('vault')}><FolderOpen size={14} /><span>{status?.activeVault.name}</span></button>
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
        <MenuAction label="新建子页面" hotkey="child" icon={FilePlus2} onSelect={() => run('child')} />
        <MenuAction label={page.cover ? '移除封面' : '添加封面'} icon={page.cover ? ImageOff : Image}
          onSelect={() => patch(page.id, { cover: page.cover ? null : 'mountains' }, true)} />
        <MenuAction label={page.isFavorite ? '取消收藏' : '加入收藏'} icon={Star} hotkey="favorite"
          onSelect={() => run('favorite')} />
        <MenuSeparator />
        <MenuAction label="移入回收站" icon={Trash2} danger onSelect={() => void trash(page.id, 'softDelete')} />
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
  const { tags, patch, showModal } = useWorkspace()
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

function PageCanvas({ page }: { page: DocumentDetail }) {
  const { settings, editing, flush, saves, patch } = useWorkspace()
  const title = useRef<HTMLInputElement>(null)
  const save = saves[page.id] ?? 'saved'

  useLayoutEffect(() => {
    if (editing && !page.title) title.current?.focus()
  }, [page.id])

  function updateOutline(event: UIEvent<HTMLElement>) {
    if (editing) return
    const scroller = event.currentTarget
    const edge = scroller.getBoundingClientRect().top + 60
    const headers = [...scroller.querySelectorAll<HTMLElement>('[data-heading]')]
    if (!headers.length) return
    const atBottom = scroller.scrollTop > 0 && scroller.clientHeight + scroller.scrollTop >= scroller.scrollHeight - 1
    const current = atBottom ? headers.at(-1) : headers.findLast(item => item.getBoundingClientRect().top < edge)
    const index = Number((current ?? headers[0])!.dataset.heading)
    if (index !== useWorkspace.getState().activeHeading) useWorkspace.setState({ activeHeading: index })
  }

  return <>
    <PageToolbar page={page} />
    <div className="stage-scroll" onScroll={updateOutline}>
      <div className="page-canvas" data-font={page.fontFamily ?? settings.fontFamily}
        data-full={page.fullWidth ?? settings.fullWidth} data-cover={!!page.cover}>
        {page.cover && <MountainCover />}
        <IconPicker page={page} />
        <input ref={title} className="page-title" aria-label="文档标题" autoComplete="off" spellCheck={false}
          placeholder="未命名文档" maxLength={1024} value={page.title}
          onChange={event => patch(page.id, { title: event.target.value })} onBlur={() => void flush()}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            event.preventDefault()
            useWorkspace.setState({ editing: true })
            requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.body-input')?.focus())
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
        <EditorSurface page={page} />
        <div className="page-save caption">
          {save === 'failed' ? <button className="text-danger" onClick={() => void flush()}>保存失败，点按重试</button>
            : save === 'saved' ? <><Check size={13} />已保存至本地</> : '正在保存…'}
        </div>
      </div>
    </div>
  </>
}

export function DocumentStage() {
  const page = usePage()
  const activeId = useWorkspace(state => state.activeId)
  const { run } = useWorkspace.getState()
  return <main className="document-stage">
    {page ? <PageCanvas key={page.id} page={page} /> : <div className="empty-stage">
      {activeId ? <p className="text-muted">正在打开文档…</p> : <>
        <NotebookPen size={36} className="text-accent" />
        <h1>从一篇笔记开始</h1>
        <button onClick={() => run('new')}>新建文档<Kbd id="new" /></button>
        <button onClick={() => run('switcher')}>打开文档<Kbd id="switcher" /></button>
        <button onClick={() => run('palette')}>命令面板<Kbd id="palette" /></button>
      </>}
    </div>}
  </main>
}
