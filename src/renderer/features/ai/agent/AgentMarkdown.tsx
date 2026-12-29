import { Fragment, memo, useMemo, useState, type ReactNode } from 'react'
import { ArrowUpRight, BookOpen, Check, FilePlus2 } from 'lucide-react'
import type { AiTokenUsage, VaultCitation } from '../../../../shared/contracts/ai'
import { extractNodeText, markdownToRichDoc, type ProseMirrorNode } from '../../../../shared/contracts/editor'
import { nextMarkdownFence } from '../../../../shared/contracts/portability'
import { displayTitle } from '../../../../shared/text'
import { errorText } from './AgentSessions'
import type { AgentContextCandidate, OpenCitation } from './types'
import { Button, compactCount, CopyButton, Disclosure } from './ui'

export interface AgentMarkdownProps {
  text: string
  citations?: VaultCitation[]
  documents?: AgentContextCandidate['documents']
  onOpenCitation: OpenCitation
  streaming?: boolean
}

function Source({ title, docId, blockId, snippet, open }: {
  title: string; docId: string; blockId?: string | null; snippet?: string; open: OpenCitation
}) {
  return <Button className="ag-source" title={snippet || title} aria-label={'打开原文 · ' + title}
    onClick={() => open({ docId, blockId: blockId ?? null })}>
    [[<span className="ag-clip">{displayTitle(title)}</span>]]<ArrowUpRight size={11} />
  </Button>
}

// Resolve by explicit ID, then cited title, then an unambiguous local title.
// Only model-provided source metadata may supply a block to navigate to.
function sourcesFor(citations: VaultCitation[], docs: AgentContextCandidate['documents']) {
  const byIndex = new Map(citations.map(item => [item.index, item]))
  const byId = new Map<string, Pick<VaultCitation, 'docId' | 'title'> & Partial<VaultCitation>>()
  const byTitle = new Map<string, string | null>()
  function index(id: string, title: string) {
    const key = title.trim()
    byTitle.set(key, byTitle.has(key) && byTitle.get(key) !== id ? null : id)
  }
  for (const doc of docs) {
    byId.set(doc.id, { docId: doc.id, title: doc.title })
    index(doc.id, doc.title)
  }
  const cited = new Set<string>()
  for (const citation of citations) {
    const key = citation.title.trim()
    if (!cited.has(key)) byTitle.delete(key)
    cited.add(key)
    index(citation.docId, key)
    if (byId.get(citation.docId)?.index === undefined) byId.set(citation.docId, citation)
  }
  return (target: string | undefined, number: string | undefined) => {
    if (number) return byIndex.get(Number(number))
    const name = target?.split('|')[0]?.trim() ?? ''
    return byId.get(name) ?? byId.get(byTitle.get(name) ?? '')
  }
}

