import { useCallback, useEffect, useLayoutEffect, useOptimistic, useRef, useState, useTransition, type KeyboardEvent } from 'react'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import {
  CalendarDays, Check, ChevronDown, Circle, CircleCheck, Feather, FilePlus2, Hash, Image as ImageIcon, Inbox, X
} from 'lucide-react'
import {
  quickCaptureInputSchema, type CaptureTarget, type DesktopApi, type QuickCaptureResult
} from '../../../shared/contracts/desktop'
import type { TasksOverview } from '../../../shared/contracts/tasks'
import { themes } from '../../../shared/types'
import { localDateKey } from '../../../shared/text'
import { addTags, captureTargets, trailingTags } from './capture'
import { useCaptureImages } from './captureImages'
import { desktopApi, errorText } from './client'
import { DesktopDialog, Segments, useSnappy } from './controls'
import './capture.css'

export interface TodayPulse {
  todayCount: number
  todayCompleted: number
  onToggle?: (key: string) => void
  pending?: boolean
  items: readonly { key: string; text: string; checked: boolean; dailyKey?: string | null }[]
}

const modes = [{ id: 'write', label: '快速记录' }, { id: 'today', label: '今日脉搏' }] as const
const targetIcons = { daily: CalendarDays, inbox: Inbox, new_page: FilePlus2 } as const

function broadcastChange(docId: string) {
  const channel = new BroadcastChannel('hjm-desktop-captured')
  channel.postMessage(docId)
  channel.close()
}

// The standalone renderer must never import the workspace, editor, or a
// second copy of the vault. Fetch only when the pulse tab is actually open.
function LivePulse() {
  const [overview, setOverview] = useState<TasksOverview>()
  const [error, setError] = useState('')
  const [pending, start] = useTransition()
  const [pulse, toggle] = useOptimistic(overview, (snapshot, key: string) => {
    const task = snapshot?.items.find(item => item.key === key)
    if (!snapshot || !task) return snapshot
    return { ...snapshot, todayCompleted: snapshot.todayCompleted + (task.checked ? -1 : 1),
      items: snapshot.items.map(item => item === task ? { ...item, checked: !item.checked } : item) }
  })
  const request = useRef(0)
  const today = localDateKey()
  const refresh = useCallback(async () => {
    const version = ++request.current
    try {
      const next = await window.hjmnote.tasks.list()
      if (version === request.current) { setOverview(next); setError('') }
    } catch (reason) {
      if (version === request.current) setError(errorText(reason))
    }
  }, [])
  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    const tomorrow = new Date()
    tomorrow.setHours(24, 0, 0, 0)
    const timer = window.setTimeout(refresh, tomorrow.getTime() - Date.now() + 50)
    return () => {
      request.current++
      window.removeEventListener('focus', refresh)
      window.clearTimeout(timer)
    }
  }, [refresh, today])
  const onToggle = (key: string) => {
    const item = pulse?.items.find(task => task.key === key)
    if (!item || pending) return
    const { docId, blockId, taskIndex, checked } = item
    start(async () => {
      toggle(key)
      try {
        await window.hjmnote.tasks.toggle({ docId, blockId, taskIndex, checked: !checked })
        broadcastChange(docId)
        await refresh()
      } catch (reason) { setError(errorText(reason)) }
    })
  }
  if (error) return <div className="ds-pulse" role="alert">{error}
    <button type="button" className="ds-button" onClick={() => void refresh()}>重新读取待办</button>
  </div>
  if (!pulse) return <div className="ds-pulse" role="status">正在整理今日待办…</div>
  return <PulseView pulse={{ ...pulse, pending, onToggle }} />
}

function PulseView({ pulse }: { pulse: TodayPulse }) {
  const transition = useSnappy()
  const today = localDateKey()
  const remaining = Math.max(0, pulse.todayCount - pulse.todayCompleted)
  const tasks = pulse.items.filter(item => item.dailyKey === undefined || item.dailyKey === today)
  return <motion.section className="ds-pulse" aria-label="今日待办" initial={{ opacity: 0 }}
    animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={transition}>
    <div className="ds-pulse-summary">
      <strong>{!pulse.todayCount ? '今天暂无待办' : remaining ? '还有 ' + remaining + ' 项待办' : '今日待办已完成'}</strong>
      <span>已完成 {pulse.todayCompleted} / {pulse.todayCount}</span>
    </div>
    <div className="ds-pulse-track">
      <motion.div initial={{ scaleX: 0 }} transition={transition}
        animate={{ scaleX: pulse.todayCount ? Math.min(1, pulse.todayCompleted / pulse.todayCount) : 0 }} />
    </div>
    <ul tabIndex={tasks.length ? 0 : undefined} aria-label="今日任务">
      {tasks.map(task => {
        const content = <>
          {task.checked ? <CircleCheck size={15} aria-hidden /> : <Circle size={15} aria-hidden />}
          <span>{task.text || '空白待办'}</span>
        </>
        return <li key={task.key} data-done={task.checked || undefined} title={task.text}>
          {pulse.onToggle ? <motion.button type="button" role="checkbox" aria-checked={task.checked}
            aria-disabled={pulse.pending} whileTap={{ scale: .98 }} transition={transition}
            onClick={() => pulse.onToggle?.(task.key)}>{content}</motion.button> : content}
        </li>
      })}
    </ul>
  </motion.section>
}

