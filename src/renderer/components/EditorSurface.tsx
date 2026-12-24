import { Fragment, useLayoutEffect, useRef, type MouseEvent } from 'react'
import { ArrowUpRight, Command, FilePlus2, Search, ArrowRightLeft, type LucideIcon } from 'lucide-react'
import type { DocumentDetail } from '../../shared/types'
import { outline, parseLine } from '../../shared/text'
import { useWorkspace } from '../stores/workspaceStore'
import { Kbd } from './common'

const actions = { new: FilePlus2, switcher: ArrowRightLeft, search: Search, palette: Command } satisfies Record<string, LucideIcon>

function Inline({ text }: { text: string }) {
  const docs = useWorkspace(state => state.docs)
  const { open } = useWorkspace.getState()
  return text.split(/(\[\[.+?\]\]|\*\*.+?\*\*|`[^`]+`)/g).map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>
    if (part.startsWith('`')) return <kbd key={i}>{part.slice(1, -1)}</kbd>
    const label = part.slice(2, -2)
    if (part.startsWith('**')) return <strong key={i}>{label}</strong>
    const page = docs.find(item => item.title === label && item.deletedAt === null)
    return page
      ? <button key={i} className="wiki-link" onClick={() => void open(page.id)}>{label}<ArrowUpRight size={13} /></button>
      : <span className="text-secondary" key={i}>{label}</span>
  })
}

function PreviewLine({ line, index }: { line: string; index: number }) {
  const run = useWorkspace(state => state.run)
  const block = parseLine(line)
  if (block.type === 'heading') {
    const Heading = block.level === 1 ? 'h1' : block.level === 2 ? 'h2' : 'h3'
    return <Heading data-line={index} data-heading={index}><Inline text={block.text} /></Heading>
  }
  const action = /^- \[(.+?)\]\(action:(new|switcher|search|palette)\)\s*(.*)$/.exec(line)
  if (action) {
    const id = action[2] as keyof typeof actions
    const Icon = actions[id]
    return <button className="guide-action" data-line={index} onClick={() => run(id)}>
      <Icon size={16} /><strong>{action[1]}</strong><span>{action[3]}</span><Kbd id={id} />
    </button>
  }
  if (line.startsWith('- ')) return <div className="bullet" data-line={index}><Inline text={line.slice(2)} /></div>
  if (!line.trim()) return <div data-line={index} className="blank-line" />
  return <p data-line={index}><Inline text={line} /></p>
}

/** M0's replaceable editing boundary. The persisted source of truth is the lossless Markdown text. */
export function EditorSurface({ page }: { page: DocumentDetail }) {
  const editing = useWorkspace(state => state.editing)
  const jump = useWorkspace(state => state.jump)
  const { patch, flush } = useWorkspace.getState()
  const input = useRef<HTMLTextAreaElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const caret = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (!editing || !input.current) return
    const field = input.current
    if (document.activeElement?.getAttribute('aria-label') === '文档标题') return
    field.focus({ preventScroll: true })
    const offset = caret.current ?? field.value.length
    field.setSelectionRange(offset, offset)
    caret.current = null
  }, [editing, page.id])

  useLayoutEffect(() => {
    if (!jump || !surface.current) return
    const scroller = surface.current.closest('.stage-scroll')
    if (jump.index < 0) scroller?.scrollTo({ top: 0 })
    else if (input.current) {
      const field = input.current
      const offset = field.value.split('\n').slice(0, jump.index).join('\n').length + (jump.index ? 1 : 0)
      field.focus({ preventScroll: true })
      field.setSelectionRange(offset, offset)
      const copy = field.cloneNode(false) as HTMLTextAreaElement
      copy.value = field.value.slice(0, offset) + ' '
      copy.style.cssText = 'position:absolute;visibility:hidden;min-height:0;width:' + field.clientWidth + 'px'
      field.after(copy)
      const height = copy.clientHeight
      copy.remove()
      if (scroller) scroller.scrollTop += field.getBoundingClientRect().top - scroller.getBoundingClientRect().top + height - 52
    } else {
      surface.current.querySelector('[data-line="' + jump.index + '"]')?.scrollIntoView({ block: 'start' })
    }
    useWorkspace.setState({ jump: null })
  }, [jump])

  function startEditing(event: MouseEvent) {
    if (!(event.target instanceof Element) || event.target.closest('button') || window.getSelection()?.toString()) return
    const line = event.target.closest<HTMLElement>('[data-line]')
    if (line) {
      const lines = page.plainText.split('\n')
      const index = Number(line.dataset.line)
      const start = lines.slice(0, index).join('\n').length + (index ? 1 : 0)
      const source = lines[index] ?? ''
      const range = document.caretRangeFromPoint(event.clientX, event.clientY)
      if (range && line.contains(range.startContainer)) {
        const prefix = document.createRange()
        prefix.selectNodeContents(line)
        prefix.setEnd(range.startContainer, range.startOffset)
        caret.current = start + Math.max(0, source.indexOf(line.textContent ?? '')) + prefix.toString().length
      } else caret.current = start + source.length
    }
    useWorkspace.setState({ editing: true })
  }

  return <div className="editor-surface" ref={surface}>
    {editing ? <textarea className="body-input" aria-label="文档正文" ref={input}
      spellCheck={false} placeholder="写下你的想法…  输入 ## 和空格添加小标题" rows={1}
      value={page.plainText} onChange={event => patch(page.id, { plainText: event.currentTarget.value })}
      onBlur={() => void flush()} onSelect={event => {
        const field = event.currentTarget
        const line = field.value.slice(0, field.selectionStart).split('\n').length - 1
        const current = outline(field.value).findLast(heading => heading.index <= line)
        const index = current?.index ?? null
        if (index !== useWorkspace.getState().activeHeading) useWorkspace.setState({ activeHeading: index })
      }} /> :
      <article className="markdown" aria-label="文档正文预览" tabIndex={0}
        onClick={startEditing} onKeyDown={event => {
          if (event.key === 'Enter' && event.target === event.currentTarget) useWorkspace.setState({ editing: true })
        }}>
        {page.plainText ? page.plainText.split('\n').map((line, index) => <PreviewLine key={index} line={line} index={index} />)
          : <p className="text-muted">写下你的想法…</p>}
      </article>}
  </div>
}
