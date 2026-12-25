import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, Feather, Hash, X } from 'lucide-react'
import {
  quickCaptureInputSchema, type CaptureTarget, type DesktopApi, type DesktopWindowApi, type QuickCaptureResult
} from '../../../shared/contracts/desktop'
import { themes } from '../../../shared/types'
import { addTags, captureTargets, trailingTags } from './capture'
import { desktopApi, errorText } from './client'
import { DesktopDialog, Segments, useSnappy } from './controls'
import './capture.css'

export interface QuickCaptureSurfaceProps {
  open?: boolean
  standalone?: boolean
  api?: DesktopApi
  defaultTarget?: CaptureTarget
  isMac?: boolean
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
  defaultTarget, onClose, beforeCapture, onCaptured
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
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<QuickCaptureResult>()
  const transition = useSnappy()
  const reduced = useReducedMotion()
  const locked = saving || !!saved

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
    if (!content.trim() && !title.trim() && !tag && !tags.length) chosen.current = false
    setError('')
    if (onClose) onClose()
    else if (standalone) {
      const controls: typeof window.hjmnote.window & Partial<DesktopWindowApi> = window.hjmnote.window
      if (controls?.hideQuickCapture) controls.hideQuickCapture()
      else window.close()
    }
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
    if (submitting.current || saved || !content.trim()) return
    if (!api) { setError('速记服务未连接'); return }
    submitting.current = true
    setSaving(true)
    setError('')
    let result: QuickCaptureResult
    try {
      const parsed = trailingTags(content, addTags(tags, tag))
      const input = quickCaptureInputSchema.safeParse({
        target, content: parsed.value, tagNames: parsed.tags, ...(target === 'new_page' && { title })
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
    chosen.current = false
    setTarget(defaultTarget ?? 'daily')
    if (confirm) timer.current = window.setTimeout(close, 780)
    if (standalone) {
      const channel = new BroadcastChannel('hjm-desktop-captured')
      channel.postMessage(result.docId)
      channel.close()
    }
    onCaptured?.(result)
  }

  function keyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || locked) return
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

  return <DesktopDialog open={open} standalone={standalone} onClose={close} title="闪念速记" className="ds-capture">
    <div className="ds-composer" onKeyDown={keyDown} aria-busy={saving}>
      <header onMouseDown={event => {
        // Keep typing uninterrupted when changing destinations with the mouse.
        if (event.target instanceof Element && event.target.closest('[role="radio"]')) {
          event.preventDefault()
          textarea.current?.focus()
        }
      }}>
        <span className="ds-flash-title"><Feather size={17} />闪念速记</span>
        <Segments label="保存位置" options={captureTargets} value={target} onChange={choose} disabled={locked} />
        <button type="button" className="ds-escape" aria-label="关闭速记" disabled={saving} onClick={close}><kbd>esc</kbd></button>
      </header>
      <div className="ds-writing">
        <AnimatePresence initial={false}>
          {target === 'new_page' && <motion.div className="ds-capture-title" initial={{ height: 0, opacity: 0 }}
            animate={{ height: 32, opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={transition}>
            <input type="text" maxLength={1024} value={title} readOnly={locked} aria-label="文档标题"
              placeholder="标题，留空使用首行" onChange={event => setTitle(event.target.value)} />
          </motion.div>}
        </AnimatePresence>
        <textarea data-ds-focus aria-label="速记内容" value={content} ref={textarea} spellCheck={false}
          maxLength={100_000} readOnly={locked} placeholder="记下此刻的想法…"
          onChange={event => editContent(event.target.value, event.target.selectionStart === event.target.value.length &&
            !('isComposing' in event.nativeEvent && event.nativeEvent.isComposing))} />
        {error && <div role="alert" className="ds-capture-error">{error}</div>}
      </div>
      <footer>
        <div className="ds-tag-field" onClick={() => tagInput.current?.focus()}>
          <Hash size={15} />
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
        <button type="button" className="ds-button ds-primary ds-save" disabled={locked || !content.trim()}
          onClick={() => void submit()} aria-keyshortcuts={isMac ? 'Meta+Enter' : 'Control+Enter'}>
          {saving ? '保存中' : '保存'}<kbd>{isMac ? '⌘↵' : 'Ctrl ↵'}</kbd>
        </button>
      </footer>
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
