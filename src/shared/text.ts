import type { BlockContent, CreateDocumentInput } from './types'

/** Count CJK ideographs individually and group alphabetic words and numbers. */
export function wordCount(text: string): number {
  return text.match(/\p{Script=Han}|[[\p{L}\p{N}]--\p{Script=Han}]+/gv)?.length ?? 0
}

export function localDateKey(date = new Date()): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

export function dailyNote(date: Date | string = new Date()) {
  const key = typeof date === 'string' ? date : localDateKey(date)
  return {
    title: key, dailyKey: key, kind: 'daily', icon: 'calendar',
    tagNames: ['日记'], plainText: '## 今日记录\n\n\n## 想法与灵感\n\n\n## 明日计划\n'
  } satisfies CreateDocumentInput
}

export function parseLine(text: string): BlockContent {
  const match = /^(#{1,6})[ \t]+(.+)$/.exec(text)
  return match
    ? { type: 'heading', level: match[1]!.length, text: match[2]! }
    : { type: 'paragraph', text }
}

export function outline(text: string) {
  return text.split('\n').flatMap((line, index) => {
    const heading = parseLine(line)
    return heading.type === 'heading' ? [{ level: heading.level!, text: heading.text, index }] : []
  })
}

export function displayTitle(title: string): string {
  return title.trim() || '未命名文档'
}
