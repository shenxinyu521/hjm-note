import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import * as Menu from '@radix-ui/react-dropdown-menu'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowLeft, Check, Merge, Pencil, Star, Tags, Trash2, X, type LucideIcon } from 'lucide-react'
import {
  renameTagSchema, tagColorSchema, tagColorTokens, type OrganizationApi, type TagColorToken
} from '../../../shared/contracts/organization'
import type { TagWithCount } from '../../../shared/types'
import { SPRING_MODAL } from '../../motion'
import { errorMessage } from './api'
import { InlineRenameInput } from './DraggableDocTree'
import { useWorkbenchMotion } from './useWorkbenchMotion'
import { WorkbenchSearch } from './WorkbenchDialog'
import './tagManager.css'

type TagApi = Pick<OrganizationApi, 'listTags' | 'getPinnedTagIds' | 'setPinnedTagIds' |
  'renameTag' | 'mergeTags' | 'setTagColor' | 'deleteTag'>

export interface TagManagerModalProps {
  open?: boolean
  vaultId?: string
  api: TagApi
  onClose: () => void
  onTagsChange?: (tags: TagWithCount[], pinnedTagIds: string[]) => void
}

type TagState = { tags: TagWithCount[]; pins: string[] }
type Confirmation = { mode: 'delete' | 'merge'; source: TagWithCount }
const colorNames = {
  terracotta: '陶土', amber: '琥珀', sage: '鼠尾草', sky: '天蓝', lavender: '薰衣草', slate: '岩灰'
}

function colorOf(tag: TagWithCount) {
  return tagColorSchema.safeParse(tag.color).data ?? null
}

function TagName({ tag }: { tag: TagWithCount }) {
  return <span className="wb-tag-tone wb-tag-name" data-color={colorOf(tag)} title={tag.name}>
    <span aria-hidden>#</span><span className="wb-clip">{tag.name}</span>
  </span>
}

function ColorPicker({ tag, disabled, onChange }: {
  tag: TagWithCount; disabled: boolean; onChange: (color: TagColorToken) => void
}) {
  const { reduced, spring } = useWorkbenchMotion()
  const current = colorOf(tag)
  const label = '设置 #' + tag.name + ' 的色标'
  return <Menu.Root>
    <Menu.Trigger asChild disabled={disabled}>
      <motion.button type="button" aria-label={label} title={current ? colorNames[current] : '选择色标'}
        className="wb-icon wb-tag-tone" data-color={current}
        whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
        <span className="wb-tag-dot" />
      </motion.button>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content aria-label={label} sideOffset={5} collisionPadding={8} align="start" asChild>
        <motion.div className="wb-tag-palette" initial={reduced ? false : { scale: .97, y: 4, opacity: 0 }}
          animate={{ opacity: 1, scale: 1, y: 0 }} transition={spring}>
          <Menu.RadioGroup value={current ?? ''} onValueChange={value => {
            if (value !== (current ?? '')) onChange(value ? tagColorSchema.parse(value) : null)
          }} onKeyDown={event => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitemradio]')]
            const index = items.findIndex(item => item === document.activeElement)
            items[(index + (event.key === 'ArrowLeft' ? -1 : 1) + items.length) % items.length]?.focus()
          }}>
            {tagColorTokens.map(color => <Menu.RadioItem key={color} value={color} asChild
              aria-label={colorNames[color]} title={colorNames[color]}>
              <motion.button type="button" className="wb-tag-tone" data-color={color}
                whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
                <span className="wb-tag-dot" />
                <Menu.ItemIndicator><Check size={12} /></Menu.ItemIndicator>
              </motion.button>
            </Menu.RadioItem>)}
            <Menu.RadioItem value="" className="wb-tag-reset">
              默认色标<Menu.ItemIndicator><Check size={13} /></Menu.ItemIndicator>
            </Menu.RadioItem>
          </Menu.RadioGroup>
        </motion.div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}

