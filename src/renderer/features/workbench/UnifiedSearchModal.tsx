import {
  useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent
} from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import {
  ArrowDown, ArrowUp, CalendarDays, Check, ChevronDown, CornerDownLeft, FileText, Folder, FolderOpen,
  History, Search, Shapes, Table2, Tag, X, type LucideIcon
} from 'lucide-react'
import type { UnifiedSearchHit, UnifiedSearchOptions } from '../../../shared/contracts/search'
import type { DocumentSummary, SearchSegment, TagWithCount } from '../../../shared/types'
import { SPRING_MODAL } from '../../motion'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import './search.css'

type RecentItem = Pick<UnifiedSearchHit, 'id' | 'entityType' | 'title' | 'icon' | 'updatedAt'>
type FolderItem = Pick<DocumentSummary, 'id' | 'title' | 'parentId'>

export interface UnifiedSearchModalProps {
  open: boolean
  onClose: () => void
  queryUnified: (query: string, options?: UnifiedSearchOptions) => Promise<UnifiedSearchHit[]>
  onFlush?: () => Promise<void>
  tags: TagWithCount[]
  folders: FolderItem[]
  recentItems: RecentItem[]
  onSelectHit: (hit: Pick<UnifiedSearchHit, 'id' | 'entityType' | 'matchedBlockId'>) => void
  /** Scope local history when the host can identify the active vault. */
  vaultId?: string
}

const types = ['all', 'page', 'daily', 'database', 'canvas'] as const
const labels = { all: '全部', page: '文档', daily: '日记', folder: '文件夹', database: '数据库', canvas: '白板' }
const icons = { page: FileText, daily: CalendarDays, folder: Folder, database: Table2, canvas: Shapes }
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' })

function readHistory(key: string): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(items)) return []
    const terms = items.filter((item): item is string =>
      typeof item === 'string' && !!item.trim() && item.length <= 512 && !item.includes('\0'))
    return [...new Set(terms.map(term => term.trim()))].slice(0, 8)
  } catch { return [] }
}

function folderOptions(folders: FolderItem[]) {
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  return folders.map(folder => {
    const name = folder.title.trim() || '未命名文件夹'
    const path = [name]
    let parent = folder.parentId
    while (parent && path.length < 3) {
      const item = byId.get(parent)
      if (!item) break
      path.unshift(item.title.trim() || '未命名文件夹')
      parent = item.parentId
    }
    return { id: folder.id, name, path: path.join(' / ') }
  })
}

interface SearchFilterProps {
  label: string
  icon: LucideIcon
  items: { id: string; name: string; path?: string; count?: number }[]
  value?: string
  disabled?: boolean
  onChange: (value?: string) => void
  onReturn: () => void
}

function SearchFilter({ label, icon: Icon, items, value, disabled, onChange, onReturn }: SearchFilterProps) {
  const { reduced, spring } = useWorkbenchMotion()
  const selected = items.find(item => item.id === value)
  if (!items.length) return null
  const description = disabled ? '标签仅适用于文档、日记和文件夹' : selected?.path ?? selected?.name ?? label
  return <Menu.Root>
    <Menu.Trigger className="us-filter" disabled={disabled} data-active={!!selected}
      aria-label={selected ? label + '，' + description : label} title={description}>
      <Icon size={14} /><span>{selected?.name ?? label}</span><ChevronDown size={12} />
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content asChild align="end" collisionPadding={12} sideOffset={6} aria-label={label}
        onCloseAutoFocus={event => { event.preventDefault(); onReturn() }}>
        <motion.div className="us-menu" initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }} transition={spring}>
          <Menu.RadioGroup value={value ?? ''} onValueChange={next => onChange(next || undefined)}>
            <Menu.RadioItem value="" className="us-choice">
              <span>全部{label}</span><Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
            </Menu.RadioItem>
            <Menu.Separator className="us-separator" />
            {items.map(({ id, name, path, count }) =>
              <Menu.RadioItem key={id} value={id} className="us-choice" textValue={name} title={path ?? name}>
                <span>{path ?? name}</span>
                {count !== undefined && <small>{count}</small>}
                <Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
              </Menu.RadioItem>)}
          </Menu.RadioGroup>
        </motion.div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

function Highlight({ parts }: { parts: SearchSegment[] }) {
  return parts.map(({ text, match }, index) => match ? <mark key={index}>{text}</mark> : text)
}

function Result({ item }: { item: RecentItem | UnifiedSearchHit }) {
  const Icon = icons[item.entityType]
  const hit = 'snippet' in item ? item : null
  const path = hit?.breadcrumb.join(' / ')
  return <>
    <span className="us-glyph" aria-hidden><Icon size={16} /></span>
    <div className="us-copy">
      <div className="us-line">
        <span className="us-title" title={item.title}>
          {item.title.trim() ? hit ? <Highlight parts={hit.titleSegments} /> : item.title : '未命名' + labels[item.entityType]}
        </span>
        {path && <span className="us-path" title={path}>{path}</span>}
      </div>
      {hit?.snippet && <p><Highlight parts={hit.snippetSegments} /></p>}
    </div>
    <span className="us-meta">
      <span className={hit ? undefined : 'sr-only'}>{labels[item.entityType]}</span>
      {!hit && <time dateTime={new Date(item.updatedAt).toISOString()}>{dateFormat.format(item.updatedAt)}</time>}
      <CornerDownLeft size={14} aria-hidden />
    </span>
  </>
}

