import { z } from 'zod'
import type { DocumentDetail } from '../types'
import { isRecord, richTextRuns } from './knowledge'

export interface SnapshotSummary {
  id: string
  docId: string
  title: string
  reason: 'auto' | 'manual' | 'pre_restore' | 'import'
  wordCount: number
  createdAt: number
}

export interface SnapshotDetail extends SnapshotSummary {
  plainText: string
  content: unknown
  /** Named milestones display their label in the timeline, but restore the original title. */
  documentTitle?: string
}

export interface DiffLine {
  kind: 'equal' | 'add' | 'remove'
  text: string
  oldLine?: number
  newLine?: number
}

export interface DiffResult { lines: DiffLine[]; addedCount: number; removedCount: number }
export interface ImportReport {
  importedDocs: number
  importedDatabases: number
  importedAssets: number
  skippedFiles: number
  warnings: string[]
}
export interface ExportReport { exportedDocs: number; exportedAssets: number; targetDir: string }
export interface ExportedDocument { filePath: string; bytes: number }

const id = z.uuidv7()
const path = z.string().max(4096).refine(value =>
  /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(value) && !value.includes('\0'), '请选择本地路径')
export const createSnapshotSchema = z.strictObject({
  docId: id, reason: z.enum(['auto', 'manual']).optional(),
  label: z.string().trim().max(120).regex(/^[^\u0000-\u001f]*$/).optional()
})
export const importFolderSchema = z.strictObject({
  sourceDir: path, mode: z.enum(['auto', 'obsidian', 'notion']).optional()
})
export const exportVaultSchema = z.strictObject({ targetDir: path })
export const exportDocumentSchema = z.strictObject({
  docId: id, format: z.enum(['markdown', 'html', 'pdf']), targetPath: path
})
export type CreateSnapshotInput = z.infer<typeof createSnapshotSchema>
export type ImportFolderInput = z.infer<typeof importFolderSchema>
export type ExportVaultInput = z.infer<typeof exportVaultSchema>
export type ExportDocumentInput = z.infer<typeof exportDocumentSchema>
export type ExportFormat = ExportDocumentInput['format']
export type ImportMode = NonNullable<ImportFolderInput['mode']>

export interface PortabilityIpcContract {
  'history:list': (docId: string) => SnapshotSummary[]
  'history:get': (snapshotId: string) => SnapshotDetail | null
  'history:create': (input: CreateSnapshotInput) => SnapshotSummary | null
  'history:restore': (snapshotId: string) => DocumentDetail
  'portability:importFolder': (input: ImportFolderInput) => ImportReport
  'portability:exportVaultMarkdown': (input: ExportVaultInput) => ExportReport
  'portability:exportDocument': (input: ExportDocumentInput) => ExportedDocument
}

type ApiGroup<Group extends string> = {
  [K in keyof PortabilityIpcContract as K extends `${Group}:${infer Method}` ? Method : never]:
    (...args: Parameters<PortabilityIpcContract[K]>) => Promise<ReturnType<PortabilityIpcContract[K]>>
}
export type HistoryApi = ApiGroup<'history'>
export type PortabilityApi = ApiGroup<'portability'>
export interface PortabilityBridge { history: HistoryApi; portability: PortabilityApi }

/** Typed preload adapter. Only these seven named operations cross the bridge. */
export function createPortabilityBridge(invoke: <K extends keyof PortabilityIpcContract>(
  channel: K, ...args: Parameters<PortabilityIpcContract[K]>
) => Promise<ReturnType<PortabilityIpcContract[K]>>): PortabilityBridge {
  return {
    history: {
      list: id => invoke('history:list', id),
      get: id => invoke('history:get', id),
      create: input => invoke('history:create', input),
      restore: id => invoke('history:restore', id)
    },
    portability: {
      importFolder: input => invoke('portability:importFolder', input),
      exportVaultMarkdown: input => invoke('portability:exportVaultMarkdown', input),
      exportDocument: input => invoke('portability:exportDocument', input)
    }
  }
}

