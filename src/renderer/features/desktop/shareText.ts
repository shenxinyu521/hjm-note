import { nextMarkdownFence } from '../../../shared/contracts/portability'

export type ShareBlock =
  | { type: 'paragraph' | 'quote'; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list'; marker: string; depth: number; checked?: boolean; text: string }
  | { type: 'code'; language: string; text: string }
  | { type: 'divider' }

// Treat links as labels only. Nothing in a note can become a DOM node, font, image or URL request.
function lettering(line: string) {
  return line
    .replace(/!?\[\[([^\[\]]+)\]\]/g, (_, label: string) => label.split('|').at(-1)!)
    .replace(/(!?)\[((?:[^\[\]\\]|\\.)*)\]\((?:[^()\s]|\([^()]*\))+(?:\s+"(?:[^"\\]|\\.)*")?\)/g,
      (_, image: string, label: string) => label.replace(/\\([\\[\]])/g, '$1') || (image ? '图片' : '链接'))
    .replace(/(`+)([^`]+)\1|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|==([^=]+)==|<u>(.*?)<\/u>/g, '$2$3$4$5$6$7')
    .replace(/(?<!\*)\*([^*\s](?:[^*]*[^*\s])?)\*(?!\*)/g, '$1')
}

export function parseShareMarkdown(markdown: string): ShareBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ShareBlock[] = []
  let paragraph: string[] = []
  function flush() {
    if (paragraph.length) blocks.push({ type: 'paragraph', text: paragraph.join('\n') })
    paragraph = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const fence = nextMarkdownFence(line)
    const heading = /^ {0,3}(#{1,6})\s+(.+)$/.exec(line)
    const list = /^(\s*)([-*+]|\d{1,9}[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line)
    if (!line.trim()) {
      flush()
    } else if (fence) {
      flush()
      const code: string[] = []
      while (++i < lines.length && nextMarkdownFence(lines[i]!, fence)) code.push(lines[i]!)
      const language = line.trimStart().slice(fence.length).trim().split(/\s/, 1)[0]!
      blocks.push({ type: 'code', language, text: code.join('\n') })
    } else if (heading) {
      flush()
      blocks.push({ type: 'heading', level: heading[1]!.length, text: lettering(heading[2]!.replace(/\s+#+$/, '')) })
    } else if (/^\s*>/.test(line)) {
      flush()
      const quote = [line]
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1]!)) quote.push(lines[++i]!)
      blocks.push({ type: 'quote', text: quote.map(row => lettering(row.replace(/^\s*>\s?/, ''))).join('\n') })
    } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush()
      blocks.push({ type: 'divider' })
    } else if (list) {
      flush()
      const [, indent, marker, check, text] = list
      blocks.push({
        type: 'list', marker: marker!.length > 1 ? marker! : '•',
        depth: Math.floor(indent!.replaceAll('\t', '    ').length / 2),
        ...(check !== undefined && { checked: check !== ' ' }), text: lettering(text!)
      })
    } else paragraph.push(lettering(line.trim()))
  }
  flush()
  return blocks
}

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })
const latin = /^[\p{Script=Latin}\p{N}_]/u
const noStart = /^[、。，,.!?！？…：:；;%）)》〉」』】〕］”’]/u
const noEnd = /^[（(《〈「『【〔［“‘]/u
export const tooTallMessage = '长图超出画布高度，请选择更宽的画布或分段分享。'

/** Break at the measured width, keeping Latin words and CJK punctuation together
 * when possible. A single emoji, including ZWJ sequences, is never split. */
export function wrapShareText(text: string, width: number, measure: (text: string) => number,
  code = false, maxRows = Infinity) {
  const rows: string[] = []
  function addRow(value: string) {
    if (rows.length >= maxRows) throw new RangeError(tooTallMessage)
    rows.push(code ? value : value.trimEnd())
  }
  for (const source of text.split('\n')) {
    const line = code ? source.replaceAll('\t', '    ') : source.trim()
    if (!line) { addRow(''); continue }
    // Buffer only the current row. A very long single paragraph can exceed the
    // canvas limit well before we reach the end of its grapheme iterator.
    const parts: string[] = []
    let run = ''
    for (const { segment } of graphemes.segment(line)) {
      while (parts.length && measure(run + segment) > width) {
        let end = parts.length
        if (!code && latin.test(segment)) {
          let word = end
          while (word > 0 && latin.test(parts[word - 1]!)) word--
          if (word > 0) end = word
        }
        if (!code) {
          while (end > 1 && (noStart.test(parts[end] ?? segment) || noEnd.test(parts[end - 1]!))) end--
        }
        addRow(parts.splice(0, end).join(''))
        if (!code) while (parts.length && !parts[0]!.trim()) parts.shift()
        run = parts.join('')
      }
      if (!code && !parts.length && !segment.trim()) continue
      parts.push(segment)
      run += segment
    }
    if (parts.length) addRow(run)
  }
  return rows
}
