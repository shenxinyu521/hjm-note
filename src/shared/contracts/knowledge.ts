import { z } from 'zod'

export type LinkKind = 'wikilink' | 'block_ref' | 'embed_doc' | 'embed_block'

export interface ParsedLink {
  kind: LinkKind
  raw: string
  targetTitle?: string
  alias?: string
  targetBlockId?: string
  sourceBlockId?: string | null
}

export interface BacklinkItem {
  linkId: string
  kind: LinkKind
  sourceDocId: string
  sourceTitle: string
  sourceIcon: string | null
  sourceBlockId: string | null
  snippet: string
  /** UTF-16 offset when a previous, already-linked occurrence would be ambiguous. */
  matchStart?: number
  updatedAt: number
}

export interface UnlinkedMention {
  sourceDocId: string
  sourceTitle: string
  sourceIcon: string | null
  blockId: string | null
  snippet: string
  /** UTF-16 offset when a previous, already-linked occurrence would be ambiguous. */
  matchStart?: number
  matchText: string
}

export interface BacklinkResult {
  backlinks: BacklinkItem[]
  unlinkedMentions: UnlinkedMention[]
  blockBacklinkCounts: Record<string, number>
}

export interface BlockSearchHit {
  blockId: string
  docId: string
  docTitle: string
  docIcon: string | null
  blockType: string
  plainText: string
}

export interface TransclusionPayload {
  found: boolean
  blockId?: string
  docId: string
  docTitle: string
  docIcon: string | null
  blockType?: string
  contentJson?: unknown
  plainText: string
  backlinkCount: number
}

export interface GraphNode {
  id: string
  kind: 'document' | 'tag'
  label: string
  icon: string | null
  degree: number
  group: string | null
  wordCount: number
}

export interface GraphEdge {
  source: string
  target: string
  kind: LinkKind | 'tag'
}

export interface GraphData {
  nodes: GraphNode[]
  edges: GraphEdge[]
}

export interface GraphQueryOptions {
  centerDocId?: string
  depth?: 1 | 2
  includeTags?: boolean
  includeOrphans?: boolean
  tagId?: string
  search?: string
}

export interface LinkMentionInput {
  sourceDocId: string
  targetDocId: string
  targetTitle: string
}

export interface TransclusionInput { docId?: string; blockId?: string }

export interface KnowledgeIpcContract {
  'knowledge:syncDocumentLinks': (docId: string) => { syncedCount: number }
  'knowledge:getBacklinks': (docId: string) => BacklinkResult
  'knowledge:linkMention': (input: LinkMentionInput) => { updated: boolean }
  'knowledge:searchBlocks': (query: string, limit?: number) => BlockSearchHit[]
  'knowledge:resolveTransclusion': (input: TransclusionInput) => TransclusionPayload
  'knowledge:getGraph': (options?: GraphQueryOptions) => GraphData
}

export type KnowledgeApi = {
  [K in keyof KnowledgeIpcContract as K extends `knowledge:${infer Method}` ? Method : never]:
    (...args: Parameters<KnowledgeIpcContract[K]>) => Promise<ReturnType<KnowledgeIpcContract[K]>>
}

const id = z.uuidv7()
const text = z.string().refine(value => !value.includes('\0'))
const query = text.max(512)
const graphOptions = z.strictObject({
  centerDocId: id.optional(), depth: z.union([z.literal(1), z.literal(2)]).optional(),
  includeTags: z.boolean().optional(), includeOrphans: z.boolean().optional(),
  tagId: id.optional(), search: query.optional()
})
export const knowledgeArgValidators = {
  'knowledge:syncDocumentLinks': z.tuple([id]),
  'knowledge:getBacklinks': z.tuple([id]),
  'knowledge:linkMention': z.tuple([z.strictObject({
    sourceDocId: id, targetDocId: id, targetTitle: text.trim().min(1).max(1024)
  })]),
  'knowledge:searchBlocks': z.tuple([query, z.int().min(1).max(100).optional()]),
  'knowledge:resolveTransclusion': z.tuple([z.strictObject({
    docId: id.optional(), blockId: id.optional()
  }).refine(input => !!(input.docId || input.blockId))]),
  'knowledge:getGraph': z.tuple([graphOptions.optional()])
} satisfies { [K in keyof KnowledgeIpcContract]: z.ZodType<Parameters<KnowledgeIpcContract[K]>> }

export function titleKey(title: string) {
  return title.trim().normalize('NFC').toLowerCase()
}

export interface KnowledgeSpan {
  from: number
  to: number
  // A span without a link is literal code, an escape or an existing Markdown link.
  link?: ParsedLink
}

