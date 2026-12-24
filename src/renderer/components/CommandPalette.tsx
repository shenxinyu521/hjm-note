import { Command } from 'cmdk'
import {
  CalendarDays, Check, ChevronsLeftRight, Command as CommandIcon, FilePlus2, Files, FolderOpen,
  Hash, Image, ImageOff, ListTree, Maximize, Moon, PanelLeft, PanelRight, PenLine, Plus, Save, Search, Star,
  StretchHorizontal, Trash2, Type, Undo2, X, type LucideIcon
} from 'lucide-react'
import { commands } from '../../shared/commands'
import type { MenuCommand } from '../../shared/ipc'
import { displayTitle } from '../../shared/text'
import { fontFamilies, themes } from '../../shared/types'
import { usePage, useWorkspace, type Modal } from '../stores/workspaceStore'
import { fontLabels, IconButton, inspectorPanels, Kbd, PageIcon, themeInfo } from './common'
import { EscapeKey, ModalFrame, ModalKeys } from './Modal'

type Mode = Exclude<Modal, 'search' | 'vault'>
const titles: Record<Mode, string> = {
  palette: '命令面板', switcher: '快速切换', all: '全部文档', favorites: '收藏夹',
  trash: '回收站', tag: '标签', purge: '永久删除文档'
}

const actionGroups: Array<{ label: string; requiresPage?: boolean; entries: [MenuCommand, LucideIcon, string][] }> = [
  { label: '常用操作', entries: [
    ['new', FilePlus2, 'new document page'], ['child', Plus, 'new child'], ['search', Search, 'search'],
    ['switcher', ChevronsLeftRight, 'open switcher'], ['daily', CalendarDays, 'daily']
  ] },
  { label: '工作区', entries: [
    ['sidebar', PanelLeft, 'sidebar'], ['inspector', PanelRight, 'inspector'], ['focus', Maximize, 'focus'],
    ['vault', FolderOpen, 'vault'], ['theme', Moon, 'theme']
  ] },
  { label: '当前文档', requiresPage: true, entries: [
    ['edit', PenLine, 'edit preview'], ['favorite', Star, 'favorite'], ['save', Save, 'save'],
    ['previousTab', ChevronsLeftRight, 'previous tab'], ['nextTab', ChevronsLeftRight, 'next tab'],
    ['closeTab', X, 'close tab']
  ] }
]

