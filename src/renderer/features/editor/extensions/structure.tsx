import { useEffect, useRef, useState } from 'react'
import { Node, NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { motion, useReducedMotion } from 'motion/react'
import { BookOpen, Check, ChevronRight, CircleAlert, Info, Lightbulb, Minus, NotebookPen, Pin, Plus,
  Sparkles, Star, TriangleAlert } from 'lucide-react'
import { SPRING_SNAPPY } from '../../../motion'
import { isComposing, Popover, ToolButton } from '../components/Popover'
import { revealToggle } from '../navigation'

const icons = { NotebookPen, Info, Lightbulb, TriangleAlert, CircleAlert, Pin, Star, BookOpen, Sparkles, Check }
const tones = [
  ['note', '笔记', 'NotebookPen'], ['info', '信息', 'Info'], ['tip', '技巧', 'Lightbulb'],
  ['warn', '注意', 'TriangleAlert'], ['danger', '警告', 'CircleAlert']
] as const

function Callout({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const [picker, setPicker] = useState<HTMLElement | null>(null)
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const tone = tones.find(item => item[0] === node.attrs.tone) ?? tones[0]
  const Icon = icons[Object.hasOwn(icons, node.attrs.icon) ? node.attrs.icon as keyof typeof icons : tone[2]]
  return <NodeViewWrapper className="ed-card ed-callout" data-tone={tone[0]} data-bg-tone={node.attrs.bgTone}>
    <div contentEditable={false}>
      <ToolButton label="提示块样式" icon={Icon} aria-expanded={!!picker} disabled={!editable}
        onClick={event => setPicker(picker ? null : event.currentTarget)} />
      <Popover anchor={picker} label="提示块样式" className="ed-picker" focusFirst onDismiss={() => setPicker(null)}>
        <div className="ed-micro">图标</div>
        <div className="ed-icon-grid">
          {Object.entries(icons).map(([key, glyph]) => <ToolButton key={key} icon={glyph} label={key}
            aria-pressed={glyph === Icon} onClick={() => { updateAttributes({ icon: key }); setPicker(null) }} />)}
        </div>
        <div className="ed-micro">色调</div>
        {tones.map(([key, label, glyph]) => {
          const Mark = icons[glyph]
          return <button key={key} data-tone={key} className="ed-item" onClick={() => {
            updateAttributes({ tone: key })
            setPicker(null)
          }}>
            <span className="ed-tile"><Mark size={15} /></span>{label}{tone[0] === key && <Check size={14} />}
          </button>
        })}
      </Popover>
    </div>
    <NodeViewContent className="ed-callout-text" />
  </NodeViewWrapper>
}

export const CalloutNode = Node.create({
  name: 'callout', group: 'block', content: 'block+', defining: true,
  addAttributes: () => ({ tone: { default: 'note' }, icon: { default: null } }),
  parseHTML: () => [{ tag: 'aside[data-callout]' }],
  renderHTML: ({ HTMLAttributes }) => ['aside', { ...HTMLAttributes, 'data-callout': '' }, 0],
  addNodeView: () => ReactNodeViewRenderer(Callout)
})

function Toggle({ editor, node, getPos, updateAttributes }: ReactNodeViewProps) {
  const reduced = useReducedMotion()
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const [readingOpen, setReadingOpen] = useState<boolean>()
  const body = useRef<HTMLDivElement>(null)
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    const element = body.current
    const reveal = () => setRevealed(true)
    element?.addEventListener(revealToggle, reveal)
    return () => element?.removeEventListener(revealToggle, reveal)
  }, [])
  const open = revealed || (!editable && readingOpen !== undefined ? readingOpen : !node.attrs.collapsed)
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  function change(value: boolean) {
    setRevealed(false)
    if (!editable) setReadingOpen(value)
    else if (node.attrs.collapsed === value) updateAttributes({ collapsed: !value })
  }
  return <NodeViewWrapper className="ed-card ed-toggle" data-bg-tone={node.attrs.bgTone}>
    <div className="ed-toggle-line" contentEditable={false}>
      <button className="ed-tool" type="button" aria-expanded={open} aria-label={open ? '收起内容' : '展开内容'}
        onClick={() => change(!open)}>
        <motion.span initial={false} animate={{ rotate: open ? 90 : 0 }} transition={transition}>
          <ChevronRight size={16} />
        </motion.span>
      </button>
      {editable ? <input aria-label="折叠标题" value={node.attrs.title} placeholder="折叠标题"
        onChange={event => updateAttributes({ title: event.target.value })}
        onKeyDown={event => {
          event.stopPropagation()
          if (isComposing(event.nativeEvent) || event.key !== 'Enter') return
          event.preventDefault()
          if (!open) change(true)
          const pos = getPos()
          if (pos !== undefined) editor.commands.focus(pos + 2)
        }} /> : <button type="button" onClick={() => change(!open)}>{node.attrs.title || '折叠内容'}</button>}
    </div>
    <motion.div ref={body} initial={false} animate={{ height: open ? 'auto' : 0, opacity: open ? 1 : 0 }}
      transition={transition} inert={!open} aria-hidden={!open} className="ed-toggle-body">
      <NodeViewContent />
    </motion.div>
  </NodeViewWrapper>
}

export const ToggleNode = Node.create({
  name: 'toggleBlock', group: 'block', content: 'block+', defining: true, isolating: true,
  addAttributes: () => ({
    title: { default: '' },
    collapsed: { default: false, parseHTML: el => el.getAttribute('collapsed') === 'true' }
  }),
  parseHTML: () => [{ tag: 'section[data-toggle]' }],
  renderHTML: ({ HTMLAttributes }) => ['section', { ...HTMLAttributes, 'data-toggle': '' }, 0],
  addNodeView: () => ReactNodeViewRenderer(Toggle)
})

export const ColumnNode = Node.create({
  name: 'column', content: 'block+', isolating: true,
  parseHTML: () => [{ tag: 'div[data-column]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', { ...HTMLAttributes, 'data-column': '' }, 0]
})

function Columns({ node, editor, getPos }: ReactNodeViewProps) {
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  function resize(add: boolean) {
    const pos = getPos()
    if (pos === undefined || !editor.isEditable) return
    const { tr, schema } = editor.state
    const end = pos + node.nodeSize - 1
    if (add && node.childCount < 4) {
      tr.insert(end, schema.nodes.column!.createAndFill()!)
    } else if (!add && node.childCount > 2) {
      // Merge the last two columns so removing a track cannot discard its text.
      const last = node.lastChild!
      const prev = node.child(node.childCount - 2)
      const merged = last.childCount === 1 && last.firstChild?.type.name === 'paragraph' && !last.firstChild.content.size
        ? prev : prev.copy(prev.content.append(last.content))
      tr.replaceWith(end - last.nodeSize - prev.nodeSize, end, merged)
    }
    editor.view.dispatch(tr)
  }
  return <NodeViewWrapper className="ed-columns">
    {editable && <div contentEditable={false} className="ed-column-actions ed-reveal">
      <ToolButton label="合并末栏" icon={Minus} disabled={node.childCount <= 2} onClick={() => resize(false)} />
      <ToolButton label="增加一栏" icon={Plus} disabled={node.childCount >= 4} onClick={() => resize(true)} />
    </div>}
    <NodeViewContent />
  </NodeViewWrapper>
}

export const ColumnsNode = Node.create({
  name: 'columns', group: 'block', content: 'column{2,4}', isolating: true,
  parseHTML: () => [{ tag: 'div[data-columns]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', { ...HTMLAttributes, 'data-columns': '' }, 0],
  addNodeView: () => ReactNodeViewRenderer(Columns)
})
