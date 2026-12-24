import {
  isRecord, richTextRuns, scanKnowledgeText, titleKey, type ParsedLink, type RichRun
} from '../../../shared/contracts/knowledge'
import { wordCount } from '../../../shared/text'
import type { Connection } from '../../db/connection'

interface StoredBlock { id: string; text: string; json: string }
interface Section {
  block?: StoredBlock
  node?: unknown
  runs: RichRun[]
}
interface Source {
  id: string
  text: string
  content: unknown
  sections: Section[]
  blocks: StoredBlock[]
}

export function decode(json: string): unknown {
  try { return JSON.parse(json) } catch { return null }
}

function isRichBlock(node: unknown) {
  return isRecord(node) && (Array.isArray(node.content) || isRecord(node.attrs) ||
    (node.type !== 'paragraph' && node.type !== 'heading'))
}

// M0 stores a Markdown line and a simplified JSON mirror. W2 stores a tree per
// stable top-level block. Read only one representation of each occurrence.
export function readSource(db: Connection, id: string): Source | undefined {
  const row = db.get<{ json: string; text: string }>(`SELECT content_json AS json, plain_text AS text
    FROM documents WHERE id=? AND deleted_at IS NULL`, id)
  if (!row) return
  const blocks = db.all<StoredBlock>(`SELECT id, plain_text AS text, content_json AS json FROM blocks
    WHERE doc_id=? AND deleted_at IS NULL ORDER BY rank`, id)
  const content = decode(row.json)
  const nodes: unknown[] = isRecord(content) && Array.isArray(content.content) ? content.content : []
  const sections: Section[] = []
  if (nodes.some(isRichBlock)) {
    const active = new Map(blocks.map(block => [block.id, block]))
    for (const [i, node] of nodes.entries()) {
      const attrs = isRecord(node) && isRecord(node.attrs) ? node.attrs : {}
      const block = typeof attrs.blockId === 'string' ? active.get(attrs.blockId) : blocks[i]
      if (!block && typeof attrs.blockId === 'string' && db.get(
        'SELECT 1 FROM blocks WHERE id=? AND doc_id=? AND deleted_at IS NOT NULL', attrs.blockId, id)) continue
      const runs = richTextRuns(node)
      sections.push({ block, node, runs })
    }
  } else if (blocks.some(block => isRichBlock(decode(block.json)))) {
    for (const [i, block] of blocks.entries()) {
      const node = decode(block.json)
      nodes[i] = node
      sections.push({ block, node, runs: richTextRuns(node) })
    }
  } else {
    // Scan the whole Markdown document once, so fenced code can span multiple blocks.
    const text = blocks.length ? blocks.map(block => block.text).join('\n') : row.text
    sections.push({ runs: [{ text }] })
  }
  return { id, text: row.text, content, sections, blocks }
}

function lineAt(text: string, index: number) {
  return text.slice(0, index).split('\n').length - 1
}

export function* outgoing(source: Source) {
  for (const { block, runs, node } of source.sections) {
    for (const run of runs) {
      if (run.literal) continue
      if (run.link) {
        yield { link: run.link, sourceId: block?.id ?? null, targetId: run.targetDocId }
        continue
      }
      let line = 0
      let newline = run.text.indexOf('\n')
      for (const span of scanKnowledgeText(run.text)) {
        if (!span.link) continue
        while (newline !== -1 && newline < span.from) {
          line++
          newline = run.text.indexOf('\n', newline + 1)
        }
        yield { link: span.link, sourceId: (node ? block : source.blocks[line])?.id ?? null }
      }
    }
  }
}

