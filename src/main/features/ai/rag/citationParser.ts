import { z } from 'zod'
import type { AiOrganizeSuggestion, VaultCitation } from '../../../../shared/contracts/ai'
import { scanKnowledgeText, titleKey } from '../../../../shared/contracts/knowledge'

export type CitationNode =
  | { type: 'text'; text: string }
  | { type: 'citation'; citation: VaultCitation }

/** Incomplete markers stay literal until the next delta. Ignore code, wiki links and Markdown URLs. */
export function parseCitations(text: string, citations: readonly VaultCitation[]): CitationNode[] {
  const lookup = new Map(citations.map(item => [item.index, item]))
  const spans = scanKnowledgeText(text)
  const nodes: CitationNode[] = []
  let offset = 0
  let span = 0
  for (const match of text.matchAll(/(?<![\\[])\[([1-9]\d*)\](?![\](])/gu)) {
    while (spans[span] && spans[span]!.to <= match.index) span++
    if (spans[span] && spans[span]!.from <= match.index) continue
    const citation = lookup.get(Number(match[1]))
    if (!citation) continue
    if (offset < match.index) nodes.push({ type: 'text', text: text.slice(offset, match.index) })
    nodes.push({ type: 'citation', citation })
    offset = match.index + match[0].length
  }
  if (offset < text.length) nodes.push({ type: 'text', text: text.slice(offset) })
  return nodes
}

const line = z.string().trim().transform(value => value.replace(/[\s\0]+/gu, ' '))
const reason = line.catch('')
const suggestion = z.object({
  summary: line.catch(''),
  suggestedTags: z.array(z.union([line, z.object({ name: line, reason })]).catch('')).catch([]),
  suggestedLinks: z.array(z.union([line, z.object({ docId: line, reason })]).catch('')).catch([]),
  extractedTasks: z.array(line.catch('')).catch([])
})

// Models sometimes wrap JSON in prose or fences. Match balanced objects outside
// strings, so quoted braces, escaped quotes and unrelated trailing prose are safe.
function readSuggestion(raw: string) {
  const source = /```json\s*([\s\S]*?)```/iu.exec(raw)?.[1] ?? raw
  let depth = 0
  let quoted = false
  let start = 0
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted && char === '\\') { i++; continue }
    if (depth && char === '"') quoted = !quoted
    if (quoted) continue
    if (char === '{') {
      if (depth === 0) start = i
      depth++
    }
    if (char !== '}' || !depth) continue
    depth--
    if (depth) continue
    try {
      // Ignore trailing commas only outside quoted strings.
      const json = source.slice(start, i + 1).replace(/"(?:\\.|[^"\\])*"|,(?=\s*[\]}])/gu,
        token => token === ',' ? '' : token)
      const value: unknown = JSON.parse(json)
      if (value && typeof value === 'object' && Object.keys(suggestion.shape).some(key => Object.hasOwn(value, key))) {
        return suggestion.parse(value)
      }
    } catch { /* Try the next complete object. */ }
  }
  return suggestion.parse({})
}

export interface OrganizeCatalog {
  docId: string
  tags: readonly { id: string; name: string }[]
  currentTags: readonly string[]
  candidates: readonly Pick<VaultCitation, 'docId' | 'title' | 'icon'>[]
}

export function parseOrganizeResponse(raw: string, catalog: OrganizeCatalog): AiOrganizeSuggestion {
  const parsed = readSuggestion(raw)
  const result: AiOrganizeSuggestion = {
    docId: catalog.docId, summary: parsed.summary.slice(0, 600),
    suggestedTags: [], suggestedLinks: [], extractedTasks: []
  }
  const tags = new Map(catalog.tags.map(tag => [titleKey(tag.name), tag]))
  const used = new Set(catalog.currentTags.map(titleKey))
  let newTags = 0
  for (const item of parsed.suggestedTags) {
    const name = (typeof item === 'string' ? item : item.name).replace(/^[#＃]+\s*/u, '').trim()
    const key = titleKey(name)
    if (!key || name.length > 100 || used.has(key)) continue
    const tag = tags.get(key)
    if (!tag && newTags >= 2) continue
    if (!tag) newTags++
    used.add(key)
    result.suggestedTags.push({
      name: tag?.name ?? name, existingTagId: tag?.id ?? null,
      reason: typeof item === 'string' ? '' : item.reason.slice(0, 300)
    })
  }

  // Model-supplied titles, icons, tag IDs and the source ID are never authoritative.
  const allowed = new Map(catalog.candidates.map(page => [page.docId, page]))
  for (const item of parsed.suggestedLinks) {
    const id = typeof item === 'string' ? item : item.docId
    const page = allowed.get(id)
    if (!page || id === catalog.docId) continue
    allowed.delete(id)
    result.suggestedLinks.push({
      docId: id, title: page.title, icon: page.icon, reason: typeof item === 'string' ? '' : item.reason.slice(0, 300)
    })
  }

  for (const line of parsed.extractedTasks) {
    const task = line.replace(/^[-*+]\s*/u, '').replace(/^\[ \]\s*/u, '').trim()
    if (!task || /^\[x\]/iu.test(task) || task.length > 500 || result.extractedTasks.includes(task)) continue
    result.extractedTasks.push(task)
  }
  return result
}