export const portabilityArgValidators = {
  'history:list': z.tuple([id]),
  'history:get': z.tuple([id]),
  'history:create': z.tuple([createSnapshotSchema]),
  'history:restore': z.tuple([id]),
  'portability:importFolder': z.tuple([importFolderSchema]),
  'portability:exportVaultMarkdown': z.tuple([exportVaultSchema]),
  'portability:exportDocument': z.tuple([exportDocumentSchema])
} satisfies { [K in keyof PortabilityIpcContract]: z.ZodType<Parameters<PortabilityIpcContract[K]>> }

// Unique lines in increasing order make stable anchors for very large edits.
// Backtrack the longest increasing subsequence of matching right-hand positions.
function anchors(a: string[], b: string[], start: number, endA: number, endB: number) {
  function positions(lines: string[], end: number) {
    const found = new Map<string, number>()
    for (let i = start; i < end; i++) {
      const text = lines[i]!
      found.set(text, found.has(text) ? -1 : i)
    }
    return found
  }
  type Match = { left: number; right: number; previous?: Match }
  const rightPositions = positions(b, endB)
  const tails: Match[] = []
  for (const [text, left] of positions(a, endA)) {
    const right = rightPositions.get(text)
    if (left < 0 || right === undefined || right < 0) continue
    let low = 0
    let high = tails.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (tails[mid]!.right < right) low = mid + 1
      else high = mid
    }
    tails[low] = { left, right, previous: tails[low - 1] }
  }
  const matches: Match[] = []
  for (let match = tails.at(-1); match; match = match.previous) matches.push(match)
  return matches.reverse()
}

/** One-based source positions. The LCS budget is shared across all gaps, even on adversarial input. */
export function computeLineDiff(before: string, after: string): DiffResult {
  const split = (s: string) => s ? s.split(/\r\n?|\n/) : []
  const a = split(before)
  const b = split(after)
  const lines: DiffLine[] = []
  let addedCount = 0
  let removedCount = 0
  let i = 0
  let j = 0
  let budget = 2_000_000
  function same() { lines.push({ kind: 'equal', text: a[i]!, oldLine: ++i, newLine: ++j }) }
  function remove() { lines.push({ kind: 'remove', text: a[i]!, oldLine: ++i }); removedCount++ }
  function add() { lines.push({ kind: 'add', text: b[j]!, newLine: ++j }); addedCount++ }
  function commonPrefix(endA: number, endB: number) {
    while (i < endA && j < endB && a[i] === b[j]) same()
  }
  function gap(endA: number, endB: number) {
    commonPrefix(endA, endB)
    let x = endA
    let y = endB
    while (x > i && y > j && a[x - 1] === b[y - 1]) { x--; y-- }
    const width = y - j + 1
    const size = (x - i + 1) * width
    if (i < x && j < y && size <= budget) {
      budget -= size
      const lcs = new Uint32Array(size)
      for (let row = x - 1; row >= i; row--) {
        let index = (row - i) * width + y - j
        for (let col = y - 1; col >= j; col--) {
          index--
          lcs[index] = a[row] === b[col] ? 1 + lcs[index + width + 1]!
            : Math.max(lcs[index + width]!, lcs[index + 1]!)
        }
      }
      let k = 0
      while (i < x && j < y) {
        if (a[i] === b[j]) { same(); k += width + 1 }
        else if (lcs[k + width]! >= lcs[k + 1]!) { remove(); k += width }
        else { add(); k++ }
      }
    } else if (i < x && j < y) {
      // Large gaps can contain no unique anchors at all (for example, a
      // repeated checklist). Pair subsequent occurrences in one linear pass.
      const positions = new Map<string, number[]>()
      for (let col = y - 1; col >= j; col--) {
        const text = b[col]!
        const stack = positions.get(text)
        if (stack) stack.push(col)
        else positions.set(text, [col])
      }
      while (i < x && j < y) {
        const stack = positions.get(a[i]!)
        while (stack?.length && stack.at(-1)! < j) stack.pop()
        const next = stack?.pop()
        if (next === undefined) remove()
        else {
          while (j < next) add()
          same()
        }
      }
    }
    // Any remaining unmatched lines form a replacement.
    while (i < x) remove()
    while (j < y) add()
    while (i < endA) same()
  }
  commonPrefix(a.length, b.length)
  let x = a.length
  let y = b.length
  while (x > i && y > j && a[x - 1] === b[y - 1]) { x--; y-- }
  if (x > i && y > j && (x - i + 1) * (y - j + 1) > budget) {
    for (const match of anchors(a, b, i, x, y)) {
      gap(match.left, match.right)
      same()
    }
  }
  gap(x, y)
  while (i < a.length) same()
  return { lines, addedCount, removedCount }
}

