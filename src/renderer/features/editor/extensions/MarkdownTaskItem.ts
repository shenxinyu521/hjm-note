import TaskItem from '@tiptap/extension-task-item'
import { InputRule, type Range } from '@tiptap/react'
import { TextSelection, type Transaction } from '@tiptap/pm/state'

// StarterKit consumes "- " before the task marker reaches the task input rule.
// Convert just this bullet, keeping its siblings, nested content and block identity.
export function convertBulletTask(tr: Transaction, range: Range, checked: boolean) {
  const start = tr.doc.resolve(range.from)
  if (start.depth < 3 || start.node(-2).type.name !== 'bulletList' || start.node(-1).type.name !== 'listItem' ||
      start.index(-1) !== 0 || range.from !== start.start() || range.to > start.end()) return false

  tr.delete(range.from, range.to)
  const here = tr.doc.resolve(range.from)
  const list = here.node(-2)
  const item = here.node(-1)
  const pos = here.before(-2)
  const offset = here.before(-1) - here.start(-2)
  const before = list.content.cut(0, offset)
  const after = list.content.cut(offset + item.nodeSize)
  const { taskItem, taskList } = tr.doc.type.schema.nodes
  const task = taskItem!.createChecked({ checked }, item.content)
  const tasks = taskList!.createChecked(list.childCount === 1 ? list.attrs : null, task)
  const prefix = before.size ? [list.copy(before)] : []
  const suffix = after.size ? [list.type.create(before.size ? null : list.attrs, after)] : []
  tr.replaceWith(pos, pos + list.nodeSize, [...prefix, tasks, ...suffix])
  // Place the caret at the first text position inside taskList > taskItem > paragraph.
  tr.setSelection(TextSelection.create(tr.doc, pos + (prefix[0]?.nodeSize ?? 0) + 3))
  return true
}

export const MarkdownTaskItem = TaskItem.extend({
  addInputRules() {
    return [
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match }) => {
          if (!convertBulletTask(state.tr, range, match[1]?.toLowerCase() === 'x')) return null
        }
      }),
      ...this.parent?.() ?? []
    ]
  }
})
