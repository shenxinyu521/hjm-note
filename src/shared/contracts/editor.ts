import { z } from 'zod'
import { uuidv7 } from '../ids'
import type { DocumentDetail } from '../types'

export type ProseMirrorMark = { type: string; attrs?: Record<string, unknown> }
export type ProseMirrorNode = {
  type: string
  attrs?: Record<string, unknown>
  text?: string
  marks?: ProseMirrorMark[]
  content?: ProseMirrorNode[]
}

export type RichBlockDoc = { type: 'doc'; content?: ProseMirrorNode[] }

const id = z.uuidv7()
const text = z.string().refine(value => !value.includes('\0'), '文本不能包含空字符')
const typeName = text.min(1).max(128)
const attrs = z.record(z.string(), z.json())
const mark = z.strictObject({ type: typeName, attrs: attrs.optional() })

// Keep the schema open to node and mark names provided by other tracks.
export const prosemirrorNodeSchema: z.ZodType<ProseMirrorNode> = z.strictObject({
  type: typeName,
  attrs: attrs.optional(),
  text: text.min(1).optional(),
  marks: z.array(mark).optional(),
  content: z.array(z.lazy(() => prosemirrorNodeSchema)).optional()
}).refine(node => node.type === 'text'
  ? node.text !== undefined && !node.content
  : node.text === undefined && node.type !== 'doc', '无效的富文本节点')

export const richBlockDocSchema = z.strictObject({
  type: z.literal('doc'),
  content: z.array(prosemirrorNodeSchema).optional()
}).superRefine((doc, ctx) => {
  const seen = new Set<string>()
  doc.content?.forEach((node, i) => {
    const key = id.safeParse(node.attrs?.blockId)
    if (!key.success || seen.has(key.data) || ['text', 'hardBreak', 'mathInline'].includes(node.type)) {
      ctx.addIssue({ code: 'custom', path: ['content', i, 'attrs', 'blockId'], message: '每个顶层块必须有唯一的 UUIDv7' })
    } else seen.add(key.data)
  })
})

export const outlineHeadingSchema = z.strictObject({
  blockId: id, level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  text, position: z.int().nonnegative()
})
export type OutlineHeading = z.infer<typeof outlineHeadingSchema>

export const MAX_ASSET_BYTES = 25 * 1024 * 1024
const extensions: Record<string, readonly string[]> = {
  'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/gif': ['gif'],
  'image/webp': ['webp'], 'image/avif': ['avif'], 'image/bmp': ['bmp'],
  'application/pdf': ['pdf'], 'application/zip': ['zip'], 'application/json': ['json'],
  'text/plain': ['txt', 'md'], 'text/markdown': ['md', 'markdown'], 'text/csv': ['csv'],
  'audio/mpeg': ['mp3'], 'audio/wav': ['wav'], 'audio/mp4': ['m4a'],
  'video/mp4': ['mp4'], 'video/webm': ['webm'], 'application/octet-stream': ['bin']
}

const filename = text.min(1).max(255).refine(name =>
  !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name) && !name.startsWith('.') && name.trim() === name,
'请使用不含路径的文件名')
const mimeType = text.max(128).toLowerCase().refine(mime => Object.hasOwn(extensions, mime), '暂不支持此附件格式')

export function assetExtension(name: string, mime: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase()
  return ext && Object.hasOwn(extensions, mime) && extensions[mime]!.includes(ext) ? ext : null
}

export const assetRecordSchema = z.strictObject({
  id, sha256: z.string().regex(/^[a-f0-9]{64}$/), filename, mimeType,
  sizeBytes: z.int().positive().max(MAX_ASSET_BYTES), relPath: text, url: text, createdAt: z.int()
}).refine(record => {
  const ext = assetExtension(record.filename, record.mimeType)
  return ext && record.url === 'hjm-asset://' + record.id &&
    record.relPath === `assets/${record.sha256.slice(0, 2)}/${record.sha256}.${ext}`
})
export type AssetRecord = z.infer<typeof assetRecordSchema>

export const saveAssetInputSchema = z.strictObject({
  filename, mimeType,
  // Bound the encoded length before scanning. One extra byte can fit in the final quartet.
  base64Data: z.string().min(4).max(Math.ceil(MAX_ASSET_BYTES / 3) * 4, '附件不能超过 25 MB')
    .refine(data => {
      const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
      return data.length % 4 === 0 && data.length / 4 * 3 - padding <= MAX_ASSET_BYTES &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(data)
    }, '附件数据无效或超过 25 MB')
}).refine(input => !!assetExtension(input.filename, input.mimeType), '文件扩展名与附件类型不匹配')
export type SaveAssetInput = z.infer<typeof saveAssetInputSchema>