export interface QuickCaptureSurfaceProps {
  open?: boolean
  standalone?: boolean
  api?: DesktopApi
  defaultTarget?: CaptureTarget
  isMac?: boolean
  todayPulse?: TodayPulse
  onClose?: () => void
  beforeCapture?: () => Promise<boolean>
  onCaptured?: (result: QuickCaptureResult) => void
}

export function isQuickCaptureRoute() {
  return window.location.hash === '#quick-capture'
}

export function QuickCaptureSurface({
  open = true, standalone = isQuickCaptureRoute(), api = desktopApi(),
  isMac = (new URLSearchParams(location.search).get('platform') ?? 'darwin') === 'darwin',
  defaultTarget, onClose, beforeCapture, onCaptured, todayPulse
}: QuickCaptureSurfaceProps) {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const tagInput = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const chosen = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const [content, setContent] = useState('')
  const [title, setTitle] = useState('')
  const [tag, setTag] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [target, setTarget] = useState<CaptureTarget>(defaultTarget ?? 'daily')
  const [error, setError] = useState('')
  const [mode, setMode] = useState<'write' | 'today'>('write')
  const photos = useCaptureImages(setError)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<QuickCaptureResult>()
  const transition = useSnappy()
  const reduced = useReducedMotion()
  const locked = saving || !!saved
  const hasPulse = standalone || !!todayPulse
  const showingPulse = mode === 'today' && hasPulse
  const canSubmit = !locked && !showingPulse && !photos.reading && (!!content.trim() || !!photos.attachments.length)

  useLayoutEffect(() => {
    if (!standalone) return
    const html = document.documentElement
    const original = html.dataset.theme
    const theme = themes.find(item => item === new URLSearchParams(location.search).get('theme'))
    html.dataset.hjmCapture = ''
    if (theme) html.dataset.theme = theme
    const channel = new BroadcastChannel('hjm-desktop-theme')
    channel.onmessage = event => {
      const next = themes.find(item => item === event.data)
      if (next) html.dataset.theme = next
    }
    return () => {
      channel.close()
      delete html.dataset.hjmCapture
      if (original) html.dataset.theme = original
      else delete html.dataset.theme
    }
  }, [standalone])

  useEffect(() => {
    if (!open) return
    let active = true
    function focus() {
      textarea.current?.focus({ preventScroll: true })
      if (chosen.current) return
      if (defaultTarget) setTarget(defaultTarget)
      else if (api) void api.getPreferences().then(prefs => {
        if (active && !chosen.current) setTarget(prefs.defaultCaptureTarget)
      }, () => { if (active) setError('无法读取默认目标，请手动选择') })
    }
    focus()
    if (standalone) window.addEventListener('focus', focus)
    return () => {
      active = false
      window.removeEventListener('focus', focus)
    }
  }, [open, defaultTarget, standalone, api])

  useEffect(() => {
    // A native blur/Escape can hide the panel mid-confirmation. Never let the
    // previous save's timer dismiss a brand new invocation of the shortcut.
    function onVisibility() {
      if (!document.hidden) return
      setMode('write')
      window.clearTimeout(timer.current)
      setSaved(undefined)
    }
    if (standalone) document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearTimeout(timer.current)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [standalone])

  function choose(next: CaptureTarget) {
    chosen.current = true
    setTarget(next)
    setError('')
  }

  function close() {
    if (submitting.current) return
    window.clearTimeout(timer.current)
    setSaved(undefined)
    setMode('write')
    if (!content.trim() && !title.trim() && !tag && !tags.length && !photos.images.length) chosen.current = false
    setError('')
    if (onClose) onClose()
    else if (standalone) void window.hjmnote.window.hideQuickCapture()
  }

  function commitTags(raw: string) {
    try {
      setTags(addTags(tags, raw))
      setTag('')
      setError('')
      requestAnimationFrame(() => tagInput.current?.scrollIntoView({ block: 'nearest', inline: 'end' }))
    } catch (reason) { setError(errorText(reason)) }
  }

  function editContent(value: string, atEnd: boolean) {
    setError('')
    if (atEnd && /[ \t]$/.test(value)) {
      try {
        const parsed = trailingTags(value, tags)
        setTags(parsed.tags)
        setContent(parsed.value === value ? value : parsed.value + ' ')
        return
      } catch (reason) { setError(errorText(reason)) }
    }
    setContent(value)
  }

  async function submit() {
    if (submitting.current || !canSubmit) return
    if (!api) { setError('速记服务未连接'); return }
    submitting.current = true
    setSaving(true)
    setError('')
    let result: QuickCaptureResult
    try {
      const parsed = trailingTags(content, addTags(tags, tag))
      const input = quickCaptureInputSchema.safeParse({
        target, content: parsed.value, tagNames: parsed.tags, ...(target === 'new_page' && { title }),
        ...(photos.attachments.length && { attachments: photos.attachments })
      })
      if (!input.success) throw new Error('请检查内容、标题与标签长度')
      if (beforeCapture && !await beforeCapture()) throw new Error('当前文档尚未保存，请稍后重试')
      result = await api.quickCapture(input.data)
    } catch (reason) {
      setError(errorText(reason))
      requestAnimationFrame(() => textarea.current?.focus())
      return
    } finally {
      submitting.current = false
      setSaving(false)
    }
    // Never prompt a second write if the host's post-save refresh fails.
    const confirm = !standalone || !document.hidden
    if (confirm) setSaved(result)
    setTitle('')
    setContent('')
    setTag('')
    setTags([])
    photos.clear()
    chosen.current = false
    setTarget(defaultTarget ?? 'daily')
    if (confirm) timer.current = window.setTimeout(close, 780)
    if (standalone) broadcastChange(result.docId)
    onCaptured?.(result)
  }

  function keyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || locked || showingPulse) return
    if (!event.metaKey && !event.ctrlKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.repeat) void submit()
    } else if (['1', '2', '3'].includes(event.key)) {
      event.preventDefault()
      choose(captureTargets[Number(event.key) - 1]!.id)
      textarea.current?.focus()
    }
  }

  const activeTarget = captureTargets.find(item => item.id === target) ?? captureTargets[0]
  const TargetIcon = targetIcons[activeTarget.id]

  return <DesktopDialog open={open} standalone={standalone} onClose={close} title="闪念速记" className="ds-capture">
    <div className="ds-composer" onKeyDown={keyDown} aria-busy={saving || photos.reading}
      data-photos={!!photos.images.length || undefined} data-modes={hasPulse || undefined}
      onPaste={event => { if (!showingPulse) photos.paste(event, locked) }}>
      <header>
        {hasPulse ? <Segments label="速记模式" options={modes} value={mode} disabled={locked} onChange={next => {
          setMode(next)
          if (next === 'write') requestAnimationFrame(() => textarea.current?.focus())
        }} />
          : <span className="ds-flash-title"><Feather size={15} />闪念速记</span>}
        <button type="button" className="ds-escape" aria-label="关闭速记" disabled={saving} onClick={close}><kbd>esc</kbd></button>
      </header>
      {showingPulse ? todayPulse ? <PulseView pulse={todayPulse} /> : <LivePulse /> : <motion.div className="ds-capture-body"
        initial={reduced ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={transition}>
        <div className="ds-writing">
          <AnimatePresence initial={false}>
            {target === 'new_page' && <motion.div className="ds-capture-title" initial={{ height: 0, opacity: 0 }}
              animate={{ height: 32, opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={transition}>
              <input type="text" maxLength={1024} value={title} readOnly={locked} aria-label="文档标题"
                placeholder={photos.images.length && !content.trim() ? '标题，留空使用图片名' : '标题，留空使用首行'}
                onChange={event => setTitle(event.target.value)} />
            </motion.div>}
          </AnimatePresence>
          <textarea data-ds-focus aria-label="速记内容" value={content} ref={textarea} spellCheck={false}
            maxLength={100_000} readOnly={locked} placeholder={photos.images.length ? '为图片写点什么…' : '记下此刻的想法，或粘贴截图…'}
            onChange={event => editContent(event.target.value, event.target.selectionStart === event.target.value.length &&
              !('isComposing' in event.nativeEvent && event.nativeEvent.isComposing))} />
          {!!photos.images.length && <ul className="ds-capture-photos" aria-label="已粘贴的图片">
            <AnimatePresence initial={false}>
              {photos.images.map((image, index) => <motion.li key={image.id} layout="position" title={image.filename}
                initial={{ opacity: 0, scale: .97, y: 4 }} animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: .97 }} transition={transition}>
                {image.url ? <img src={image.url} alt={image.filename} draggable={false} onError={() => {
                  photos.remove(image.id)
                  setError('无法预览这张图片，请换一张重试。')
                }} /> : <ImageIcon size={16} aria-label="正在读取图片" />}
                <button type="button" disabled={locked} aria-label={'移除图片 ' + (index + 1) + ' ' + image.filename}
                  onClick={() => { photos.remove(image.id); textarea.current?.focus() }}><X size={12} /></button>
              </motion.li>)}
            </AnimatePresence>
          </ul>}
          {error && <div role="alert" className="ds-capture-error">{error}</div>}
        </div>
        <footer>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button type="button" className="ds-dest-trigger" disabled={locked}
                aria-label={'目标位置：' + activeTarget.label} data-target={activeTarget.id}>
                <TargetIcon size={13.5} aria-hidden />
                <span>{activeTarget.label}</span>
                <ChevronDown size={12} className="ds-dest-caret" aria-hidden />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content className="ds-dest-menu" side="top" align="start" sideOffset={8} collisionPadding={8}
                onCloseAutoFocus={event => {
                  event.preventDefault()
                  textarea.current?.focus({ preventScroll: true })
                }}>
                <DropdownMenu.RadioGroup value={target} onValueChange={next => choose(next as CaptureTarget)}>
                  {captureTargets.map((option, index) => {
                    const OptionIcon = targetIcons[option.id]
                    return <DropdownMenu.RadioItem key={option.id} value={option.id} className="ds-dest-item">
                      <OptionIcon size={14} aria-hidden />
                      <span className="ds-dest-label">{option.label}</span>
                      <kbd>{isMac ? '⌘' + (index + 1) : 'Ctrl+' + (index + 1)}</kbd>
                      <span className="ds-dest-check" aria-hidden>
                        {option.id === target && <Check size={13} />}
                      </span>
                    </DropdownMenu.RadioItem>
                  })}
                </DropdownMenu.RadioGroup>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <span className="ds-footer-sep" aria-hidden />
          <div className="ds-tag-field" onClick={() => tagInput.current?.focus()}>
            <Hash size={14} />
            <div className="ds-tags">
              <AnimatePresence initial={false}>
                {tags.map(name => <motion.button type="button" className="ds-chip" key={name}
                  aria-label={'移除标签 ' + name} title={name} disabled={locked}
                  initial={{ opacity: 0, scale: reduced ? 1 : .92 }} animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: reduced ? 1 : .96 }} transition={transition}
                  onClick={() => setTags(tags.filter(value => name !== value))}>
                  <span>{name}</span><X size={11} />
                </motion.button>)}
              </AnimatePresence>
              <input ref={tagInput} type="text" aria-label="添加标签" placeholder={tags.length ? '添加标签' : '标签，空格分隔'}
                readOnly={locked} value={tag} onChange={event => { setTag(event.target.value); setError('') }}
                onKeyDown={event => {
                  if (locked || event.nativeEvent.isComposing || event.keyCode === 229 || event.metaKey || event.ctrlKey) return
                  if (['Enter', ' ', ',', '，', '、'].includes(event.key)) {
                    event.preventDefault()
                    if (tag) commitTags(tag)
                    if (event.key === 'Enter') textarea.current?.focus()
                  } else if (event.key === 'Backspace' && !tag) setTags(tags.slice(0, -1))
                }} />
            </div>
          </div>
          <button type="button" className="ds-button ds-primary ds-save" disabled={!canSubmit}
            onClick={() => void submit()} aria-keyshortcuts={isMac ? 'Meta+Enter' : 'Control+Enter'}>
            {saving ? '保存中' : '保存'}<kbd>{isMac ? '⌘↵' : 'Ctrl ↵'}</kbd>
          </button>
        </footer>
      </motion.div>}
    </div>
    <AnimatePresence>
      {saved && <motion.div className="ds-saved" role="status" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
        exit={{ opacity: 0 }} transition={transition}>
        <motion.span initial={{ scale: reduced ? 1 : .65, y: reduced ? 0 : 5 }} animate={{ scale: 1, y: 0 }} transition={transition}>
          <Check size={21} />
        </motion.span>
        <strong>{saved.target === 'new_page' ? '已保存至「' + saved.title + '」' :
          '已保存至' + captureTargets.find(item => item.id === saved.target)!.label}</strong>
      </motion.div>}
    </AnimatePresence>
  </DesktopDialog>
}
