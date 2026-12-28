import { Children, memo, useState, type ComponentProps, type ReactNode } from 'react'
import { ArrowUpRight, BookOpen, CalendarDays, Check, FileText, type LucideIcon } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { VaultCitation } from '../../../../shared/contracts/ai'
import { displayTitle } from '../../../../shared/text'
import { SPRING_SNAPPY } from '../../../motion'
import './ai-assistant.css'

export type OpenCitation = (docId: string, blockId: string | null) => void
export type SaveDocument = (title: string, markdown: string) => void | Promise<void>

export interface CitationRendererProps {
  text: string
  citations: VaultCitation[]
  onOpenCitation: OpenCitation
  streaming?: boolean
}

export interface VaultAnswer {
  requestId: string
  citations: VaultCitation[]
  text: string
  status: 'streaming' | 'done' | 'aborted' | 'error'
  error?: string
}

export function AssistantButton({ children, ...props }: ComponentProps<typeof motion.button>) {
  const reduced = useReducedMotion()
  return <motion.button type="button" whileTap={reduced || props.disabled ? undefined : { scale: .97 }}
    transition={reduced ? { duration: 0 } : SPRING_SNAPPY} {...props}>
    {Array.isArray(children) ? Children.toArray(children) : children}
  </motion.button>
}

export function SaveAction({ label, success, icon: Icon, save }: {
  label: string; success: string; icon: LucideIcon; save: () => void | Promise<void>
}) {
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState('')
  async function submit() {
    setError('')
    setState('saving')
    try {
      await save()
      setState('saved')
    } catch (cause) {
      setState('idle')
      setError(cause instanceof Error ? cause.message : '保存失败，请重试')
    }
  }
  return <div className="va-save">
    <AssistantButton className="va-button" data-saved={state === 'saved'} disabled={state !== 'idle'}
      onClick={() => void submit()}>
      {state === 'saved' ? <Check size={14} /> : <Icon size={14} />}
      {state === 'saving' ? '正在保存…' : state === 'saved' ? success : label}
    </AssistantButton>
    {error && <p className="va-error" role="alert">{error}</p>}
  </div>
}

function SourceLink({ source, open, card = false }: { source: VaultCitation; open: OpenCitation; card?: boolean }) {
  const reduced = useReducedMotion()
  const title = displayTitle(source.title)
  const Icon = source.icon === 'calendar' ? CalendarDays : FileText
  return <AssistantButton className={card ? 'va-source' : 'va-cite'}
    aria-label={`来源 ${source.index}，打开${title}${source.blockId ? '的原文块' : ''}`}
    title={title + (source.snippet ? '\n' + source.snippet.slice(0, 240) : '')}
    whileHover={reduced ? undefined : { y: -1 }} onClick={() => open(source.docId, source.blockId)}>
    <sup>{source.index}</sup>
    {card ? <span className="va-source-body">
      <span className="va-row">
        {source.icon && /\p{Extended_Pictographic}/u.test(source.icon) ? source.icon : <Icon size={13} />}
        <strong className="va-clip">{title}</strong>
      </span>
      {source.snippet && <span className="va-excerpt">{source.snippet}</span>}
    </span> : <span className="va-wiki">[[<span className="va-clip">{title}</span>]]</span>}
    <ArrowUpRight size={card ? 14 : 11} aria-hidden />
  </AssistantButton>
}

// Keep code, escaped markers, existing wiki links and Markdown link labels literal.
// A partial marker cannot become a button before both its closing bracket and source arrive.
const inlineToken = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\\\[\d+\]|\[\[[^\]\n]*\]\]|\[[^\[\]\n]*\]\([^\n)]*\)|(?<![\\[])\[([1-9]\d*)\](?![\](])/gu

function wikiTarget(source: VaultCitation, citations: VaultCitation[]) {
  const title = source.title.trim()
  if (!title || /[\[\]|\r\n]/u.test(title)) return '[[' + source.docId + ']]'
  const duplicate = citations.some(other => other.docId !== source.docId && other.title.trim() === title)
  return '[[' + (duplicate ? source.docId + '|' : '') + title + ']]'
}

export function citationMarkdown(text: string, citations: VaultCitation[]) {
  return text.replace(inlineToken, (raw: string, number?: string) => {
    const source = number && citations.find(item => item.index === Number(number))
    return source ? wikiTarget(source, citations) : raw
  })
}

function formatted(value: string) {
  return value.split(/(\*\*[^*\n]+\*\*)/gu).map((part, i) => i % 2
    ? <strong key={i}>{part.slice(2, -2)}</strong> : part)
}

function inline(value: string, sources: Map<number, VaultCitation>, open: OpenCitation) {
  const nodes: ReactNode[] = []
  let cursor = 0
  for (const token of value.matchAll(inlineToken)) {
    if (cursor < token.index) nodes.push(formatted(value.slice(cursor, token.index)))
    const source = sources.get(Number(token[1]))
    if (source) nodes.push(<SourceLink key={token.index} source={source} open={open} />)
    else if (token[0].startsWith('`')) nodes.push(<code key={token.index}>{token[0].slice(1, -1)}</code>)
    else nodes.push(token[0])
    cursor = token.index + token[0].length
  }
  nodes.push(formatted(value.slice(cursor)))
  return nodes
}

function prose(text: string, citations: VaultCitation[], open: OpenCitation) {
  const sources = new Map(citations.map(item => [item.index, item]))
  return text.split(/(```[\s\S]*?(?:```|$))/gu).map((part, i) => {
    if (i % 2) return <pre key={i}>{part.replace(/^```[^\n]*\n?|```$/gu, '')}</pre>
    return part.split('\n').map((line, j) => {
      const key = i + '-' + j
      if (!line.trim()) return null
      const heading = /^#{1,6}\s+(.+)/u.exec(line)
      if (heading) return <h4 key={key}>{inline(heading[1]!, sources, open)}</h4>
      const list = /^\s*([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.+)/u.exec(line)
      if (list) return <p key={key} className="va-list-line">
        <span>{list[2] ? list[2] === ' ' ? '☐' : '☑' : /\d/u.test(list[1]!) ? list[1] : '·'}</span>
        <span>{inline(list[3]!, sources, open)}</span>
      </p>
      return <p key={key}>{inline(line, sources, open)}</p>
    })
  })
}

const SourceCards = memo(function SourceCards({ citations, onOpenCitation }: Omit<CitationRendererProps, 'text'>) {
  return <details className="va-sources" open={citations.length <= 3}>
    <summary><BookOpen size={13} />参考来源 <span>{citations.length}</span></summary>
    {citations.map(source => <SourceLink key={source.index} source={source} open={onOpenCitation} card />)}
  </details>
})

export const CitationRenderer = memo(function CitationRenderer({
  text, citations, onOpenCitation, streaming
}: CitationRendererProps) {
  return <div className="va-answer">
    <div className="va-prose" aria-busy={streaming}>
      {prose(text, citations, onOpenCitation)}
      {streaming && <span role="status" className="va-working">{text ? '正在生成' : '正在阅读笔记'}</span>}
    </div>
    {citations.length > 0 && <SourceCards citations={citations} onOpenCitation={onOpenCitation} />}
  </div>
})