type Attributes = Record<string, string | string[]>

function scalar(value: string) {
  const text = value.trim()
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'")
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      const decoded: unknown = JSON.parse(text)
      if (typeof decoded === 'string') return decoded
    } catch { /* Preserve unknown YAML escape sequences as text. */ }
  }
  return text
}

// Split flow lists and comments outside quoted strings. Never interpret YAML tags,
// aliases or implicit scalar types (a note named "true" is still a string).
function yamlParts(source: string, list: boolean) {
  const values: string[] = []
  let quote = ''
  let started = false
  let start = 0
  let end = source.length
  for (let i = 0; i < end; i++) {
    const c = source[i]!
    if (quote) {
      if (quote === '"' && c === '\\') i++
      else if (quote === "'" && c === "'" && source[i + 1] === "'") i++
      else if (c === quote) quote = ''
    } else if ((c === '"' || c === "'") && !started) quote = c
    else if (c === '#' && (!i || /\s/.test(source[i - 1]!))) { end = i; break }
    else if (list && (c === ',' || c === ']')) {
      if (source.slice(start, i).trim()) values.push(scalar(source.slice(start, i)))
      start = i + 1
      started = false
      if (c === ']') return values
      continue
    }
    if (c.trim()) started = true
  }
  if (!list || source.slice(start, end).trim()) values.push(scalar(source.slice(start, end)))
  return values
}