function SearchSession({
  onClose, onSelectHit, queryUnified, onFlush, tags, folders, recentItems, vaultId
}: UnifiedSearchModalProps) {
  const { reduced, spring } = useWorkbenchMotion()
  const transition = reduced ? { duration: 0 } : SPRING_MODAL
  const present = useIsPresent()
  const input = useRef<HTMLInputElement>(null)
  const restore = useRef<HTMLElement | null>(null)
  const results = useRef<HTMLDivElement>(null)
  const listId = useId()
  const historyKey = 'hjmnote.recentSearches.v1' + (vaultId ? '.' + vaultId : '')
  const [history, setHistory] = useState(() => readHistory(historyKey))
  const [query, setQuery] = useState('')
  const [composing, setComposing] = useState(false)
  const [type, setType] = useState<typeof types[number]>('all')
  const [titleOnly, setTitleOnly] = useState(false)
  const [tag, setTag] = useState<string>()
  const [folder, setFolder] = useState<string>()
  const [cursor, setCursor] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const scopes = useMemo(() => folderOptions(folders), [folders])
  const availableTags = tags.filter(item => item.deletedAt === null)
  const supportsTags = type !== 'database' && type !== 'canvas'
  const tagId = supportsTags && availableTags.some(item => item.id === tag) ? tag : undefined
  const folderId = scopes.some(item => item.id === folder) ? folder : undefined
  const term = query.trim()
  const request = useMemo(() => ({ term, options: { entityType: type, titleOnly, tagId, folderId }, attempt }),
    [term, type, titleOnly, tagId, folderId, attempt])
  const [answer, setAnswer] = useState<{ request: typeof request; hits: UnifiedSearchHit[]; failed?: boolean }>()
  const flush = useEffectEvent(() => onFlush?.())
  const run = useEffectEvent((q: string, options: UnifiedSearchOptions) => queryUnified(q, options))

  useEffect(() => {
    if (!present || composing || !request.term) return
    let live = true
    const timer = window.setTimeout(async () => {
      try {
        await flush()
        if (!live) return
        const hits = await run(request.term, request.options)
        if (live) setAnswer({ request, hits })
      } catch {
        if (live) setAnswer({ request, hits: [], failed: true })
      }
    }, 80)
    return () => { live = false; window.clearTimeout(timer) }
  }, [present, composing, request])

  // Never let Enter select stale results during the debounce or an out-of-order reply.
  const current = answer?.request === request && !composing ? answer : null
  const pending = !!term && !current
  const recent = useMemo(() => recentItems.filter(item => type === 'all' || item.entityType === type)
    .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6), [recentItems, type])
  const rows = term ? current?.hits ?? [] : recent
  const index = Math.min(cursor, rows.length - 1)
  const selected = rows[index]
  const focus = () => input.current?.focus({ preventScroll: true })

  useLayoutEffect(() => {
    setCursor(0)
    if (results.current) results.current.scrollTop = 0
  }, [request])

  // Reserve the previous list height while debouncing, without leaving stale options selectable.
  useLayoutEffect(() => {
    const body = results.current
    if (!body || pending) return
    const measure = () => body.style.setProperty('--us-list-height', body.offsetHeight + 'px')
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [pending])

  function updateHistory(next: string[]) {
    setHistory(next)
    try {
      if (next.length) localStorage.setItem(historyKey, JSON.stringify(next))
      else localStorage.removeItem(historyKey)
    } catch { /* Search remains usable when storage is unavailable. */ }
  }

  function remember() {
    if (term && current && !current.failed) {
      updateHistory([term, ...history.filter(item => item.toLowerCase() !== term.toLowerCase())].slice(0, 8))
    }
  }

  function close() {
    if (!present) return
    remember()
    onClose()
  }

  function select(item: RecentItem | UnifiedSearchHit) {
    if (!present || composing) return
    restore.current = null
    onSelectHit({
      id: item.id, entityType: item.entityType, matchedBlockId: 'matchedBlockId' in item ? item.matchedBlockId : null
    })
    close()
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.defaultPrevented || composing || event.nativeEvent.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'Tab' && !event.shiftKey) {
      // Leave Shift+Tab to the dialog's focus loop for menus and individual history actions.
      event.preventDefault()
      setType(types[(types.indexOf(type) + 1) % types.length]!)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat && selected) select(selected)
    } else if (rows.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      const next = (index + (event.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length
      setCursor(next)
      results.current?.querySelectorAll('[role=option]')[next]?.scrollIntoView({ block: 'nearest' })
    }
  }

  const message = composing ? '正在输入…' : pending ? '正在检索…' : current?.failed ? '搜索失败' :
    term ? '没有匹配的内容，请试试其他关键词或筛选条件' : '输入关键词，搜索当前知识库'

  return <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
    <Dialog.Portal>
      <Dialog.Overlay asChild>
        <motion.div className="us-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
          exit={{ opacity: 0 }} transition={transition} />
      </Dialog.Overlay>
      <Dialog.Content aria-describedby={undefined} asChild
        onEscapeKeyDown={event => {
          if (composing || event.isComposing || event.keyCode === 229) event.preventDefault()
        }}
        onOpenAutoFocus={event => {
          event.preventDefault()
          restore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          focus()
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (restore.current?.isConnected) restore.current.focus({ preventScroll: true })
        }}>
        <motion.div className="us-modal" initial={reduced ? false : { opacity: 0, y: 8, scale: .97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, y: 4, scale: .98 }} transition={transition}>
          <Dialog.Title className="sr-only">全局搜索</Dialog.Title>
          <div className="us-input">
            <Search size={20} aria-hidden />
            <input ref={input} value={query} type="text" maxLength={512} autoComplete="off" spellCheck={false}
              role="combobox" aria-label="搜索知识库" aria-autocomplete="list" aria-expanded="true"
              aria-controls={listId} aria-activedescendant={selected ? listId + '-' + index : undefined}
              placeholder="搜索文档、日记、文件夹、数据库和白板…" onKeyDown={keyDown}
              onChange={event => setQuery(event.target.value)}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={event => { setQuery(event.currentTarget.value); setComposing(false) }} />
            {query && <button type="button" aria-label="清除搜索" className="us-clear"
              onClick={() => { remember(); setQuery(''); focus() }}><X size={15} /></button>}
            <Dialog.Close aria-label="关闭搜索"><kbd>Esc</kbd></Dialog.Close>
          </div>
          <div className="us-toolbar">
            <div role="group" aria-label="搜索类型" className="us-types">
              {types.map(value => <button key={value} type="button" aria-pressed={type === value}
                onClick={() => { setType(value); focus() }}>
                {type === value && <motion.span className="us-pill" layoutId={reduced ? undefined : 'type-' + listId}
                  transition={spring} />}
                {labels[value]}
              </button>)}
            </div>
            <div className="us-filters">
              <button type="button" className="us-toggle" role="switch" aria-checked={titleOnly}
                onClick={() => { setTitleOnly(!titleOnly); focus() }}>
                <span><motion.span initial={false} animate={{ x: titleOnly ? 10 : 0 }} transition={spring} /></span>仅标题
              </button>
              <SearchFilter label="标签" icon={Tag} items={availableTags} value={tagId}
                onChange={setTag} disabled={!supportsTags} onReturn={focus} />
              <SearchFilter label="文件夹" icon={FolderOpen} items={scopes} value={folderId}
                onChange={setFolder} onReturn={focus} />
            </div>
          </div>
          <div ref={results} className="us-body" data-pending={pending}>
            {!term && history.length > 0 && <section aria-label="最近搜索" className="us-history">
              <header><h3>最近搜索</h3><button type="button" onClick={() => { updateHistory([]); focus() }}>清空</button></header>
              <div className="us-chips">
                {history.map(item => <div key={item} className="us-chip">
                  <button type="button" title={item} onClick={() => { setQuery(item); focus() }}>
                    <History size={12} aria-hidden /><span>{item}</span>
                  </button>
                  <button type="button" aria-label={'移除搜索记录「' + item + '」'}
                    onClick={() => { updateHistory(history.filter(value => value !== item)); focus() }}>
                    <X size={12} />
                  </button>
                </div>)}
              </div>
            </section>}
            {!term && rows.length > 0 && <h3 className="us-recent-label">最近更新</h3>}
            <div id={listId} role="listbox" aria-label={term ? '搜索结果' : '最近更新'} aria-busy={pending}>
              {rows.map((item, i) =>
                <div role="option" aria-selected={i === index} id={listId + '-' + i} key={item.entityType + item.id}
                  className="us-option" onMouseDown={event => event.preventDefault()} onClick={() => select(item)}
                  onPointerMove={event => { if (event.movementX || event.movementY) setCursor(i) }}>
                  <Result item={item} />
                </div>)}
            </div>
            {!rows.length && <div className="us-empty" role="status">
              {message}
              {current?.failed && <button type="button" onClick={() => { setAttempt(attempt + 1); focus() }}>重试</button>}
            </div>}
          </div>
          <footer className="us-footer">
            <span aria-live="polite">{term && current && !current.failed ? rows.length + ' 项匹配' : '当前知识库'}</span>
            <span><kbd>Tab</kbd>切换类型</span>
            <span><kbd><ArrowUp size={11} /></kbd><kbd><ArrowDown size={11} /></kbd>选择</span>
            <span><kbd><CornerDownLeft size={12} /></kbd>打开</span>
          </footer>
        </motion.div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function UnifiedSearchModal(props: UnifiedSearchModalProps) {
  return <AnimatePresence>
    {props.open && <SearchSession key={props.vaultId ?? 'search'} {...props} />}
  </AnimatePresence>
}