export const saveRichDocumentInputSchema = z.strictObject({
  docId: id, content: richBlockDocSchema, plainText: text.max(10_000_000)
})
export type SaveRichDocumentInput = z.infer<typeof saveRichDocumentInputSchema>

export interface EditorIpcContract {
  'editor:saveRichContent': (input: SaveRichDocumentInput) => DocumentDetail
  'assets:save': (input: SaveAssetInput) => AssetRecord
  'assets:get': (assetId: string) => AssetRecord | null
  'assets:list': () => AssetRecord[]
}

export const editorArgValidators = {
  'editor:saveRichContent': z.tuple([saveRichDocumentInputSchema]),
  'assets:save': z.tuple([saveAssetInputSchema]),
  'assets:get': z.tuple([id]),
  'assets:list': z.tuple([])
} satisfies { [K in keyof EditorIpcContract]: z.ZodType<Parameters<EditorIpcContract[K]>> }

function stringAttr(node: ProseMirrorNode, key: string): string {
  const value = node.attrs?.[key]
  return typeof value === 'string' ? value : ''
}

export function extractNodeText(node: ProseMirrorNode): string {
  if (node.text !== undefined) return node.text
  if (['wikiLink', 'blockRef', 'transclusionCard'].includes(node.type)) {
    return stringAttr(node, 'alias') || stringAttr(node, 'targetTitle') || stringAttr(node, 'excerpt') ||
      stringAttr(node, 'title') || (node.type === 'blockRef' ? '块引用' : '嵌入内容')
  }
  if (node.type === 'hardBreak') return '\n'
  if (node.type === 'mathInline' || node.type === 'mathBlock') return stringAttr(node, 'latex')
  if (node.type === 'mermaidBlock' && !node.content) return stringAttr(node, 'source')
  if (node.type === 'imageBlock') return stringAttr(node, 'caption') || stringAttr(node, 'alt')
  const inline = ['paragraph', 'heading', 'codeBlock', 'mermaidBlock'].includes(node.type)
  const separator = inline ? '' : node.type === 'tableRow' ? '\t' : '\n'
  const parts = node.content?.map(extractNodeText) ?? []
  if (node.type === 'toggleBlock' && node.attrs?.title) parts.unshift(stringAttr(node, 'title'))
  return parts.length ? parts.join(separator) : stringAttr(node, 'label') || stringAttr(node, 'title')
}

export function extractPlainTextFromDoc(doc: RichBlockDoc): string {
  return extractNodeText(doc)
}

/** Positions follow ProseMirror's UTF-16 offsets, including opening and closing tokens. */
export function extractOutlineFromDoc(doc: RichBlockDoc): OutlineHeading[] {
  const headings: OutlineHeading[] = []
  let position = 0
  function visit(node: ProseMirrorNode, ancestor: string) {
    const blockId = stringAttr(node, 'blockId') || ancestor
    const level = node.attrs?.level
    if (node.type === 'heading' && blockId && (level === 1 || level === 2 || level === 3)) {
      headings.push({ blockId, level, text: extractNodeText(node), position })
    }
    if (node.type === 'text') position += node.text?.length ?? 0
    else if (node.content || ['paragraph', 'heading', 'codeBlock'].includes(node.type)) {
      position++
      node.content?.forEach(child => visit(child, blockId))
      position++
    } else position++
  }
  doc.content?.forEach(node => visit(node, ''))
  return headings
}

export function isEditorLink(href: string): boolean {
  return /^(?:https?:\/\/[^\s<>]+|mailto:[^\s<>]+|action:(?:new|switcher|search|palette))$/i.test(href)
}

