import { useEffect, useId, useMemo, useState } from 'react'
import { posToDOMRect, useEditorState, type Editor } from '@tiptap/react'
import { AllSelection, TextSelection } from '@tiptap/pm/state'
import { Bold, Check, ChevronDown, Code, Highlighter, Italic, Link2, Link2Off, Pilcrow,
  Strikethrough, Underline, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { isExternalEditorLink } from '../markdownPaste'
import { textTones } from '../extensions/ToneExtensions'
import { TonePalette } from './TonePalette'
import { SPRING_SNAPPY } from '../../../motion'
import { panelRequest, runEditorCommand, turnIntoOptions } from '../commands'
import { isComposing, MenuItem, Popover, ToolButton } from './Popover'

const marks = [
  ['bold', Bold, '加粗', '⌘B', 'toggleBold'],
  ['italic', Italic, '斜体', '⇧⌘I', 'toggleItalic'],
  ['underline', Underline, '下划线', '⌘U', 'toggleUnderline'],
  ['strike', Strikethrough, '删除线', '⇧⌘S', 'toggleStrike'],
  ['code', Code, '行内代码', '⇧⌘E', 'toggleCode']
] as const satisfies readonly (readonly [string, LucideIcon, string, string, string])[]

export function TurnIntoMenu({ editor, onDone, wrapOnly, autoFocus }: {
  editor: Editor; onDone: () => void; wrapOnly?: boolean; autoFocus?: boolean
}) {
  const options = wrapOnly ? turnIntoOptions.filter(([key]) => ['quote', 'callout', 'toggle'].includes(key)) : turnIntoOptions
  return <div className="ed-turn">
    <div className="ed-micro">转换为</div>
    {options.map(([key, label, icon, , hint], i) => <MenuItem key={key} label={label} icon={icon}
      autoFocus={autoFocus && i === 0}
      shortcut={hint} onClick={() => { runEditorCommand(editor, key); onDone() }} />)}
  </div>
}

export function SelectionBubbleToolbar({ editor }: { editor: Editor }) {
  const [panel, setPanel] = useState<'turn' | 'highlight' | 'link'>()
  const [link, setLink] = useState('')
  const [dismissed, setDismissed] = useState('')
  const id = useId()
  const reduced = useReducedMotion()
  const selection = useEditorState({ editor, selector: ({ editor }) => {
    const { selection } = editor.state
    if (selection.empty || editor.view.composing || !editor.isEditable) return null
    if (!(selection instanceof TextSelection) && !(selection instanceof AllSelection && editor.state.doc.textContent)) return null
    return {
      from: selection.from, to: selection.to, focused: editor.isFocused,
      active: marks.map(([key]) => editor.isActive(key)),
      link: editor.isActive('link'), tone: editor.getAttributes('textTone').tone as string | undefined,
      highlight: editor.isActive('highlight'), color: editor.getAttributes('highlight').color as string | undefined
    }
  } })
  const key = selection ? selection.from + '-' + selection.to : ''
  const visible = key !== dismissed && !!selection && (selection.focused || !!panel)
  const anchor = useMemo(() => visible && selection ? {
    contextElement: editor.view.dom,
    getBoundingClientRect: () => editor.isDestroyed || selection.to > editor.state.doc.content.size
      ? new DOMRect() : posToDOMRect(editor.view, selection.from, selection.to)
  } : null, [editor, visible, key])

  useEffect(() => {
    setPanel(undefined)
    setDismissed('')
  }, [key])
  useEffect(() => {
    if (!selection) return
    const dom = editor.view.dom
    function focusToolbar(event: KeyboardEvent) {
      if (isComposing(event) || editor.view.composing || !event.altKey || event.key !== 'F10') return
      event.preventDefault()
      event.stopPropagation()
      setDismissed('')
      setPanel('turn')
      requestAnimationFrame(() => document.getElementById(id)?.querySelector('button')?.focus())
    }
    function openPanel(event: Event) {
      if (!(event instanceof CustomEvent) || editor.view.composing) return
      if (event.detail !== 'textTone' && event.detail !== 'editLink') return
      setDismissed('')
      if (event.detail === 'editLink') setLink(editor.getAttributes('link').href ?? '')
      setPanel(event.detail === 'textTone' ? 'highlight' : 'link')
    }
    dom.addEventListener('keydown', focusToolbar, true)
    dom.addEventListener(panelRequest, openPanel)
    return () => {
      dom.removeEventListener('keydown', focusToolbar, true)
      dom.removeEventListener(panelRequest, openPanel)
    }
  }, [editor, selection, id])

  function toggle(next: typeof panel) {
    if (next === 'link') setLink(editor.getAttributes('link').href ?? '')
    setPanel(panel === next ? undefined : next)
  }
  function applyLink() {
    const href = link.trim()
    if (editor.view.composing || (href && !isExternalEditorLink(href))) return
    const chain = editor.chain().focus()
    if (href) chain.setLink({ href }).run()
    else chain.unsetLink().run()
    setPanel(undefined)
  }
  return <Popover anchor={anchor} label="文本格式" className="ed-bubble" placement="top" role="toolbar" id={id}
    focusFirst={panel === 'link' ? 'input' :
      panel === 'highlight' && !selection?.focused ? '.ed-swatch[aria-pressed="true"]' : false}
    onDismiss={() => { setDismissed(key); setPanel(undefined) }}>
    <div className="ed-tools">
      <div className="ed-tool-group">
        <ToolButton label="转换块类型" icon={Pilcrow} aria-expanded={panel === 'turn'} onClick={() => toggle('turn')}>
          <ChevronDown size={12} />
        </ToolButton>
      </div>
      <div className="ed-tool-group">
        {marks.map(([, icon, label, hint, command], i) =>
          <ToolButton label={label} key={command} icon={icon} title={undefined} aria-pressed={selection?.active[i]}
            onClick={() => { editor.chain().focus()[command]().run(); setPanel(undefined) }}>
            <kbd>{hint}</kbd>
          </ToolButton>)}
      </div>
      <div className="ed-tool-group">
        <ToolButton label="文字颜色与高亮" icon={Highlighter} aria-pressed={selection?.highlight || !!selection?.tone}
          aria-expanded={panel === 'highlight'} onClick={() => toggle('highlight')}><kbd>⇧⌘H</kbd></ToolButton>
        <ToolButton label="添加链接" icon={Link2} aria-pressed={selection?.link}
          aria-expanded={panel === 'link'} onClick={() => toggle('link')} />
      </div>
    </div>
    <AnimatePresence initial={false} mode="wait">
      {panel && <motion.div key={panel} className="ed-subpanel" initial={{ opacity: 0, y: reduced ? 0 : 4, scale: reduced ? 1 : .97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
        {panel === 'turn' && <TurnIntoMenu editor={editor} onDone={() => setPanel(undefined)} />}
        {panel === 'highlight' && <>
          <TonePalette kind="text" active={selection?.tone} onPick={tone => {
            if (editor.view.composing) return
            const chain = editor.chain().focus()
            if (tone) chain.setMark('textTone', { tone }).run()
            else chain.unsetMark('textTone').run()
            setPanel(undefined)
          }} />
          <TonePalette kind="highlight" active={textTones.find(tone => selection?.color === 'var(--ed-' + tone + ')') ??
            (selection?.highlight ? 'warn' : undefined)} onPick={tone => {
            if (editor.view.composing) return
            const chain = editor.chain().focus()
            if (tone) chain.setHighlight({ color: 'var(--ed-' + tone + ')' }).run()
            else chain.unsetHighlight().run()
            setPanel(undefined)
          }} />
        </>}
        {panel === 'link' && <>
          <div className="ed-field"><Link2 size={14} />
            <input autoFocus aria-label="链接地址" value={link} placeholder="https:// 或 mailto:"
              spellCheck={false} aria-invalid={!!link && !isExternalEditorLink(link.trim())}
              onFocus={event => event.currentTarget.select()}
              onChange={event => setLink(event.target.value)}
              onKeyDown={event => {
                if (!isComposing(event.nativeEvent) && event.key === 'Enter') {
                  event.preventDefault()
                  applyLink()
                }
              }} />
            {selection?.link && <ToolButton label="移除链接" icon={Link2Off} onClick={() => {
              editor.chain().focus().unsetLink().run()
              setPanel(undefined)
            }} />}
            <ToolButton label="确认链接" disabled={!isExternalEditorLink(link.trim())} icon={Check} onClick={applyLink} />
          </div>
          {link && !isExternalEditorLink(link.trim()) && <div className="ed-error">请输入完整的网址或邮件地址</div>}
        </>}
      </motion.div>}
    </AnimatePresence>
  </Popover>
}