const marker = /(?<![\\[])\[\[([^\[\]\n]+)\]\]|(?<![\\[])\[([1-9]\d*)\](?![\](])/gu

/** Convert only numbered citations in prose. Do not change literal code on save. */
export function answerMarkdown(text: string, citations: VaultCitation[]) {
  const resolve = sourcesFor(citations, [])
  const tokens = /(?<![`\\])(`+)(?!`).*?(?<!`)\1(?!`)|(?<![\\[])\[([1-9]\d*)\](?![\](])/gu
  let fence = ''
  return text.split('\n').map(line => {
    const previous = fence
    fence = nextMarkdownFence(line, fence)
    if (previous || fence) return line
    return line.replace(tokens, (raw: string, _ticks?: string, number?: string) => {
      const source = number && resolve(undefined, number)
      if (!source) return raw
      const title = source.title.trim()
      if (!title || /[\[\]|\r\n]/u.test(title)) return '[[' + source.docId + ']]'
      const unique = resolve(title, undefined)?.docId === source.docId
      return '[[' + (unique ? '' : source.docId + '|') + title + ']]'
    })
  }).join('\n')
}

function parseAnswer(text: string) {
  // A partial fenced block must stay literal while the closing fence streams.
  let fence = ''
  for (const line of text.split('\n')) fence = nextMarkdownFence(line, fence)
  return markdownToRichDoc(fence ? text + '\n' + fence : text)
}

export const AgentMarkdown = memo(function AgentMarkdown({
  text, citations = [], documents = [], onOpenCitation, streaming
}: AgentMarkdownProps) {
  const hasLinks = text.includes('[[')
  const resolve = useMemo(() => sourcesFor(citations, hasLinks ? documents : []), [citations, documents, hasLinks])
  const doc = useMemo(() => parseAnswer(text), [text])
  function inline(value: string) {
    const parts: ReactNode[] = []
    let cursor = 0
    for (const match of value.matchAll(marker)) {
      const source = resolve(match[1], match[2])
      if (!source) continue
      parts.push(value.slice(cursor, match.index))
      parts.push(<Source key={match.index} {...source} open={onOpenCitation} />)
      cursor = match.index + match[0].length
    }
    return parts.length ? [...parts, value.slice(cursor)] : value
  }

  function render(node: ProseMirrorNode): ReactNode {
    if (node.type === 'text') {
      const raw = node.text ?? ''
      if (node.marks?.some(mark => mark.type === 'code')) return <code>{raw}</code>
      let content: ReactNode = node.marks?.some(mark => mark.type === 'link') ? raw : inline(raw)
      for (const mark of node.marks ?? []) {
        if (mark.type === 'bold') content = <strong>{content}</strong>
        if (mark.type === 'italic') content = <em>{content}</em>
        if (mark.type === 'strike') content = <del>{content}</del>
      }
      return content
    }
    if (node.type === 'codeBlock' || node.type === 'mermaidBlock') {
      const code = extractNodeText(node)
      const language = node.type === 'mermaidBlock' ? 'mermaid' : String(node.attrs?.language || 'text')
      return <div className="ag-code">
        <div className="ag-row"><span>{language}</span><CopyButton text={code} label="复制代码" /></div>
        <pre tabIndex={0}><code>{code}</code></pre>
      </div>
    }
    const children = node.content?.map((child, i) => <Fragment key={i}>{render(child)}</Fragment>)
    switch (node.type) {
      case 'heading': {
        const Heading = node.attrs?.level === 1 ? 'h2' : node.attrs?.level === 2 ? 'h3' : 'h4'
        return <Heading>{children}</Heading>
      }
      case 'table': return <div className="ag-table" tabIndex={0}>
        <table><thead>{children?.[0]}</thead><tbody>{children?.slice(1)}</tbody></table>
      </div>
      case 'tableRow': return <tr>{children}</tr>
      case 'tableHeader': return <th>{children}</th>
      case 'tableCell': return <td>{children}</td>
      case 'paragraph': return children && <p>{children}</p>
      case 'orderedList': return <ol start={Number(node.attrs?.start ?? 1)}>{children}</ol>
      case 'bulletList': case 'taskList': return <ul>{children}</ul>
      case 'listItem': return <li>{children}</li>
      case 'taskItem': return <li className="ag-task">{node.attrs?.checked ? '☑' : '☐'} {children}</li>
      case 'blockquote': return <blockquote>{children}</blockquote>
      case 'horizontalRule': return <hr />
      default: return children
    }
  }

  return <>
    <div className="ag-prose" aria-busy={streaming}>{render(doc)}</div>
    {!!citations.length && <div className="ag-sources">
      <Disclosure label={<><BookOpen size={13} />参考来源 · {citations.length}</>}>
        {citations.map(item => <div className="ag-source-row" key={item.index}>
          <span>{item.index}</span><Source {...item} open={onOpenCitation} />
          <span className="ag-clip">{item.snippet}</span>
        </div>)}
      </Disclosure>
    </div>}
  </>
})

function formatCost(cost: number, currency?: 'CNY' | 'USD') {
  const symbol = currency === 'USD' ? '$' : '¥'
  if (cost <= 0) return symbol + '0.00'
  if (cost < 0.0001) return '<' + symbol + '0.0001'
  const digits = cost < 0.01 ? 4 : 2
  return symbol + cost.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function ReplyFooter({ text, usage, onSave }: {
  text: string; usage?: AiTokenUsage | null; onSave: () => Promise<boolean>
}) {
  const [expanded, setExpanded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const costText = usage?.cost !== undefined && usage.cost > 0 ? formatCost(usage.cost, usage.currency) : ''
  const detail = usage && '输入 ' + usage.inputTokens +
    (usage.cachedInputTokens ? '（缓存命中 ' + usage.cachedInputTokens + '）' : '') +
    ' · 输出 ' + usage.outputTokens + (costText ? ' · ' + costText : '')
  async function save() {
    setSaving(true)
    setError('')
    try { setSaved(await onSave()) }
    catch (reason) { setError(errorText(reason)) }
    finally { setSaving(false) }
  }
  return <footer className="ag-reply-footer">
    <div className="ag-row ag-wrap">
      {usage && <Button className="ag-usage" aria-expanded={expanded} title={detail || undefined}
        onClick={() => setExpanded(!expanded)}>
        {usage.estimated && '≈ '}{compactCount(usage.totalTokens)} tokens{costText && ' · ' + costText}
      </Button>}
      {text.trim() && <div className="ag-row ag-end ag-reply-tools">
        <CopyButton text={text} label="复制回复" />
        <Button disabled={saving || saved} onClick={() => void save()}>
          {saved ? <Check size={13} /> : <FilePlus2 size={13} />}{saved ? '已保存' : saving ? '保存中…' : '存为新文档'}
        </Button>
      </div>}
    </div>
    {expanded && <div className="ag-meta">{detail}{usage?.estimated && ' · 估算'}</div>}
    {error && <div className="ag-error" role="alert">{error}</div>}
  </footer>
}