// Use the same UTF-16 offsets for indexing, replacing a mention and editing in ProseMirror.
// Bound both parts of a wiki token. Never allow a broken opener to consume the next paragraph.
const token = /```[\s\S]*?(?:```|$)|`[^`\r\n]*`|!?\[\[([^\[\]|\r\n]{1,1024})(?:\|([^\[\]|\r\n]{1,1024}))?\]\]|!?\(\([ \t]*([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})[ \t]*\)\)|!?\[[^\[\]\r\n]*\]\([^)\r\n]*\)/gi

export function scanKnowledgeText(text: string): KnowledgeSpan[] {
  const spans: KnowledgeSpan[] = []
  for (const match of text.matchAll(token)) {
    const [raw, title, alias, block] = match
    const from = match.index
    let start = from
    while (start && text[start - 1] === '\\') start--
    const embed = raw.startsWith('!')
    let link: ParsedLink | undefined
    if ((from - start) % 2 === 0) {
      if (block) {
        link = { kind: embed ? 'embed_block' : 'block_ref', raw, targetBlockId: block.toLowerCase() }
      } else if (title?.trim() && (alias === undefined || alias.trim())) {
        link = { kind: embed ? 'embed_doc' : 'wikilink', raw, targetTitle: title.trim() }
        if (alias) link.alias = alias.trim()
      }
    }
    spans.push({ from, to: from + raw.length, link })
  }
  return spans
}

export function parseLinksFromText(text: string): ParsedLink[] {
  return scanKnowledgeText(text).flatMap(span => span.link ?? [])
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function attr(attrs: Record<string, unknown>, ...names: string[]) {
  for (const name of names) {
    const value = attrs[name]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

export interface RichRun {
  text: string
  sourceBlockId?: string
  // Mark-only splits must not break either a wiki token or a mention.
  leaves?: { text: string }[]
  link?: ParsedLink
  targetDocId?: string
  literal?: boolean
}

function structuredRun(type: string, attrs: Record<string, unknown>, parentId?: string): RichRun | undefined {
  const wiki = type === 'wikilink'
  const ref = type === 'blockref' || type === 'blockreference'
  const embed = ['transclusioncard', 'transclusion', 'embeddoc', 'embedblock', 'liveembed'].includes(type)
  if (!wiki && !ref && !embed) return
  const kind = attr(attrs, 'kind', 'targetType')
  const blockTarget = ref || type === 'embedblock' || kind === 'embed_block' || kind === 'block'
  const targetDocId = attr(attrs, 'targetDocId', 'docId', 'pageId') ??
    (blockTarget ? undefined : attr(attrs, 'targetId'))
  const title = attr(attrs, 'targetTitle', 'title', 'docTitle')
  const alias = attr(attrs, 'alias', 'label')
  // A card's blockId is its own stable identity. Legacy cards used it as the target.
  const block = attr(attrs, 'targetBlockId') ?? (blockTarget ||
    (embed && !targetDocId && !title) ? attr(attrs, 'targetId', 'blockId', 'id') : undefined)
  const sourceBlockId = parentId ?? (embed && block !== attrs.blockId ? attr(attrs, 'blockId') : undefined)
  const targetTitle = title ?? targetDocId
  let link: ParsedLink
  if (block) {
    link = { kind: embed ? 'embed_block' : 'block_ref', raw: (embed ? '!' : '') + '((' + block + '))',
      targetBlockId: block }
  } else if (targetTitle && !ref) {
    link = { kind: embed ? 'embed_doc' : 'wikilink', targetTitle,
      raw: (embed ? '!' : '') + '[[' + targetTitle + (alias ? '|' + alias : '') + ']]' }
    if (alias) link.alias = alias
  } else return
  return { text: alias ?? attr(attrs, 'excerpt', 'plainText') ?? title ?? (block ? '块引用' : '页面'),
    link, targetDocId, sourceBlockId }
}

/** Read both M0 paragraphs and nested TipTap content without treating attrs or code as prose. */
export function richTextRuns(doc: unknown): RichRun[] {
  const runs: RichRun[] = []
  function walk(value: unknown, parentId?: string, depth = 0) {
    if (!isRecord(value) || depth > 128) return
    const type = typeof value.type === 'string' ? value.type.toLowerCase().replaceAll('_', '') : ''
    const attrs = isRecord(value.attrs) ? value.attrs : {}
    const atom = structuredRun(type, attrs, parentId)
    if (atom) {
      runs.push(atom)
      return
    }
    const sourceBlockId = parentId ?? attr(attrs, 'blockId') ?? attr(value, 'blockId')
    if (typeof value.text === 'string') {
      runs.push({ text: value.text, sourceBlockId, literal: type === 'codeblock' })
    }
    if (!Array.isArray(value.content)) return
    let current: RichRun | undefined
    for (const child of value.content) {
      if (isRecord(child) && child.type === 'text' && typeof child.text === 'string') {
        const literal = type === 'codeblock' || (Array.isArray(child.marks) &&
          child.marks.some(mark => isRecord(mark) && (mark.type === 'code' || mark.type === 'link')))
        if (!current || current.literal !== literal) {
          current = { text: '', sourceBlockId, leaves: [], literal }
          runs.push(current)
        }
        current.text += child.text
        current.leaves!.push(child as { text: string })
      } else {
        current = undefined
        walk(child, sourceBlockId, depth + 1)
      }
    }
  }
  if (Array.isArray(doc)) walk({ type: 'doc', content: doc })
  else walk(doc)
  return runs
}

export function linksInRun(run: RichRun): ParsedLink[] {
  const links = run.link ? [run.link] : run.literal ? [] : parseLinksFromText(run.text)
  return run.sourceBlockId ? links.map(link => ({ ...link, sourceBlockId: run.sourceBlockId })) : links
}

export function extractLinksFromRichDoc(doc: unknown): ParsedLink[] {
  return typeof doc === 'string' ? parseLinksFromText(doc) : richTextRuns(doc).flatMap(linksInRun)
}
