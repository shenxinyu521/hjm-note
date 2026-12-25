import { captureShortcutSchema, tagNameSchema, type CaptureTarget } from '../../../shared/contracts/desktop'

export const captureTargets = [
  { id: 'daily', label: '今日日记' },
  { id: 'inbox', label: '灵感收集箱' },
  { id: 'new_page', label: '新建文档' }
] as const satisfies readonly { id: CaptureTarget; label: string }[]

export function shortcutKeys(shortcut: string, mac: boolean): string[] {
  const names: Record<string, string> = {
    CmdOrCtrl: mac ? '⌘' : 'Ctrl', CommandOrControl: mac ? '⌘' : 'Ctrl',
    Cmd: '⌘', Command: '⌘', Shift: mac ? '⇧' : 'Shift', Alt: mac ? '⌥' : 'Alt', Option: '⌥',
    Ctrl: mac ? '⌃' : 'Ctrl', Control: mac ? '⌃' : 'Ctrl', Super: mac ? '⌘' : 'Win', Space: '空格'
  }
  return shortcut.split('+').map(key => names[key] ?? key)
}

interface Chord {
  code: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

export function shortcutFromKey(event: Chord, mac: boolean) {
  const key = event.code.replace(/^(Key|Digit)/, '')
  const parts = [
    (mac ? event.metaKey : event.ctrlKey) && 'CmdOrCtrl',
    mac && event.ctrlKey && 'Ctrl', !mac && event.metaKey && 'Super',
    event.altKey && 'Alt', event.shiftKey && 'Shift', key
  ]
  return captureShortcutSchema.safeParse(parts.filter(Boolean).join('+')).data
}

export function addTags(existing: string[], raw: string): string[] {
  const tags = new Set(existing)
  for (const word of raw.split(/[\s,#＃，、]+/u).filter(Boolean)) {
    const parsed = tagNameSchema.safeParse(word)
    if (!parsed.success) throw new Error('每个标签最多 100 个字符')
    tags.add(parsed.data)
  }
  if (tags.size > 100) throw new Error('最多可以添加 100 个标签')
  return [...tags]
}

/** Only consume standalone hashtags at the end, never Markdown headings,
 * anchor URLs, C# or the middle of text being edited with an IME. */
export function trailingTags(value: string, tags: string[]) {
  const lastLine = value.lastIndexOf('\n') + 1
  const words = value.slice(lastLine).split(/([ \t]+)/)
  const found: string[] = []
  while (words.length) {
    const word = words.at(-1)!
    if (word && !/^[ \t]/.test(word)) {
      if (!/^[#＃][\p{L}\p{M}\p{N}_-]+$/u.test(word)) break
      found.push(word)
    }
    words.pop()
  }
  const body = value.slice(0, lastLine) + words.join('')
  if (!found.length || !body.trim()) return { value, tags }
  return { value: body, tags: addTags(tags, found.reverse().join(' ')) }
}
