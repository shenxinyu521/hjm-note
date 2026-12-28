import type { ProseMirrorNode } from '../../../../../shared/contracts/editor'
import { uuidv7 } from '../../../../../shared/ids'
import { localDateKey } from '../../../../../shared/text'
import type { DocumentDetail } from '../../../../../shared/types'
import type { VaultManager } from '../../../../vault/vaultManager'
import { liveLinks } from '../../../knowledge/linkRepo'
import { TasksService } from '../../../tasks/tasksService'
import { openOrCreateDaily } from '../../../workbench/dailyTemplateService'
import { type Action, taskTargets } from '../tools/validation'
import { parentTitle, requireDocument } from '../tools/vaultAccess'
import { protect, save, type Changes } from './changes'
import { documentNodes, markdownToRich } from './markdownToRich'

export function createDocument(vault: VaultManager, changes: Changes, action: Action<'create_document'>) {
  parentTitle(vault, action.parentId)
  const { title, parentId, icon, tags: tagNames } = action
  const doc = vault.documents.create({ title, parentId, icon, tagNames })
  changes.createdDocIds.push(doc.id)
  save(vault, doc.id, markdownToRich(action.markdown))
}

function link(doc: DocumentDetail): ProseMirrorNode {
  return { type: 'wikiLink', attrs: { targetDocId: doc.id, targetTitle: doc.title || doc.id } }
}

function paragraph(content: ProseMirrorNode[]): ProseMirrorNode {
  return { type: 'paragraph', attrs: { blockId: uuidv7() }, content }
}

export function organize(vault: VaultManager, changes: Changes, action: Action<'organize_doc'>) {
  const { docId, moveToParentId, addTags = [], removeTags = [], addLinks = [] } = action
  parentTitle(vault, moveToParentId, docId)
  const doc = protect(vault, changes, docId)
  const existing = new Set(vault.db.all<{ id: string }>(
    `SELECT t.id ${liveLinks} AND s.id=? AND l.kind='wikilink'`, docId).map(row => row.id))
  const links: ProseMirrorNode[] = []
  for (const { targetDocId } of addLinks) {
    const target = requireDocument(vault, targetDocId)
    if (target.id === docId) throw new Error('不能链接到文档自身')
    if (!existing.has(target.id)) {
      existing.add(target.id)
      links.push(paragraph([link(target)]))
    }
  }
  if (moveToParentId !== undefined || addTags.length || removeTags.length) {
    const tagNames = [...new Set([...doc.tags.map(t => t.name).filter(t => !removeTags.includes(t)), ...addTags])]
    vault.documents.update(docId, { parentId: moveToParentId, tagNames })
  }
  if (links.length) save(vault, docId, { type: 'doc', content: [...documentNodes(doc), ...links] })
}

export function cleanup(vault: VaultManager, changes: Changes, action: Action<'cleanup_inbox'>) {
  const source = protect(vault, changes, action.sourceDocId)
  for (const group of action.groups) {
    if (group.targetDocId === source.id) throw new Error('不能归档回来源文档')
    parentTitle(vault, group.parentId)
    if (group.targetDocId != null) protect(vault, changes, group.targetDocId)
  }
  const archived: ProseMirrorNode[] = [{ type: 'text', text: '已整理至 ' }]
  for (const group of action.groups) {
    const target = group.targetDocId ? requireDocument(vault, group.targetDocId) :
      vault.documents.create({ title: group.targetTitle, parentId: group.parentId })
    if (!group.targetDocId) changes.createdDocIds.push(target.id)
    const additions = group.items.flatMap(item => markdownToRich(item).content!)
    if (group.extractedTasks?.length) {
      additions.push({
        type: 'taskList', attrs: { blockId: uuidv7() },
        content: group.extractedTasks.map(text => ({
          type: 'taskItem', attrs: { checked: false },
          content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
        }))
      })
    }
    const previous = group.targetDocId ? documentNodes(target) : []
    save(vault, target.id, { type: 'doc', content: [...previous, ...additions] })
    if (archived.length > 1) archived.push({ type: 'text', text: '、' })
    archived.push(link(target))
  }
  // Keep the original captures available. Marking them as processed is opt-in.
  if (action.markSourceProcessed) {
    save(vault, source.id, { type: 'doc', content: [...documentNodes(source), paragraph(archived)] })
  }
}

export function manageTasks(vault: VaultManager, changes: Changes, action: Action<'manage_tasks'>) {
  const service = new TasksService(vault)
  const targets = taskTargets(vault, action.operations)
  const dailyKey = localDateKey()
  const needsDaily = targets.some(op => op.op === 'defer_to_today' || !op.docId)
  const today = needsDaily && vault.db.get<{ id: string }>(
    "SELECT id FROM documents WHERE daily_key=? AND kind='daily' AND deleted_at IS NULL", dailyKey)
  const ids = new Set(targets.flatMap(op => op.docId ? [op.docId] : []))
  if (today) ids.add(today.id)
  for (const id of ids) protect(vault, changes, id)
  let dailyId = today ? today.id : undefined
  if (needsDaily && !dailyId) {
    dailyId = openOrCreateDaily(vault, dailyKey).id
    changes.createdDocIds.push(dailyId)
  }

  const key = (text: string) => text.normalize('NFC').trim().replace(/\s+/gu, ' ')
  const onToday = new Set(dailyId ? service.list().items.filter(t => t.docId === dailyId).map(t => key(t.text)) : [])
  for (const op of targets) {
    if (op.op === 'toggle' && op.task) {
      const { docId, blockId, taskIndex } = op.task
      service.toggle({ docId, blockId, taskIndex, checked: op.checked! })
      continue
    }
    if (op.op === 'defer_to_today' && onToday.has(key(op.text))) continue
    const destination = op.op === 'defer_to_today' ? dailyId : op.docId ?? dailyId
    if (!destination) throw new Error('缺少待办目标文档')
    const { docId, blockId, taskIndex } = service.quickAdd({ docId: destination, text: op.text })
    if (docId === dailyId) onToday.add(key(op.text))
    if (op.op === 'add' && op.checked) service.toggle({ docId, blockId, taskIndex, checked: true })
  }
}