// Keep code, wiki references and link destinations opaque while pairing
// emphasis. A link label may itself contain formatting.
const inlineTokens = new RegExp([
  /(?<![\\`])(?<fence>`+)(?!`)(?<code>.+?)(?<!`)\k<fence>(?!`)/,
  /\[\[[^\[\]]+\]\]/,
  /(?<!\\)\[(?<label>[^\[\]]+)\]\((?<href>(?:[^()\s]|\([^()\s]*\))+)\)/,
  /(?<![\\*])\*{1,3}(?!\*)|(?<![\\~])~~(?!~)/
].map(token => token.source).join('|'), 'g')

function inline(source: string, marks: ProseMirrorMark[] = []): ProseMirrorNode[] {
  const result: ProseMirrorNode[] = []
  const push = (value: string, styles = marks) => {
    if (value) result.push({ type: 'text', text: value, ...(styles.length && { marks: styles }) })
  }
  // Leave openers as literal text until paired. Each style can be open once,
  // so even thousands of unfinished markers never rescan the rest of the line.
  const open: { marker: string; index: number }[] = []
  function close(marker: string, index: number) {
    const types = marker === '~~' ? ['strike'] : marker === '*' ? ['italic'] :
      marker === '**' ? ['bold'] : ['bold', 'italic']
    result.splice(index, 1)
    for (let i = index; i < result.length; i++) {
      const node = result[i]!
      const existing = node.marks ?? []
      if (existing.some(mark => mark.type === 'code')) continue
      const extra = types.filter(type => !existing.some(mark => mark.type === type))
      node.marks = [...existing, ...extra.map(type => ({ type }))]
    }
  }
  let cursor = 0
  for (const match of source.matchAll(inlineTokens)) {
    push(source.slice(cursor, match.index))
    const raw = match[0]
    const { code, label, href } = match.groups!
    cursor = match.index + raw.length
    if (code) {
      push(code.replace(/^ (`.*) $|^ (.*`) $/, '$1$2'), [{ type: 'code' }])
    } else if (raw.startsWith('[')) {
      if (href && label && isEditorLink(href) && !marks.some(mark => mark.type === 'link')) {
        result.push(...inline(label, [...marks, { type: 'link', attrs: { href } }]))
      } else push(raw)
    } else {
      const before = source[match.index - 1] ?? ''
      const after = source[cursor] ?? ''
      if (raw === '*' && /\d/.test(before) && /\d/.test(after)) {
        push(raw) // Multiplication, e.g. 2*3*4.
        continue
      }
      let marker = raw
      // A closing *** can finish nested bold and italic in either order.
      while (marker && /\S/.test(before)) {
        const last = open.at(-1)
        if (!last || (marker !== last.marker && !(marker === '***' && last.marker.startsWith('*')))) break
        close(last.marker, last.index)
        open.pop()
        marker = marker.slice(last.marker.length)
      }
      if (marker && /\S/.test(after)) {
        const previous = open.findIndex(item => item.marker === marker)
        if (previous !== -1) open.splice(previous, 1)
        open.push({ marker, index: result.length })
      }
      push(marker)
    }
  }
  push(source.slice(cursor))
  // Coalesce unmatched delimiters, preserving M0's separate wiki tokens.
  const content: ProseMirrorNode[] = []
  let plain: ProseMirrorNode | undefined
  for (const node of result) {
    if (node.marks || node.text!.startsWith('[[')) {
      content.push(node)
      plain = undefined
    } else if (plain) plain.text = plain.text! + node.text!
    else {
      content.push(node)
      plain = node
    }
  }
  return content
}

function paragraph(line: string): ProseMirrorNode {
  return line ? { type: 'paragraph', content: inline(line) } : { type: 'paragraph' }
}

/** Share the inline recognizer with the clipboard to keep plain prose untouched. */
export function hasMarkdownInline(line: string): boolean {
  return /[`*~\[]/.test(line) && inline(line).some(node => node.marks?.length)
}

function tableCells(line: string): string[] | null {
  const source = line.trim()
  if (!source.includes('|')) return null
  const cells: string[] = []
  let cell = ''
  let separator = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (char === '\\' && source[i + 1] === '|') {
      cell += '|'
      i++
    } else if (char === '|') {
      if (i > 0) cells.push(cell.trim())
      cell = ''
      separator = true
    } else cell += char
  }
  if (cell) cells.push(cell.trim())
  return separator && cells.length ? cells : null
}

export function markdownTableHeader(line: string, next?: string): string[] | null {
  if (!next?.includes('-') || !line.includes('|')) return null
  const divider = tableCells(next)
  if (!divider?.every(cell => /^:?-+:?$/.test(cell))) return null
  const header = tableCells(line)
  return header?.length === divider.length ? header : null
}

function tableRow(cells: string[], width: number, type: 'tableHeader' | 'tableCell'): ProseMirrorNode {
  return { type: 'tableRow', content: Array.from({ length: width }, (_, index) => ({
    type, content: [paragraph(cells[index] ?? '')]
  })) }
}

function listLine(line: string) {
  const match = /^(\s*)(?:[-*+]|(\d{1,9})\.)[ \t]+(?:\[([ xX])\][ \t]+)?(.*)$/.exec(line)
  if (!match) return null
  const [, indent, number, task, body] = match
  return {
    indent: indent!.replaceAll('\t', '    ').length,
    type: task ? 'taskList' : number ? 'orderedList' : 'bulletList',
    checked: task?.toLowerCase() === 'x', start: Number(number), body: body!
  }
}

/** M0 stores one block per line, including deliberate empty lines. */
export function markdownToRichDoc(markdown: string, lineIds?: readonly string[]): RichBlockDoc {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const content: ProseMirrorNode[] = []
  let i = 0
  const unclosed = new Map<string, number>()
  function closingFence(marker: string) {
    const kind = marker[0]!
    // A missing closer also rules out longer fences of the same kind
    // throughout the remainder of this document.
    if (marker.length >= (unclosed.get(kind) ?? Infinity)) return -1
    for (let end = i + 1; end < lines.length; end++) {
      const closing = lines[end]!.trim()
      if (closing.startsWith(marker) && /^(?:`+|~+)$/.test(closing)) return end
    }
    unclosed.set(kind, marker.length)
    return -1
  }
  function readList(first: NonNullable<ReturnType<typeof listLine>>, depth: number): ProseMirrorNode {
    const items: ProseMirrorNode[] = []
    const isTask = first.type === 'taskList'
    while (i < lines.length) {
      const item = listLine(lines[i]!)
      if (!item || item.indent < first.indent) break
      if (item.indent > first.indent && depth < 32) {
        items.at(-1)!.content!.push(readList(item, depth + 1))
        continue
      }
      if (item.type !== first.type) break
      items.push({
        type: isTask ? 'taskItem' : 'listItem',
        ...(isTask && { attrs: { checked: item.checked } }),
        content: [paragraph(item.body)]
      })
      i++
    }
    return { type: first.type, content: items, ...(first.type === 'orderedList' && { attrs: { start: first.start } }) }
  }
  while (i < lines.length) {
    // M0 backlinks and transclusions point at persisted line IDs. A grouped block
    // (list, fence, quote) inherits the ID of its first line on upgrade.
    const blockId = lineIds?.[i] ?? uuidv7()
    const line = lines[i]!
    const heading = /^(#{1,6})[ \t]+(.+)$/.exec(line)
    const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*([\w#+.-]*)(?:[ \t]+.*)?$/.exec(line)
    const header = markdownTableHeader(line, lines[i + 1])
    const list = listLine(line)
    let node: ProseMirrorNode
    if (heading) {
      node = { type: 'heading', attrs: { level: Math.min(3, heading[1]!.length) }, content: inline(heading[2]!) }
      i++
    } else if (fence) {
      const end = closingFence(fence[1]!)
      if (end === -1) {
        content.push({ ...paragraph(line), attrs: { blockId } })
        i++
        continue
      }
      const source = lines.slice(i + 1, end).join('\n')
      node = fence[2]!.toLowerCase() === 'mermaid'
        ? { type: 'mermaidBlock', attrs: { source } }
        : { type: 'codeBlock', attrs: { language: fence[2] || 'plaintext' },
            content: source ? [{ type: 'text', text: source }] : [] }
      i = end + 1
    } else if (header) {
      const rows = [tableRow(header, header.length, 'tableHeader')]
      i += 2
      while (i < lines.length) {
        const cells = tableCells(lines[i]!)
        if (!cells) break
        rows.push(tableRow(cells, header.length, 'tableCell'))
        i++
      }
      node = { type: 'table', content: rows }
    } else if (list) {
      node = readList(list, 0)
    } else if (/^>[ \t]/.test(line)) {
      const children: ProseMirrorNode[] = []
      while (/^>[ \t]/.test(lines[i] ?? '')) children.push(paragraph(lines[i++]!.slice(2)))
      node = { type: 'blockquote', content: children }
    } else {
      node = /^(?:---+|\*\*\*+)$/.test(line) ? { type: 'horizontalRule' } : paragraph(line)
      i++
    }
    content.push({ ...node, attrs: { ...node.attrs, blockId } })
  }
  return { type: 'doc', content }
}

/** Convert both the old heading/paragraph JSON and a plain Markdown fallback exactly once. */
export function initialRichDoc(initial: RichBlockDoc | null, fallbackMarkdown?: string, lineIds?: readonly string[]): RichBlockDoc {
  if (!initial?.content?.length) return markdownToRichDoc(fallbackMarkdown ?? '', lineIds)
  if (initial.content.every(node => typeof node.text === 'string' && ['paragraph', 'heading'].includes(node.type))) {
    const source = initial.content.map(node => {
      const level = 'level' in node && typeof node.level === 'number' ? node.level : 1
      return (node.type === 'heading' ? '#'.repeat(Math.min(6, Math.max(1, level))) + ' ' : '') + node.text
    }).join('\n')
    return markdownToRichDoc(fallbackMarkdown || source, lineIds)
  }
  const seen = new Set<string>()
  const content = initial.content.map(node => {
    const key = id.safeParse(node.attrs?.blockId)
    const blockId = key.success && !seen.has(key.data) ? key.data : uuidv7()
    seen.add(blockId)
    return { ...node, attrs: { ...node.attrs, blockId } }
  })
  return { type: 'doc', content }
}
