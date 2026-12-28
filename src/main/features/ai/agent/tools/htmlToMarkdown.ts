import { escapeMarkdownLabel } from '../../../../../shared/contracts/portability'

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', middot: '·'
}

function decode(source: string) {
  return source.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,12});/gi, (match, key: string) => {
    if (key[0] !== '#') return Object.hasOwn(entities, key) ? entities[key]! : match
    const hex = key[1]?.toLowerCase() === 'x'
    const n = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10)
    return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '�'
  })
}

function destination(tag: string, base: URL) {
  const match = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/i.exec(tag)
  const href = match?.[1] ?? match?.[2] ?? match?.[3]
  if (!href || href.length > 4096) return
  const url = URL.parse(decode(href), base)
  if (url && ['http:', 'https:', 'mailto:'].includes(url.protocol) && !url.username && !url.password) {
    return url.href.replaceAll('(', '%28').replaceAll(')', '%29')
  }
}

const skip = new Set(['script', 'style', 'nav', 'footer', 'aside', 'noscript', 'template', 'iframe', 'svg'])
const paragraph = new Set(['p', 'div', 'main', 'article', 'section', 'header', 'figure', 'blockquote'])
// Tokenize markup once. Decoded entities and the generated Markdown are never scanned as tags.
const tags = /<!--[\s\S]*?(?:-->|$)|<![^<>]*>|<(\/?)([a-z][\w:-]{0,63})(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi

export function htmlToMarkdown(html: string, base: URL, maxChars: number): string {
  const output: string[] = []
  let length = 0
  const lists: number[] = []
  let ignored = ''
  let depth = 0
  let pending = 0
  let pre: string[] | undefined
  let anchor: { href: string; parts: string[] } | undefined
  let row: string[] | undefined
  let cell: string[] | undefined
  let firstRow = false
  let cursor = 0

  function write(...parts: string[]) {
    for (const value of parts) {
      const part = value.slice(0, maxChars - length)
      if (part) output.push(part)
      length += part.length
    }
  }
  function gap(n = 2) {
    if (!cell && !anchor) pending = Math.max(n, pending)
  }
  function emit(value: string) {
    if (pre) { pre.push(value); return }
    const part = value.replace(/\s+/gu, ' ')
    if (anchor) { anchor.parts.push(part); return }
    if (cell) { cell.push(part); return }
    if (!part.trim()) {
      if (part && !pending && output.length && !output.at(-1)?.endsWith(' ')) write(' ')
      return
    }
    if (pending && output.length) write('\n'.repeat(pending))
    write(pending || output.at(-1)?.endsWith(' ') ? part.trimStart() : part)
    pending = 0
  }
  function closeCell() {
    if (!cell) return
    row?.push(cell.join('').trim().replaceAll('|', '\\|'))
    cell = undefined
  }
  function closeRow() {
    closeCell()
    if (row?.length) {
      gap(1)
      emit('| ' + row.join(' | ') + ' |')
      if (firstRow) {
        gap(1)
        emit('|' + ' --- |'.repeat(row.length))
        firstRow = false
      }
      gap(1)
    }
    row = undefined
  }
  function closePre() {
    if (!pre) return
    const code = pre.join('').replace(/^\r?\n|\r?\n$/g, '')
    let width = 3
    for (const run of code.matchAll(/`+/g)) width = Math.max(width, run[0].length + 1)
    const fence = '`'.repeat(width)
    if (output.length) write('\n\n')
    write(fence, '\n', code, '\n', fence)
    pre = undefined
    gap()
  }
  function closeAnchor() {
    if (!anchor) return
    const { href, parts } = anchor
    anchor = undefined
    const label = parts.join('').trim()
    emit(href && label ? '[' + escapeMarkdownLabel(label) + '](' + href + ')' : label)
  }

  for (const token of html.matchAll(tags)) {
    // Relative links can expand substantially against a long base URL.
    if (length >= maxChars) return output.join('')
    if (!ignored) emit(decode(html.slice(cursor, token.index)))
    cursor = token.index + token[0].length
    const tag = token[2]?.toLowerCase()
    if (!tag) continue
    const closing = token[1] === '/'
    if (ignored) {
      if (tag === ignored) {
        if (closing && --depth === 0) ignored = ''
        else if (!closing && tag !== 'script' && tag !== 'style') depth++
      }
      continue
    }
    if (skip.has(tag)) {
      if (!closing) { ignored = tag; depth = 1 }
      continue
    }
    if (pre) {
      if (tag === 'pre' && closing) closePre()
      else if (tag === 'br') pre.push('\n')
      continue
    }
    if (tag === 'pre' && !closing) pre = []
    else if (tag === 'a') {
      closeAnchor()
      if (!closing) anchor = { href: destination(token[0], base) ?? '', parts: [] }
    } else if (tag === 'title' || /^h[1-6]$/.test(tag)) {
      gap()
      if (!closing) emit('#'.repeat(tag === 'title' ? 1 : Number(tag[1])) + ' ')
    } else if (tag === 'ul' || tag === 'ol') {
      if (closing) lists.pop()
      else lists.push(tag === 'ul' ? 0 : 1)
      gap(lists.length > 1 ? 1 : 2)
    } else if (tag === 'li') {
      gap(1)
      if (!closing) {
        const n = lists.at(-1)
        emit(n ? n + '. ' : '- ')
        if (n) lists[lists.length - 1] = n + 1
      }
    } else if (tag === 'br') gap(1)
    else if (tag === 'table') {
      closeRow()
      firstRow = !closing
      gap()
    } else if (tag === 'tr') {
      closeRow()
      if (!closing) row = []
    } else if (tag === 'td' || tag === 'th') {
      closeCell()
      if (!closing) cell = []
    } else if (tag === 'code') emit('`')
    else if (tag === 'strong' || tag === 'b') emit('**')
    else if (tag === 'em' || tag === 'i') emit('*')
    else if (paragraph.has(tag) && !lists.length) gap()
  }
  if (!ignored) emit(decode(html.slice(cursor)))
  closeAnchor()
  closeRow()
  closePre()
  return length === maxChars ? output.join('') : output.join('').trimEnd()
}
