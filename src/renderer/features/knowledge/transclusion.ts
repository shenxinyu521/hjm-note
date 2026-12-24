import {
  isRecord, richTextRuns, scanKnowledgeText, type ParsedLink, type TransclusionPayload
} from '../../../shared/contracts/knowledge'
import { pageResolver, resolveTarget, type KnowledgeClient, type Target } from './client'

export interface ExcerptPart {
  text: string
  marks: string[]
}
export interface ExcerptLine {
  type: string
  text: string
  parts?: ExcerptPart[]
  embedded?: Target
}
export interface Excerpt {
  payload?: TransclusionPayload
  lines: ExcerptLine[]
  state: 'ready' | 'cycle' | 'missing' | 'limit'
}

function embed(link: ParsedLink, targetDocId?: string): Target | undefined {
  if (link.kind === 'embed_block') return { blockId: link.targetBlockId }
  if (link.kind === 'embed_doc') return { docId: targetDocId, title: link.targetTitle }
}

// Render only text and known editorial marks. Never import source HTML or its event handlers.
const marks = new Set(['bold', 'italic', 'strike', 'underline', 'highlight', 'code', 'link'])
function safeMarks(leaf: unknown) {
  if (!isRecord(leaf) || !Array.isArray(leaf.marks)) return []
  return leaf.marks.flatMap(mark => isRecord(mark) && typeof mark.type === 'string' && marks.has(mark.type)
    ? [mark.type] : [])
}

const containers = new Set(['doc', 'blockquote', 'callout', 'bulletList', 'orderedList', 'taskList',
  'listItem', 'taskItem', 'table', 'tableRow', 'tableCell', 'tableHeader', 'columns', 'column', 'toggleBlock'])

function linesOf(payload: TransclusionPayload) {
  const lines: ExcerptLine[] = []
  let inFence = false
  function walk(node: unknown, style?: string, depth = 0) {
    if (!isRecord(node) || depth > 128) return
    const type = typeof node.type === 'string' ? node.type : 'paragraph'
    if (containers.has(type) && Array.isArray(node.content)) {
      const inherited = ['bulletList', 'orderedList', 'taskList', 'blockquote'].includes(type) ? type : style
      for (const child of node.content) walk(child, inherited, depth + 1)
      return
    }
    if (typeof node.text === 'string' && /^\s*```/.test(node.text)) {
      inFence = !inFence
      return
    }
    let parts: ExcerptPart[] = []
    function add(text: string, formatting: string[] = []) {
      if (text) parts.push({ text, marks: formatting })
    }
    function flush() {
      const text = parts.map(part => part.text).join('')
      if (text.trim()) lines.push({ type: inFence ? 'codeBlock' : style ?? type, text, parts })
      parts = []
    }
    function appendLink(link: ParsedLink, targetDocId?: string, label?: string) {
      const target = embed(link, targetDocId)
      if (target) {
        flush()
        lines.push({ type: 'embed', embedded: target, text: label || link.targetTitle || '嵌入块' })
      } else add(label || link.alias || link.targetTitle || '块引用', ['link'])
    }
    for (const run of richTextRuns(node)) {
      if (run.link) {
        appendLink(run.link, run.targetDocId, run.text)
        continue
      }
      const tokens = inFence || run.literal ? [] : scanKnowledgeText(run.text).filter(span => span.link)
      if (!tokens.length && run.leaves) {
        for (const leaf of run.leaves) add(leaf.text, safeMarks(leaf))
      } else {
        let offset = 0
        for (const span of tokens) {
          add(run.text.slice(offset, span.from))
          appendLink(span.link!)
          offset = span.to
        }
        add(run.text.slice(offset))
      }
    }
    flush()
  }
  walk(payload.contentJson)
  if (!lines.length && payload.plainText) walk({ type: 'paragraph', text: payload.plainText })
  return lines
}

// Paths, not a global visited set: two siblings may legitimately embed the same block.
// Different blocks in the current document are also legal. Stop at actual back-edges.
export async function loadExcerpt(client: KnowledgeClient, target: Target, source: Target): Promise<Excerpt> {
  const find = pageResolver(client)
  const cache = new Map<string, Promise<TransclusionPayload | undefined>>()
  const path = new Set<string>()
  if (source.docId) path.add('d:' + source.docId)
  if (source.blockId) path.add('b:' + source.blockId)
  let remaining = 32
  async function visit(input: Target, depth: number): Promise<Excerpt> {
    const docId = !input.blockId && !input.docId && input.title ? (await find(input.title))?.id : input.docId
    const key = input.blockId ? 'b:' + input.blockId : 'd:' + docId
    if (path.has(key)) return { state: 'cycle', lines: [] }
    if (depth > 8 || --remaining < 0) return { state: 'limit', lines: [] }
    if (!cache.has(key)) cache.set(key, resolveTarget(client, { docId, blockId: input.blockId }, find))
    const payload = await cache.get(key)
    if (!payload?.found) return { state: 'missing', lines: [] }
    const lines = linesOf(payload)
    path.add(key)
    for (const line of lines) {
      if (!line.embedded) continue
      const child = await visit(line.embedded, depth + 1)
      if (child.state === 'cycle' || child.state === 'limit') {
        path.delete(key)
        return { state: child.state, lines: [], payload }
      }
      line.text = child.lines[0]?.text || child.payload?.docTitle || '来源已移除'
    }
    path.delete(key)
    return { state: 'ready', lines: lines.slice(0, 4), payload }
  }
  return visit(target, 0)
}