function IconAction({ label, icon: Icon, disabled, pressed, danger, onClick }: {
  label: string; icon: LucideIcon; disabled?: boolean; pressed?: boolean; danger?: boolean; onClick: () => void
}) {
  const { reduced, spring } = useWorkbenchMotion()
  return <motion.button type="button" className={'wb-icon' + (danger ? ' wb-danger' : '')}
    aria-label={label} title={label} disabled={disabled} aria-pressed={pressed} onClick={onClick}
    whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
    <Icon size={15} fill={pressed ? 'currentColor' : 'none'} />
  </motion.button>
}

function TagDialog({ onClose, api, onTagsChange }: TagManagerModalProps) {
  const { reduced, spring } = useWorkbenchMotion()
  const modal = reduced ? { duration: 0 } : SPRING_MODAL
  const [data, setData] = useState<TagState>({ tags: [], pins: [] })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<string>()
  const [confirm, setConfirm] = useState<Confirmation>()
  const [target, setTarget] = useState<TagWithCount>()
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const previous = useRef<HTMLElement | null>(null)
  const content = useRef<HTMLDivElement>(null)
  const live = useRef(false)

  useEffect(() => {
    live.current = true
    let cancelled = false
    setLoading(true)
    void Promise.all([api.listTags(), api.getPinnedTagIds()]).then(([tags, pins]) => {
      if (!cancelled) { setData({ tags, pins }); setError('') }
    }, reason => { if (!cancelled) setError(errorMessage(reason)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true; live.current = false }
  }, [api])

  const { tags, pins } = data
  const pinned = new Map(pins.map((id, index) => [id, index]))
  const term = (confirm ? filter : query).trim().replace(/^#/, '').toLocaleLowerCase()
  const visible = tags.filter(tag => tag.id !== confirm?.source.id && tag.name.toLocaleLowerCase().includes(term))
    .sort((a, b) => (pinned.get(a.id) ?? pins.length) - (pinned.get(b.id) ?? pins.length))

  useLayoutEffect(() => {
    if (confirm) content.current?.querySelector<HTMLElement>('[data-confirm-focus], .wb-search input')?.focus()
  }, [confirm])

  function back() {
    const source = confirm?.source
    setConfirm(undefined)
    setTarget(undefined)
    setFilter('')
    setError('')
    if (source) focusTag(source.id)
  }

  function focusTag(id: string) {
    requestAnimationFrame(() => {
      const modal = content.current
      const button = modal?.querySelector<HTMLElement>(`[data-tag-id="${id}"] .wb-tag-edit`)
      const focus = button && !button.matches(':disabled') ? button : modal?.querySelector('input')
      focus?.focus({ preventScroll: true })
    })
  }

  async function mutate(next: TagState, persist: () => Promise<TagState>, message: string) {
    if (busy) return
    setError('')
    setStatus('')
    setBusy(true)
    setData(next)
    let committed = false
    try {
      const saved = await persist()
      if (!live.current) return
      committed = true
      setData(saved)
      setStatus(message)
      back()
      onTagsChange?.(saved.tags, saved.pins)
    } catch (reason) {
      if (live.current) {
        if (!committed) setData(data)
        setError((committed ? '标签已保存，刷新失败。' : '') + errorMessage(reason))
      }
    } finally { if (live.current) setBusy(false) }
  }

  function rename(tag: TagWithCount, value: string | null, keyboard: boolean) {
    setEditing(undefined)
    if (keyboard) focusTag(tag.id)
    if (!value) return
    const parsed = renameTagSchema.safeParse({ tagId: tag.id, name: value })
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? '标签名称无效')
    const { name } = parsed.data
    if (tags.some(item => item.id !== tag.id && item.name.trim() === name)) {
      return setError(`标签“${name}”已存在，请改用合并功能`)
    }
    const next = tags.map(item => item.id === tag.id ? { ...tag, name } : item)
    void mutate({ tags: next, pins }, async () => ({ tags: await api.renameTag(parsed.data), pins }), '标签已重命名')
  }

  function chooseColor(tag: TagWithCount, color: TagColorToken) {
    const next = tags.map(item => item.id === tag.id ? { ...tag, color } : item)
    void mutate({ tags: next, pins }, async () => ({
      tags: await api.setTagColor({ tagId: tag.id, color }), pins
    }), color ? '色标已更新' : '已恢复默认色标')
  }

  function pin(tag: TagWithCount) {
    const next = pinned.has(tag.id) ? pins.filter(id => id !== tag.id) : [tag.id, ...pins]
    void mutate({ tags, pins: next }, async () => ({ tags, pins: await api.setPinnedTagIds(next) }),
      pinned.has(tag.id) ? '已取消置顶' : '已置顶 #' + tag.name)
  }

  function applyConfirmation() {
    if (!confirm || busy) return
    const { source, mode } = confirm
    const next = { tags: tags.filter(tag => tag.id !== source.id), pins: pins.filter(id => id !== source.id) }
    if (mode === 'delete') {
      void mutate(next, async () => {
        await api.deleteTag({ tagId: source.id })
        return next
      }, '已删除标签，文档已保留')
    } else if (target) {
      void mutate(next, async () => ({
        tags: await api.mergeTags({ sourceTagId: source.id, targetTagId: target.id }), pins: next.pins
      }), '已合并至 #' + target.name)
    }
  }

  function action(text: string, onClick: () => void, style = '', disabled = false) {
    return <motion.button type="button" className={'wb-action ' + style} disabled={busy || disabled}
      onClick={onClick} transition={spring} whileTap={reduced ? undefined : { scale: .97 }}>{text}</motion.button>
  }

  function row(tag: TagWithCount) {
    const editingRow = editing === tag.id
    const active = pinned.has(tag.id)
    const begin = () => { setError(''); setStatus(''); setEditing(tag.id) }
    function review(mode: Confirmation['mode']) {
      setConfirm({ mode, source: tag })
      setError('')
      setStatus('')
    }
    return <motion.li key={tag.id} data-tag-id={tag.id} className="wb-tag-row"
      layout={reduced ? false : 'position'} transition={spring}>
      <ColorPicker tag={tag} disabled={busy} onChange={color => chooseColor(tag, color)} />
      {editingRow ? <InlineRenameInput label={'重命名 #' + tag.name} title={tag.name} maxLength={100}
        onFinish={(value, keyboard) => rename(tag, value, keyboard)} /> :
        <motion.button type="button" aria-label={'重命名 #' + tag.name} onClick={begin} className="wb-tag-edit"
          disabled={busy} whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
          <TagName tag={tag} />
        </motion.button>}
      <span className="wb-tag-count">{tag.count.toLocaleString()} 篇</span>
      {!editingRow && <div className="wb-tag-actions">
        <IconAction label={(active ? '取消置顶 #' : '置顶 #') + tag.name} icon={Star} pressed={active}
          disabled={busy} onClick={() => pin(tag)} />
        <IconAction label={'编辑名称 #' + tag.name} icon={Pencil} disabled={busy} onClick={begin} />
        <IconAction label={'将 #' + tag.name + ' 合并到…'} icon={Merge} disabled={busy || tags.length < 2}
          onClick={() => review('merge')} />
        <IconAction label={'删除 #' + tag.name} icon={Trash2} danger disabled={busy} onClick={() => review('delete')} />
      </div>}
    </motion.li>
  }

  function body(): ReactNode {
    if (!confirm) return <>
      <div className="wb-tag-filter">
        <WorkbenchSearch value={query} setValue={setQuery} label="搜索标签" autoFocus />
        <span>{query ? visible.length + ' / ' : ''}{tags.length} 个标签</span>
      </div>
      <motion.ul layoutScroll className="wb-tag-list" aria-label="知识库标签" aria-busy={loading || busy}>
        {visible.map(row)}
        {!visible.length && !error && <li className="wb-tag-empty" role="status">
          {loading ? '正在读取标签…' : query ? '没有匹配的标签' : '给文档添加标签后，就可以在这里整理它们。'}
        </li>}
      </motion.ul>
      <div className="wb-tag-foot">
        <span role="status">{status || (pins.length ? `已置顶 ${pins.length} 个标签` : '点击名称重命名，点击圆点更换色标')}</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </div>
    </>
    const { source, mode } = confirm
    if (mode === 'delete') return <div className="wb-tag-review">
      <h3>删除 <TagName tag={source} /> ？</h3>
      <p>将从 {source.count} 篇文档中移除此标签，保留文档及其内容。此操作无法撤销。</p>
      <div className="wb-tag-buttons">
        <motion.button type="button" className="wb-action" data-confirm-focus onClick={back} disabled={busy}
          whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>取消</motion.button>
        {action('确认删除', applyConfirmation, 'wb-danger')}
      </div>
    </div>
    return <>
      <div className="wb-tag-filter"><WorkbenchSearch value={filter} setValue={setFilter} label="搜索目标标签" /></div>
      <ul className="wb-tag-list" aria-label="选择目标标签">
        {visible.map(tag => <li key={tag.id}>
          <motion.button type="button" className="wb-tag-target" disabled={busy}
            aria-pressed={target?.id === tag.id} onClick={() => setTarget(tag)}
            whileTap={reduced ? undefined : { scale: .97 }} transition={spring}>
            <TagName tag={tag} /><span className="wb-tag-count">{tag.count.toLocaleString()} 篇</span>
            {target?.id === tag.id && <Check size={15} />}
          </motion.button>
        </li>)}
        {!visible.length && <li className="wb-tag-empty">没有匹配的标签</li>}
      </ul>
      <div className="wb-tag-foot wb-tag-merge">
        <p aria-live="polite">{target
          ? `将把 ${source.count} 篇文档的 #${source.name} 合并至 #${target.name}。重复关联只保留一次，原标签将被移除。`
          : `请选择 #${source.name} 要合并到的标签。`}</p>
        <div className="wb-tag-buttons">{action('取消', back)}{action('确认合并', applyConfirmation, 'wb-primary', !target)}</div>
      </div>
    </>
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay asChild>
        <motion.div className="wb-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
          exit={{ opacity: 0 }} transition={modal} />
      </Dialog.Overlay>
      <Dialog.Content asChild aria-describedby={undefined}
        onOpenAutoFocus={event => {
          event.preventDefault()
          previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
          content.current?.querySelector('input')?.focus()
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          if (previous.current?.isConnected) previous.current.focus({ preventScroll: true })
        }}
        onEscapeKeyDown={event => {
          if (editing || busy || event.isComposing || event.keyCode === 229) event.preventDefault()
          else if (confirm) { event.preventDefault(); back() }
        }}>
        <motion.div ref={content} className="wb-modal wb-tags"
          initial={reduced ? false : { opacity: 0, scale: .97, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={reduced ? { opacity: 0 } : { opacity: 0, scale: .98, y: 4 }} transition={modal}>
          <header className="wb-modal-heading">
            {confirm ? <IconAction label="返回标签列表" icon={ArrowLeft} onClick={back} disabled={busy} /> : <Tags size={17} />}
            <Dialog.Title>{confirm ? confirm.mode === 'merge' ? '合并到…' : '删除标签' : '标签管理中心'}</Dialog.Title>
            <IconAction icon={X} label="关闭标签管理中心" disabled={busy} onClick={onClose} />
          </header>
          <motion.div className="wb-tag-body" key={confirm?.mode ?? 'list'}
            initial={reduced ? false : { y: 4, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={spring}>
            {body()}
          </motion.div>
          {error && <motion.p className="wb-error" role="alert" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            transition={spring}>{error}</motion.p>}
        </motion.div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function TagManagerModal({ open = true, ...props }: TagManagerModalProps) {
  return <AnimatePresence>{open && <TagDialog key={props.vaultId ?? 'tags'} {...props} />}</AnimatePresence>
}
