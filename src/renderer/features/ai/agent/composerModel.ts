import {
  agentImageAttachmentSchema, BUILTIN_AGENT_SKILLS,
  type AgentContextRef, type AgentImageAttachment, type AgentMode, type AgentSkill
} from '../../../../shared/contracts/agent'
import { uuidv7 } from '../../../../shared/ids'
import { displayTitle } from '../../../../shared/text'
import type { AgentContextCandidate, AgentDraft, AgentWorkbenchDrawerProps } from './types'

export const emptyDraft = (mode: AgentMode = 'agent'): AgentDraft =>
  ({ mode, prompt: '', contexts: [], images: [] })

export function availableSkills(custom: AgentSkill[]): AgentSkill[] {
  const builtins = BUILTIN_AGENT_SKILLS.map(skill => ({ ...skill, createdAt: 0, updatedAt: 0 }))
  return [...builtins, ...custom.filter(skill => !skill.builtin && !builtins.some(item => item.id === skill.id))]
}

export function contextLabel(context: AgentContextRef) {
  switch (context.type) {
    case 'selection': return '选区 · ' + displayTitle(context.docTitle)
    case 'tag': return '#' + context.name
    default: return displayTitle(context.title)
  }
}

export function contextKey(context: AgentContextRef) {
  switch (context.type) {
    case 'selection': return 'selection:' + context.docId + ':' + context.text
    case 'daily': return 'daily:' + context.dailyKey
    default: return context.type + ':' + context.id
  }
}

export function addContext(contexts: AgentContextRef[], ref: AgentContextRef) {
  if (contexts.some(item => contextKey(item) === contextKey(ref))) return contexts
  if (contexts.length >= 16) throw new Error('每次最多挂载 16 项上下文，请先移除一项。')
  return [...contexts, ref]
}

export function mergeHandoff(draft: AgentDraft, handoff: NonNullable<AgentWorkbenchDrawerProps['pendingHandoff']>): AgentDraft {
  const prompt = [draft.prompt, handoff.prompt].filter(Boolean).join('\n')
  if (prompt.length > 12_000) throw new Error('合并后超过 12,000 字，请缩短草稿后再转交。')
  return { ...draft, prompt, contexts: handoff.context ? addContext(draft.contexts, handoff.context) : draft.contexts }
}

export function triggerAt(value: string, end: number) {
  const match = /([@/])([^\s@/]{0,64})$/u.exec(value.slice(0, end))
  if (!match || /[a-zA-Z0-9_./:]/.test(value[match.index - 1] ?? '')) return null
  return { kind: match[1] as '@' | '/', query: match[2]!, start: match.index, end }
}

export function matchesQuery(text: string, query: string) {
  const value = text.toLocaleLowerCase()
  let index = 0
  for (const char of query.trim().toLocaleLowerCase()) {
    const at = value.indexOf(char, index)
    if (at < 0) return false
    index = at + char.length
  }
  return true
}

export function contextOptions(candidates: AgentContextCandidate, query: string, limit: number): AgentContextRef[] {
  const matches = (title: string) => !query || matchesQuery(title, query)
  function first<T>(items: T[], label: (item: T) => string) {
    const selected: T[] = []
    for (const item of items) {
      if (matches(label(item))) selected.push(item)
      if (selected.length === limit) break
    }
    return selected
  }
  return [
    ...first(candidates.documents, doc => doc.title).map(({ id, title, icon }) =>
      ({ type: 'document' as const, id, title: title.slice(0, 256), icon: icon?.slice(0, 64) })),
    ...first(candidates.folders, folder => folder.title).map(({ id, title }) =>
      ({ type: 'folder' as const, id, title: title.slice(0, 256) })),
    ...first(candidates.databases, db => db.title).map(({ id, title }) =>
      ({ type: 'database' as const, id, title: title.slice(0, 256) })),
    ...first(candidates.tags, tag => tag.name).map(({ id, name }) =>
      ({ type: 'tag' as const, id, name: name.slice(0, 128) })),
    ...(matches('今日日记 ' + candidates.todayDailyKey) ? [
      { type: 'daily' as const, dailyKey: candidates.todayDailyKey, title: '今日日记' }
    ] : [])
  ]
}

export const imageTypes = agentImageAttachmentSchema.shape.mimeType.options.join(',')

export function validateImages(files: Pick<File, 'size' | 'type'>[], count: number) {
  if (count + files.length > 4) return '每次最多添加 4 张图片。'
  for (const file of files) {
    if (!agentImageAttachmentSchema.shape.mimeType.safeParse(file.type).success) return '仅支持 PNG、JPEG、WebP 或 GIF 图片。'
    if (!file.size) return '图片文件为空，请重新选择。'
    if (file.size > 4 * 1024 * 1024) return '单张图片不能超过 4 MB。'
  }
  return null
}

export function readImage(file: File): Promise<AgentImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const fail = () => reject(new Error('图片读取失败，请重新选择。'))
    reader.onerror = reader.onabort = fail
    reader.onload = () => {
      const result = agentImageAttachmentSchema.safeParse({
        id: uuidv7(), name: file.name.slice(0, 160) || '截图', mimeType: file.type,
        sizeBytes: file.size, dataUrl: reader.result
      })
      if (!result.success) { fail(); return }
      // Native file pickers also allow renamed or corrupt files with a valid MIME.
      const preview = new Image()
      preview.src = result.data.dataUrl
      preview.decode().then(() => resolve(result.data), fail)
    }
    reader.readAsDataURL(file)
  })
}
