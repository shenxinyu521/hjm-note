import type { AgentProposalAction } from '../../../../../shared/contracts/agent'
import {
  extractNodeText, initialRichDoc, markdownToRichDoc, type ProseMirrorNode, type RichBlockDoc
} from '../../../../../shared/contracts/editor'
import { scanKnowledgeText } from '../../../../../shared/contracts/knowledge'
import { richDocToMarkdown } from '../../../../../shared/contracts/portability'
import { uuidv7 } from '../../../../../shared/ids'
import type { DocumentDetail } from '../../../../../shared/types'

type Edit = Extract<AgentProposalAction, { kind: 'edit_document' }>
type Location = Pick<Edit, 'editMode' | 'targetBlockId' | 'sectionHeading'>

function inline(node: ProseMirrorNode): ProseMirrorNode[] {
  if (node.type !== 'text' || !node.text || node.marks?.some(mark => ['link', 'code'].includes(mark.type))) {
    return [node]
  }
  const content: ProseMirrorNode[] = []
  function prose(source: string) {
    let start = 0
    for (const match of source.matchAll(/(?<![\p{L}\p{N}_\\])(_{1,2})([^_\n]+)\1(?![\p{L}\p{N}_])/gu)) {
      if (match.index > start) content.push({ ...node, text: source.slice(start, match.index) })
      const mark = { type: match[1] === '__' ? 'bold' : 'italic' }
      content.push({ ...node, text: match[2]!, marks: [...(node.marks ?? []), mark] })
      start = match.index + match[0].length
    }
    if (start < source.length) content.push({ ...node, text: source.slice(start) })
  }
  let start = 0
  for (const { link, from, to } of scanKnowledgeText(node.text)) {
    if (link?.kind !== 'wikilink') continue
    prose(node.text.slice(start, from))
    content.push({ type: 'wikiLink', attrs: { targetTitle: link.targetTitle, alias: link.alias ?? null } })
    start = to
  }
  prose(node.text.slice(start))
  return content
}

function enrich(node: ProseMirrorNode): ProseMirrorNode {
  if (!node.content || node.type === 'codeBlock' || node.type === 'mermaidBlock') return node
  if (node.type === 'paragraph' && node.attrs?.blockId && node.content.length === 1 &&
    !node.content[0]?.marks?.length && /^_{3,}$/.test(node.content[0]?.text ?? '')) {
    return { type: 'horizontalRule', attrs: node.attrs }
  }
  // The editor tokenizer splits wiki tokens from adjacent text. Rejoin unmarked runs
  // so an escape or embed prefix still participates in the knowledge parser.
  const children: ProseMirrorNode[] = []
  for (const child of node.content) {
    const last = children.at(-1)
    if (last?.type === 'text' && !last.marks && child.type === 'text' && !child.marks) {
      last.text += child.text ?? ''
    } else children.push(enrich(child))
  }
  return { ...node, content: children.flatMap(inline) }
}

/** Use the same list nesting, task, fence, table and inline mark grammar as the editor. */
export function markdownToRich(markdown: string, lineIds?: readonly string[]): RichBlockDoc {
  const parsed = markdownToRichDoc(markdown, lineIds)
  return { type: 'doc', content: parsed.content!.map(enrich) }
}

export function documentNodes(doc: DocumentDetail) {
  return initialRichDoc(doc.content, doc.plainText, doc.blocks.filter(b => !b.parentBlockId).map(b => b.id)).content ?? []
}