/** A safe, flat frontmatter subset for Obsidian properties and portable exports. */
export function parseFrontmatter(raw: string): { attributes: Attributes; body: string } {
  const source = raw.replace(/^\uFEFF/, '')
  const attributes: Attributes = Object.create(null)
  const head = /^---[ \t]*(?:\r\n?|\n)/.exec(source)
  if (!head) return { attributes, body: source }
  const rest = source.slice(head[0].length)
  const closing = /^(?:---|\.\.\.)[ \t]*(?:\r\n?|\n|$)/m.exec(rest)
  if (!closing) return { attributes, body: source }
  const lines = rest.slice(0, closing.index).split(/\r\n?|\n/)
  for (let i = 0; i < lines.length; i++) {
    const field = /^([^#\s:][^:]*):[ \t]*(.*)$/.exec(lines[i]!)
    if (!field) continue
    const key = scalar(field[1]!)
    const value = field[2]!.trim()
    if (value.startsWith('[')) attributes[key] = yamlParts(value.slice(1), true)
    else if (!value || value.startsWith('#')) {
      const items: string[] = []
      while (i + 1 < lines.length) {
        const line = lines[i + 1]!
        if (/^\s*(?:#.*)?$/.test(line)) { i++; continue }
        const item = /^\s*-\s+(.*)$/.exec(line)
        if (!item) break
        items.push(yamlParts(item[1]!, false)[0]!)
        i++
      }
      attributes[key] = items.length ? items : ''
    } else if (/^[|>][+-]?$/.test(value)) {
      const parts: string[] = []
      while (/^\s+/.test(lines[i + 1] ?? '')) parts.push(lines[++i]!.trimStart())
      attributes[key] = parts.join(value[0] === '>' ? ' ' : '\n')
    } else attributes[key] = yamlParts(value, false)[0]!
  }
  // Two Markdown rules with prose between them are not a metadata header.
  if (!Object.keys(attributes).length && lines.some(line => line.trim())) {
    return { attributes, body: source }
  }
  return { attributes, body: rest.slice(closing.index + closing[0].length) }
}

/** RFC 4180. Newlines inside quotes are data, including a CRLF pair. */
export function parseCsvTable(csv: string): { headers: string[]; rows: string[][] } {
  const source = csv.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let closed = false
  function finishField() {
    row.push(field)
    field = ''
    closed = false
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quoted) {
      if (c !== '"') field += c
      else if (source[i + 1] === '"') { field += '"'; i++ }
      else { quoted = false; closed = true }
    } else if (c === ',') finishField()
    else if (c === '\r' || c === '\n') {
      finishField()
      rows.push(row)
      row = []
      if (c === '\r' && source[i + 1] === '\n') i++
    } else if (closed) throw new Error('CSV 引号后出现了多余字符')
    else if (c === '"') {
      if (field) throw new Error('CSV 字段含有未转义的引号')
      quoted = true
    } else field += c
  }
  if (quoted) throw new Error('CSV 存在未闭合的引号')
  if (row.length || field || closed) { finishField(); rows.push(row) }
  return { headers: rows.shift() ?? [], rows }
}

function stringValue(value: unknown) { return typeof value === 'string' ? value : '' }
function numberValue(value: unknown, fallback: number) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback
}
export function escapeMarkdownLabel(label: string) { return label.replace(/([\\\[\]])/g, '\\$1').replace(/[\r\n]+/g, ' ') }
function destination(src: string) {
  return src.replace(/[\s()<>"\\]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
}
/** Track a fenced block across lines. A closing fence may be longer, but
 * never shorter, than the opening run and must use the same character. */
export function nextMarkdownFence(line: string, open = '') {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!match) return open
  const ticks = match[1]!
  const info = match[2]!
  if (open) return ticks.startsWith(open) && !info.trim() ? '' : open
  return ticks.startsWith('`') && info.includes('`') ? '' : ticks
}

function fenceFor(text: string, min: number) {
  let width = min
  for (const run of text.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1)
  return '`'.repeat(width)
}

function markedText(node: Record<string, unknown>) {
  let value = stringValue(node.text)
  if (!Array.isArray(node.marks)) return value
  for (const mark of node.marks) {
    if (!isRecord(mark)) continue
    const attrs = isRecord(mark.attrs) ? mark.attrs : {}
    switch (mark.type) {
      case 'bold': value = '**' + value + '**'; break
      case 'italic': value = '*' + value + '*'; break
      case 'strike': value = '~~' + value + '~~'; break
      case 'highlight': value = '==' + value + '=='; break
      case 'underline': value = '<u>' + value + '</u>'; break
      case 'code': {
        const fence = fenceFor(value, 1)
        const pad = value.startsWith('`') || value.endsWith('`') ? ' ' : ''
        value = fence + pad + value + pad + fence
        break
      }
      case 'link': {
        const href = stringValue(attrs.href)
        if (href && !/^(?:javascript|data|vbscript|action):/i.test(href.trim())) {
          value = '[' + escapeMarkdownLabel(value) + '](' + destination(href) + ')'
        }
        break
      }
    }
  }
  return value
}

/** Serialize editor JSON without loading an editor, DOM, Electron or a filesystem. */
export function richDocToMarkdown(doc: unknown, fallbackPlainText: string, assetPathMap?: Map<string, string>,
  pageTarget?: (docId: string) => string | undefined): string {
  function asset(src: string) {
    return assetPathMap?.get(src) ?? assetPathMap?.get(src.replace(/^hjm-asset:\/\//, '')) ?? src
  }
  function remap(source: string) {
    return assetPathMap ? source.replace(/hjm-asset:\/\/[\w-]+/g, asset) : source
  }
  function render(value: unknown, depth: number): string {
    if (!isRecord(value) || depth > 128) return ''
    const attrs = isRecord(value.attrs) ? value.attrs : {}
    const type = stringValue(value.type)
    const children: unknown[] = Array.isArray(value.content) ? value.content : []
    const parts = () => children.map(child => render(child, depth + 1))
    const inline = () => parts().join('') || stringValue(value.text)
    const blocks = () => parts().join('\n')
    switch (type) {
      case 'text': return markedText(value)
      case 'paragraph': return inline()
      case 'hardBreak': return '  \n'
      case 'horizontalRule': return '---'
      case 'heading': return '#'.repeat(Math.min(6, Math.max(1, numberValue(attrs.level ?? value.level, 1)))) + ' ' + inline()
      case 'blockquote': return blocks().replace(/^/gm, '> ')
      case 'callout': {
        const tone = (stringValue(attrs.tone) || stringValue(attrs.kind) || 'note').toUpperCase().replace(/[^\w-]/g, '')
        return '> [!' + tone + ']\n' + blocks().replace(/^/gm, '> ')
      }
      case 'toggleBlock':
      case 'toggle': return '**' + (stringValue(attrs.title) || '折叠内容') + '**\n\n' + blocks()
      case 'columns': return parts().join('\n\n')
      case 'column':
      case 'listItem':
      case 'taskItem': return blocks()
      case 'bulletList':
      case 'orderedList':
      case 'taskList': return children.map((item, index) => {
        const checked = isRecord(item) && isRecord(item.attrs) && item.attrs.checked
        const prefix = type === 'orderedList' ? (numberValue(attrs.start, 1) + index) + '. '
          : type === 'taskList' ? (checked ? '- [x] ' : '- [ ] ') : '- '
        return prefix + render(item, depth + 1).replaceAll('\n', '\n' + ' '.repeat(type === 'taskList' ? 2 : prefix.length))
      }).join('\n')
      case 'codeBlock':
      case 'mermaidBlock': {
        const code = stringValue(attrs.source) || inline()
        const fence = fenceFor(code, 3)
        const language = type === 'mermaidBlock' ? 'mermaid' : stringValue(attrs.language).replace(/[^\w#+.-]/g, '')
        return fence + language + '\n' + code + '\n' + fence
      }
      case 'mathInline': return '$' + (stringValue(attrs.latex) || inline()) + '$'
      case 'mathBlock': return '$$\n' + (stringValue(attrs.latex) || inline()) + '\n$$'
      case 'image':
      case 'imageBlock': {
        const src = stringValue(attrs.src) || (attrs.assetId ? 'hjm-asset://' + stringValue(attrs.assetId) : '')
        const alt = stringValue(attrs.alt) || stringValue(attrs.caption)
        const caption = stringValue(attrs.caption) || stringValue(attrs.title)
        const title = caption && caption !== alt ? ' "' + caption.replace(/[\r\n]+/g, ' ').replace(/(["\\])/g, '\\$1') + '"' : ''
        return src ? '![' + escapeMarkdownLabel(alt) + '](' + destination(asset(src)) + title + ')' : alt
      }
      case 'table': {
        const rows = children.map(child => isRecord(child) && Array.isArray(child.content)
          ? child.content.map(cell => render(cell, depth + 1).replaceAll('|', '\\|').replaceAll('\n', '<br>')) : [])
        const width = rows.reduce((n, row) => Math.max(n, row.length), 0)
        if (!width) return ''
        const line = (row: string[]) => '| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |'
        return [line(rows[0]!), line(Array<string>(width).fill('---')), ...rows.slice(1).map(line)].join('\n')
      }
      case 'wikiLink': case 'wikilink': case 'blockRef': case 'blockReference':
      case 'transclusionCard': case 'transclusion': case 'liveEmbed': case 'embedDoc': case 'embedBlock': {
        const run = richTextRuns(value)[0]
        const link = run?.link
        const target = run?.targetDocId && !link?.targetBlockId ? pageTarget?.(run.targetDocId) : undefined
        if (!target || !link) return link?.raw ?? stringValue(attrs.title)
        return (link.kind === 'embed_doc' ? '!' : '') + '[[' + target + (link.alias ? '|' + link.alias : '') + ']]'
      }
      case 'doc': {
        const items = parts()
        return items.map((item, i) => i === 0 ? item : (item && items[i - 1] ? '\n\n' : '\n') + item).join('')
      }
      default: return blocks() || stringValue(value.text) || stringValue(attrs.label) || stringValue(attrs.title)
    }
  }
  if (!isRecord(doc) || doc.type !== 'doc' || !Array.isArray(doc.content) || !doc.content.length) return remap(fallbackPlainText)
  // Image imports retain the source Markdown as the searchable mirror until
  // the first rich edit. It preserves inline positions, GFM tables and headings
  // deeper than the editor's three levels. Edited image blocks project only
  // their caption/alt text, so subsequent exports serialize the live tree.
  if (fallbackPlainText.includes('](hjm-asset://') && doc.content.some(item =>
    isRecord(item) && item.type === 'imageBlock' && isRecord(item.attrs) &&
    typeof item.attrs.src === 'string' && fallbackPlainText.includes('](' + item.attrs.src))) {
    return remap(fallbackPlainText)
  }
  // Legacy documents are exact Markdown lines (including code fences and blank lines).
  if (doc.content.every(item => isRecord(item) && typeof item.text === 'string' &&
    (item.type === 'paragraph' || item.type === 'heading'))) {
    return remap(fallbackPlainText || doc.content.map(item => render(item, 1)).join('\n'))
  }
  return remap(render(doc, 0) || fallbackPlainText)
}

export interface StandaloneHtmlInput {
  title: string
  markdown: string
  tags: string[]
  updatedAt: number
  theme?: 'warm-paper' | 'crisp-light'
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

// Parse source text only once. No replacement ever receives previously generated HTML.
// Only raster data URIs supplied by the exporter may trigger a resource load.
function inlineHtml(source: string): string {
  // Match long URL runs in one pass. An alternation per character can exhaust
  // the JS regexp stack on an embedded multi-megabyte image.
  const tokens = /`([^`\n]+)`|(!?)\[([^\[\]\\\n]*(?:\\.[^\[\]\\\n]*)*)\]\(((?=[^\s)])[^\s()]*(?:\([^()\n]*\)[^\s()]*)*)(?: "((?:[^"\\]|\\.)*)")?\)|!?\[\[([^\[\]\n]+)\]\]|\*\*([^*\n]+)\*\*|~~([^~\n]+)~~|==([^=\n]+)==|\*([^*\n]+)\*|<u>([^<\n]+)<\/u>/g
  let html = ''
  let cursor = 0
  for (const match of source.matchAll(tokens)) {
    html += escapeHtml(source.slice(cursor, match.index))
    cursor = match.index + match[0].length
    const [, code, image, label, href, caption, wiki, bold, strike, highlight, italic, underline] = match
    if (code) html += '<code>' + escapeHtml(code) + '</code>'
    else if (href) {
      const text = escapeHtml(label?.replace(/\\([\\\[\]])/g, '$1') || (image ? '插图' : '链接'))
      if (image && /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z0-9+/]+={0,2}$/i.test(href)) {
        html += '<img src="' + href + '" alt="' + text + '">'
        if (caption) html += '<small>' + escapeHtml(caption.replace(/\\(["\\])/g, '$1')) + '</small>'
      } else if (!image && /^(?:https?:\/\/|mailto:)[^\u0000-\u0020<>"'\\]+$/i.test(href)) {
        html += '<a rel="noreferrer noopener" href="' + escapeHtml(href) + '">' + text + '</a>'
      } else html += text
    } else if (wiki) html += '<span class="wiki">' + escapeHtml(wiki.split('|').at(-1)!) + '</span>'
    else if (bold) html += '<strong>' + escapeHtml(bold) + '</strong>'
    else if (strike) html += '<del>' + escapeHtml(strike) + '</del>'
    else if (highlight) html += '<mark>' + escapeHtml(highlight) + '</mark>'
    else if (italic) html += '<em>' + escapeHtml(italic) + '</em>'
    else if (underline) html += '<u>' + escapeHtml(underline) + '</u>'
  }
  return html + escapeHtml(source.slice(cursor))
}

function tableCells(line: string) {
  return line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(cell =>
    cell.trim().replaceAll('\\|', '|').split('<br>').map(inlineHtml).join('<br>'))
}

function bodyHtml(markdown: string) {
  const lines = markdown.split(/\r\n?|\n/)
  const result: string[] = []
  const list = /^([ \t]*)([-*+]|\d{1,9}\.)\s+(?:\[([ xX])\]\s+)?(.*)$/
  let i = 0
  function readList(first: RegExpExecArray, depth: number): string {
    const ordered = first[2]!.endsWith('.')
    const tag = ordered ? 'ol' : 'ul'
    const start = ordered ? Number.parseInt(first[2]!, 10) : 1
    const items: string[] = []
    while (i < lines.length) {
      const item = list.exec(lines[i]!)
      if (!item || item[1]!.length < first[1]!.length) break
      if (item[1]!.length > first[1]!.length && depth < 24 && items.length) {
        items[items.length - 1] += readList(item, depth + 1)
        continue
      }
      if (ordered !== item[2]!.endsWith('.')) break
      const task = item[3] === undefined ? '' : item[3] === ' ' ? '☐ ' : '☑ '
      items.push((task ? '<li class="task">' : '<li>') + task + inlineHtml(item[4]!))
      i++
    }
    return '<' + tag + (start !== 1 ? ' start="' + start + '"' : '') + '>' + items.join('</li>') + '</li></' + tag + '>'
  }
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim()) { i++; continue }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    const fence = nextMarkdownFence(line)
    const item = list.exec(line)
    if (fence || line === '$$') {
      const content: string[] = []
      i++
      while (i < lines.length && (fence ? nextMarkdownFence(lines[i]!, fence) : lines[i]!.trimEnd() !== '$$')) {
        content.push(lines[i++]!)
      }
      result.push('<pre><code>' + escapeHtml(content.join('\n')) + '</code></pre>')
    } else if (heading) {
      const level = Math.min(6, heading[1]!.length + 1)
      result.push('<h' + level + '>' + inlineHtml(heading[2]!) + '</h' + level + '>')
    } else if (/^(?:---+|\*\*\*+|___+)\s*$/.test(line)) result.push('<hr>')
    else if (item) { result.push(readList(item, 0)); continue }
    else if (/^>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && lines[i]!.startsWith('>')) quote.push(inlineHtml(lines[i++]!.replace(/^> ?/, '')))
      result.push('<blockquote>' + quote.join('<br>') + '</blockquote>')
      continue
    } else if (line.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
      const head = tableCells(line).map(value => '<th>' + value + '</th>').join('')
      const rows: string[] = []
      i += 2
      while (i < lines.length && lines[i]!.includes('|')) {
        rows.push('<tr>' + tableCells(lines[i++]!).map(value => '<td>' + value + '</td>').join('') + '</tr>')
      }
      result.push('<table><thead><tr>' + head + '</tr></thead><tbody>' + rows.join('') + '</tbody></table>')
      continue
    } else result.push('<p>' + inlineHtml(line) + '</p>')
    i++
  }
  return result.join('\n')
}

const editorialCss = `
:root {
  color-scheme:light; --paper:oklch(0.985 0.006 85); --ink:oklch(0.215 0.012 65);
  --secondary:oklch(0.465 0.012 70); --line:oklch(0.905 0.008 82);
  --accent:oklch(0.555 0.145 45); --tint:oklch(0.942 0.032 55); --stone:oklch(0.962 0.008 82);
  --sans:-apple-system,"SF Pro Display","PingFang SC","Noto Sans SC",sans-serif;
  --serif:"New York","Iowan Old Style","Songti SC","Noto Serif SC",Georgia,serif;
}
:root[data-theme="crisp-light"] {
  --paper:oklch(0.995 0.002 250); --ink:oklch(0.185 0.008 260); --secondary:oklch(0.460 0.010 260);
  --line:oklch(0.915 0.004 250); --accent:oklch(0.520 0.165 255); --tint:oklch(0.945 0.025 255);
  --stone:oklch(0.972 0.003 250);
}
html { scrollbar-width:thin; scrollbar-color:var(--line) transparent; }
body { margin:0; color:var(--ink); background:var(--paper); font:15.5px/1.75 var(--sans); }
article { margin:auto; max-width:740px; padding:clamp(32px,8vw,96px) clamp(20px,6vw,64px); overflow-wrap:anywhere; }
header { margin-bottom:32px; padding-bottom:24px; border-bottom:1px solid var(--line); }
header div { display:flex; gap:8px; align-items:center; flex-wrap:wrap; color:var(--secondary);
  font:450 12px/1.5 var(--sans); font-variant-numeric:tabular-nums; }
time { margin-right:8px; } header span { background:var(--stone); padding:2px 8px; border-radius:5px; }
h1,h2,h3,h4,h5,h6 { text-wrap:balance; break-after:avoid; margin:1.75em 0 .6em; }
h1 { font:700 34px/1.22 var(--serif); letter-spacing:-.025em; margin:0 0 16px; }
h2 { font:650 24px/1.3 var(--sans); letter-spacing:-.02em; }
h3 { font:600 19px/1.38 var(--sans); letter-spacing:-.015em; }
h4,h5,h6 { font:600 16px/1.45 var(--sans); }
p,li { orphans:3; widows:3; } p { margin:.75em 0; } ul,ol { padding-left:1.6em; }
li { margin:.25em 0; } .task { list-style:none; margin-left:-1.25em; }
a,.wiki { color:var(--accent); text-decoration:underline; text-underline-offset:3px; }
mark { background:var(--tint); color:inherit; } hr { border:0; border-top:1px solid var(--line); margin:2em 0; }
blockquote { font-family:var(--serif); border-left:2.5px solid var(--accent); margin:1.5em 0; padding:.5em 1.25em; }
code { font: .9em/1.65 "SF Mono","JetBrains Mono",ui-monospace,Menlo,monospace; border-radius:5px;
  padding:.1em .3em; background:var(--stone); }
pre { background:var(--stone); white-space:pre-wrap; padding:14px 16px; border-radius:10px; }
pre code { background:none; padding:0; }
img { display:block; max-width:100%; max-height:74vh; margin:24px auto 8px; object-fit:contain; break-inside:avoid; }
small { display:block; text-align:center; color:var(--secondary); }
table { width:100%; margin:1.5em 0; border-collapse:collapse; font-size:.92em; }
th,td { border-bottom:1px solid var(--line); text-align:left; vertical-align:top; padding:8px 12px; }
th { background:var(--stone); font-weight:600; } tr { break-inside:avoid; }
@page { size:A4; margin:20mm 19mm 22mm; }
@media print {
  :root { print-color-adjust:exact; -webkit-print-color-adjust:exact; }
  body { background:transparent; font-size:11pt; }
  article { padding:0; max-width:none; } header { break-inside:avoid; } img { max-height:224mm; }
  thead { display:table-header-group; } a { color:inherit; }
}`

export function renderStandaloneHtml(input: StandaloneHtmlInput): string {
  const title = escapeHtml(input.title || '未命名文档')
  const theme = input.theme === 'crisp-light' ? 'crisp-light' : 'warm-paper'
  const date = new Date(input.updatedAt).toISOString().slice(0, 10)
  const tags = input.tags.map(name => '<span>#' + escapeHtml(name) + '</span>').join('')
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${editorialCss}</style>
</head>
<body><article>
<header><h1>${title}</h1><div><time datetime="${date}">更新于 ${date}</time>${tags}</div></header>
${bodyHtml(input.markdown)}
</article></body></html>`
}
