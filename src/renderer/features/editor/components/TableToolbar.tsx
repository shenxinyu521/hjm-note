import { useEffect, useId, useState } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import { Columns2, Columns3, PanelTop, Rows2, Rows3, Trash2 } from 'lucide-react'
import { isComposing, Popover, ToolButton } from './Popover'

const actions = [
  ['addRowAfter', Rows3, '下方插入行', '＋行'],
  ['deleteRow', Rows2, '删除当前行', '−行'],
  ['addColumnAfter', Columns3, '右侧插入列', '＋列'],
  ['deleteColumn', Columns2, '删除当前列', '−列'],
  ['toggleHeaderRow', PanelTop, '切换表头', '表头'],
  ['deleteTable', Trash2, '删除表格', '']
] as const

export function TableToolbar({ editor }: { editor: Editor }) {
  const [closed, setClosed] = useState(false)
  const [focused, setFocused] = useState(false)
  const id = useId()
  const table = useEditorState({ editor, selector: ({ editor }) => {
    const { $from, empty } = editor.state.selection
    if (!editor.isEditable || !empty || editor.view.composing) return null
    for (let depth = $from.depth; depth > 0; depth--) {
      if ($from.node(depth).type.name === 'table') {
        return { pos: $from.before(depth), focused: editor.isFocused, cell: $from.start() }
      }
    }
    return null
  } })
  useEffect(() => { setClosed(false); setFocused(false) }, [table?.cell])
  useEffect(() => {
    if (!table) return
    const dom = editor.view.dom
    function focusToolbar(event: KeyboardEvent) {
      if (isComposing(event) || editor.view.composing || !event.altKey || event.key !== 'F10') return
      event.preventDefault()
      event.stopPropagation()
      setClosed(false)
      setFocused(true)
      requestAnimationFrame(() => document.getElementById(id)?.querySelector('button')?.focus())
    }
    dom.addEventListener('keydown', focusToolbar, true)
    return () => dom.removeEventListener('keydown', focusToolbar, true)
  }, [table, editor, id])
  const node = table && (table.focused || focused) && !closed ? editor.view.nodeDOM(table.pos) : null
  return <Popover anchor={node instanceof HTMLElement ? node : null} placement="top-start" label="表格操作"
    role="toolbar" id={id} onDismiss={() => setClosed(true)}>
    <div className="ed-tools ed-table-tools">
      {actions.map(([command, icon, label, hint]) => <ToolButton key={command} icon={icon} label={label}
        className={command === 'deleteTable' ? 'ed-danger' : ''} onClick={() => editor.chain().focus()[command]().run()}>
        {hint}
      </ToolButton>)}
    </div>
  </Popover>
}