function sectionEnd(nodes: ProseMirrorNode[], heading?: string | null) {
  const label = heading?.replace(/^#{1,6}\s+/, '').trim()
  if (!label) return nodes.length
  const at = nodes.findIndex(node => node.type === 'heading' && extractNodeText(node).trim() === label)
  if (at < 0) return nodes.length
  const level = Number(nodes[at]!.attrs?.level ?? 1)
  const next = nodes.findIndex((n, i) => i > at && n.type === 'heading' && Number(n.attrs?.level ?? 1) <= level)
  return next < 0 ? nodes.length : next
}

function editRange(doc: DocumentDetail, location: Location) {
  const { editMode, targetBlockId, sectionHeading } = location
  const beforeMarkdown = richDocToMarkdown(doc.content, doc.plainText)
  if (editMode === 'replace_full') {
    return { beforeMarkdown, prefix: '', suffix: '', build: (markdown: string) => markdownToRich(markdown) }
  }
  const nodes = documentNodes(doc)
  const replace = editMode === 'replace_block'
  const at = replace ? nodes.findIndex(n => n.attrs?.blockId === targetBlockId) : sectionEnd(nodes, sectionHeading)
  const blocks = doc.blocks.filter(b => !b.parentBlockId)
  const index = replace ? blocks.findIndex(b => b.id === targetBlockId) : blocks.length
  if (replace && index < 0) throw new Error('目标块不存在或不属于该文档，请用 read_document 核实 targetBlockId')

  // Legacy vaults store one ID per Markdown line, including lines inside lists and code.
  if (doc.content.content.some(n => n.text !== undefined)) {
    const lines = beforeMarkdown.split('\n')
    const start = replace ? index : at === nodes.length ? lines.length :
      blocks.findIndex(b => b.id === nodes[at]!.attrs?.blockId)
    if (lines.length !== blocks.length || start < 0) throw new Error('文档内容块不完整，请刷新后重试')
    const end = start + Number(replace)
    const prefix = start && beforeMarkdown ? lines.slice(0, start).join('\n') + '\n' : ''
    const suffix = end < lines.length ? '\n' + lines.slice(end).join('\n') : ''
    return {
      beforeMarkdown, prefix, suffix,
      build(fragment: string) {
        const ids = blocks.map(b => b.id)
        const added = fragment.split('\n').map((_, i) => i === 0 && replace ? ids[index]! : uuidv7())
        const lineIds = [...(prefix ? ids.slice(0, start) : []), ...added, ...ids.slice(end)]
        return markdownToRich(prefix + fragment + suffix, lineIds)
      }
    }
  }

  if (at < 0) throw new Error('目标块已失效，请重新读取文档')
  const before = nodes.slice(0, at)
  const after = nodes.slice(at + Number(replace))
  // NUL is forbidden in editor text. Render a sentinel through the real serializer to
  // recover the exact boundaries (including blank lines) after a checkpoint round trip.
  const marker = { type: 'paragraph', content: [{ type: 'text', text: '\0' }] }
  const rendered = richDocToMarkdown({ type: 'doc', content: [...before, marker, ...after] }, '')
  const [prefix, suffix] = rendered.split('\0')
  if (prefix === undefined || suffix === undefined) throw new Error('无法确定目标块位置')
  return {
    beforeMarkdown, prefix, suffix,
    build(fragment: string): RichBlockDoc {
      const added = markdownToRich(fragment).content!
      if (replace) added[0]!.attrs = { ...added[0]!.attrs, blockId: targetBlockId }
      return { type: 'doc', content: [...before, ...added, ...after] }
    }
  }
}

export function previewEdit(doc: DocumentDetail, location: Location, markdown: string) {
  const { beforeMarkdown, prefix, suffix } = editRange(doc, location)
  const afterMarkdown = prefix + markdown.replace(/\r\n?/g, '\n') + suffix
  return { beforeMarkdown, afterMarkdown }
}

export function applyEdit(doc: DocumentDetail, edit: Edit) {
  const { beforeMarkdown, prefix, suffix, build } = editRange(doc, edit)
  const { afterMarkdown } = edit
  if (beforeMarkdown !== edit.beforeMarkdown || !afterMarkdown.startsWith(prefix) ||
    !afterMarkdown.endsWith(suffix) || afterMarkdown.length < prefix.length + suffix.length) {
    throw new Error('文档已变化或超出获批编辑范围，请重新读取并生成提案')
  }
  return build(afterMarkdown.slice(prefix.length, afterMarkdown.length - suffix.length))
}