function Actions() {
  const { run, showModal, settings, updateSettings, trash, patch, tags } = useWorkspace()
  const page = usePage()
  return <>
    {actionGroups.map(group => <Command.Group heading={group.label} key={group.label}>
      {group.entries.map(([id, Icon, english]) => {
        if (!page && (id === 'child' || group.requiresPage)) return null
        const label = commands[id][0]
        return <Command.Item key={id} value={label} keywords={english.split(' ')} onSelect={() => run(id)}>
          <Icon size={16} /><span className="grow">{label}</span><Kbd id={id} />
        </Command.Item>
      })}
    </Command.Group>)}
    <Command.Group heading="外观">
      {themes.map(theme => {
        const { Icon, label } = themeInfo[theme]
        return <Command.Item key={theme} value={'切换主题 ' + label} keywords={theme.split('-')}
          onSelect={() => { updateSettings({ theme }); showModal(null) }}>
          <Icon size={16} /><span className="grow">切换主题 · {label}</span>
          {settings.theme === theme && <Check size={16} />}
        </Command.Item>
      })}
      {page && fontFamilies.map(font => <Command.Item key={font} value={'页面字体 ' + fontLabels[font]}
        keywords={['font', font]} onSelect={() => {
          patch(page.id, { fontFamily: font }, true)
          showModal(null)
        }}>
        <Type size={16} /><span className="grow">页面字体 · {fontLabels[font]}</span>
        {(page.fontFamily ?? settings.fontFamily) === font && <Check size={16} />}
      </Command.Item>)}
      {page && <Command.Item keywords={['width']} onSelect={() => {
        patch(page.id, { fullWidth: !(page.fullWidth ?? settings.fullWidth) }, true)
        showModal(null)
      }}>
        <StretchHorizontal size={16} /><span className="grow">切换全宽显示</span>
        {(page.fullWidth ?? settings.fullWidth) && <Check size={16} />}
      </Command.Item>}
      {page && <Command.Item keywords={['cover']} onSelect={() => {
        patch(page.id, { cover: page.cover ? null : 'mountains' }, true)
        showModal(null)
      }}>
        {page.cover ? <ImageOff size={16} /> : <Image size={16} />}{page.cover ? '移除封面' : '添加封面'}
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
      <Command.Item onSelect={() => showModal('favorites')}><Star size={16} />收藏夹</Command.Item>
      <Command.Item onSelect={() => showModal('trash')}><Trash2 size={16} />打开回收站</Command.Item>
      {page && <Command.Item onSelect={() => void trash(page.id, 'softDelete')}>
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

export function CommandPalette({ mode }: { mode: Mode }) {
  const { docs, tags, target, activeId, open, trash, showModal } = useWorkspace()
  const title = mode === 'tag' ? '# ' + (tags.find(tag => tag.id === target)?.name ?? '标签') : titles[mode]
  const palette = mode === 'palette'
  const trashed = mode === 'trash'
  const byId = new Map(docs.map(doc => [doc.id, doc]))
  const pages = docs.filter(doc => {
    if (trashed) return doc.deletedAt !== null
    if (doc.deletedAt !== null) return false
    if (mode === 'favorites') return doc.isFavorite
    if (mode === 'tag') return doc.tags.some(tag => tag.id === target)
    return true
  })
  if (mode === 'switcher' || trashed) {
    pages.sort((a, b) => b.updatedAt - a.updatedAt)
  }
  if (mode === 'purge') {
    const page = docs.find(item => item.id === target)
    return <ModalFrame title={title} className="vault-modal">
      <h2>永久删除「{displayTitle(page?.title ?? '')}」？</h2>
      <p className="my-4 text-secondary">这篇文档和与它一同移入回收站的子页面将被永久删除，无法恢复。</p>
      <div className="flex justify-end gap-2">
        <button className="action" onClick={() => showModal('trash')}>取消</button>
        <button className="action destructive" onClick={() => target && void trash(target, 'permanentDelete')}>永久删除</button>
      </div>
    </ModalFrame>
  }
  return <ModalFrame title={title}>
    <Command label={title} loop>
      <div className="command-input">
        {palette ? <CommandIcon size={19} /> : <ListTree size={19} />}
        <Command.Input autoFocus placeholder={palette ? '输入命令或搜索文档…' : '输入文档标题…'} />
        <EscapeKey />
      </div>
      <Command.List>
        <Command.Empty>{!pages.length && !palette ? trashed ? '回收站是空的' : '这里还没有文档' : '没有匹配的结果'}</Command.Empty>
        {palette && <Actions />}
        <Command.Group heading={palette ? '跳转到文档' : title}>
          {pages.map(page => {
            const name = displayTitle(page.title)
            const parent = page.parentId ? byId.get(page.parentId) : undefined
            return <Command.Item key={page.id} value={page.id} keywords={[name]} onSelect={() =>
              trashed ? void trash(page.id, 'restore') : void open(page.id)}>
              <PageIcon icon={page.icon} />
              <span className="min-w-0 grow truncate">{name}</span>
              {parent && <span className="caption max-w-40 truncate text-secondary">{displayTitle(parent.title)}</span>}
              {page.id === activeId && <Check size={15} />}
              {trashed && <>
                <span className="caption flex items-center gap-1 text-secondary"><Undo2 size={13} />恢复</span>
                <IconButton label={'永久删除 ' + name} className="delete-button" onClick={event => {
                  event.stopPropagation()
                  showModal('purge', page.id)
                }}><Trash2 size={14} /></IconButton>
              </>}
            </Command.Item>
          })}
        </Command.Group>
      </Command.List>
      <ModalKeys action={trashed ? '恢复' : palette ? '执行' : '打开'}>{title}</ModalKeys>
    </Command>
  </ModalFrame>
}