function clean(text: string) {
  return text.replace(/^(?:#{1,6}|[-*])\s+/gm, '')
    .replace(/!?\[\[([^\]\n|]+)(?:\|([^\]\n]+))?\]\]/g, (_raw, title: string, alias?: string) => alias || title)
    .replace(/!?\(\([a-f\d-]{36}\)\)/gi, '块引用')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/(\*\*|`)(.*?)\1/g, '$2')
    .replace(/\s+/gu, ' ')
}

function context(text: string, start: number, end: number, label: string, match = label) {
  const before = clean(text.slice(text.lastIndexOf('\n', start - 1) + 1, start)).trimStart()
  const next = text.indexOf('\n', end)
  const after = clean(text.slice(end, next === -1 ? undefined : next)).trimEnd()
  const left = Array.from(before)
  const right = Array.from(after)
  const prefix = (left.length > 40 ? '…' : '') + left.slice(-40).join('')
  const snippet = prefix + label + right.slice(0, 68).join('') + (right.length > 68 ? '…' : '')
  const matchStart = prefix.length + Math.max(0, label.lastIndexOf(match))
  return snippet.toLowerCase().indexOf(match.toLowerCase()) === matchStart ? { snippet } : { snippet, matchStart }
}

export function backlinkContext(text: string, json: string | null, kind: ParsedLink['kind'],
  title: string, docId: string, blockId: string | null) {
  const matches = (link: ParsedLink, targetId?: string) => link.kind === kind && (blockId
    ? link.targetBlockId === blockId : targetId === docId || link.targetTitle === docId ||
      titleKey(link.targetTitle ?? '') === titleKey(title))
  const label = title || (blockId ? '块引用' : '未命名文档')
  const display = (alias?: string) => alias && alias !== label ? alias + '（' + label + '）' : label
  for (const span of scanKnowledgeText(text)) {
    if (span.link && matches(span.link)) return context(text, span.from, span.to, display(span.link.alias), label)
  }
  if (json) {
    const runs = richTextRuns(decode(json))
    let start = 0
    for (const run of runs) {
      if (run.link && matches(run.link, run.targetDocId)) {
        return context(runs.map(part => part.text).join(''), start, start + run.text.length, display(run.link.alias), label)
      }
      start += run.text.length
    }
  }
  const index = text.indexOf(label)
  return index < 0 ? context(text, 0, 0, label + (text ? ' · ' : '')) : context(text, index, index + label.length, label)
}

export function mentionPattern(title: string) {
  if (Array.from(title).length < 2 || /[\[\]|\r\n]/.test(title)) return
  return new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
}

interface Mention {
  section: Section
  run: RichRun
  start: number
  matchText: string
  blockId: string | null
  snippet: string
  matchStart?: number
}

// Only the first convertible occurrence per page is actionable by the IPC contract.
export function firstMention(source: Source, pattern: RegExp): Mention | undefined {
  for (const section of source.sections) {
    for (const run of section.runs) {
      if (run.link || run.literal) continue
      const spans = scanKnowledgeText(run.text)
      let cursor = 0
      for (const match of run.text.matchAll(pattern)) {
        const start = match.index
        const end = start + match[0].length
        while (spans[cursor] && spans[cursor]!.to <= start) cursor++
        if (spans[cursor] && spans[cursor]!.from < end) continue
        const block = section.node ? section.block : source.blocks[lineAt(run.text, start)]
        return { section, run, start, matchText: match[0], blockId: block?.id ?? null,
          ...context(run.text, start, end, match[0]) }
      }
    }
  }
}

function replaceAt(text: string, start: number, length: number, replacement: string) {
  return text.slice(0, start) + replacement + text.slice(start + length)
}

// Preserve arbitrary editor nodes, marks, block IDs and ranks. DocumentRepo.update
// reconciles Markdown lines and would flatten a TipTap document.
export function writeRichMention(db: Connection, source: Source, mention: Mention, title: string, opener: string) {
  const { run, start, matchText, section } = mention
  if (!run.leaves || !section.block || !isRecord(source.content) || !Array.isArray(source.content.content)) return false
  const block = section.block
  const blockOffset = source.blocks.slice(0, source.blocks.indexOf(block)).reduce((n, item) => n + item.text.length + 1, 0)
  const blockStart = source.text.startsWith(block.text, blockOffset) ? blockOffset
    : source.text.indexOf(block.text) === source.text.lastIndexOf(block.text) ? source.text.indexOf(block.text) : -1
  let offset = 0
  for (const part of section.runs) {
    if (part === run) break
    const i = block.text.indexOf(part.text, offset)
    if (i >= 0) offset = i + part.text.length
  }
  const runStart = block.text.indexOf(run.text, offset)
  if (blockStart < 0 || runStart < 0) return false
  const replacement = opener + title + ']]'
  const text = replaceAt(source.text, blockStart + runStart + start, matchText.length, replacement)
  const blockText = replaceAt(block.text, runStart + start, matchText.length, replacement)
  let position = 0
  for (const leaf of run.leaves) {
    const end = position + leaf.text.length
    // Keep the original mark boundaries, with canonical title casing in every mirror.
    const from = Math.max(position, start)
    const to = Math.min(end, start + matchText.length)
    if (to > from) {
      const part = (from === start ? opener : '') + title.slice(from - start, to - start) +
        (to === start + matchText.length ? ']]' : '')
      leaf.text = replaceAt(leaf.text, from - position, to - from, part)
    }
    position = end
  }
  const now = Date.now()
  db.run(`UPDATE blocks SET content_json=?, plain_text=?, revision=revision+1, updated_at=?
    WHERE id=? AND doc_id=? AND deleted_at IS NULL`, JSON.stringify(section.node), blockText, now, block.id, source.id)
  db.run(`UPDATE documents SET content_json=?, plain_text=?, word_count=?, revision=revision+1, updated_at=?
    WHERE id=? AND deleted_at IS NULL`, JSON.stringify(source.content), text, wordCount(text), now, source.id)
  for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
    db.run(`INSERT OR REPLACE INTO ${table}(rowid, doc_id, title, plain_text)
      SELECT search_rowid, id, title, plain_text FROM documents WHERE id=?`, source.id)
  }
  return true
}
