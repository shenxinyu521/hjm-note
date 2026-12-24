import { useEffect, useId, useLayoutEffect, useMemo, useState } from 'react'
import { posToDOMRect, useEditorState, type Editor } from '@tiptap/react'
import { filterCommands, runEditorCommand, type EditorCommand } from '../commands'
import { isComposing, MenuItem, Popover } from './Popover'

function slashRange(editor: Editor) {
  const { selection } = editor.state
  const { $from, from } = selection
  if (!editor.isFocused || !editor.isEditable || editor.view.composing || !selection.empty ||
    !$from.parent.isTextblock || $from.parent.type.spec.code || editor.isActive('code')) return null
  const prefix = $from.parent.textBetween(0, $from.parentOffset, '', node =>
    node.type.name === 'hardBreak' ? '\n' : '\ufffc')
  const match = /(?:^|\s)\/([^\s/\ufffc]{0,40})$/u.exec(prefix)
  if (!match) return null
  const query = match[1]!
  return { from: from - query.length - 1, to: from, query }
}

export function SlashCommandMenu({ editor, onChooseImage }: { editor: Editor; onChooseImage?: () => void }) {
  const match = useEditorState({ editor, selector: ({ editor }) => slashRange(editor) })
  const [hiddenAt, setHiddenAt] = useState<number>()
  const [composing, setComposing] = useState(false)
  const [active, setActive] = useState(0)
  const menuId = useId()
  const options = filterCommands(match?.query ?? '')
  const open = !!match && hiddenAt !== match.from && !composing
  const anchor = useMemo(() => open && match ? {
    contextElement: editor.view.dom,
    getBoundingClientRect: () => {
      if (editor.isDestroyed || match.from > editor.state.doc.content.size) return new DOMRect()
      return posToDOMRect(editor.view, match.from, match.from)
    }
  } : null, [editor, open, match?.from])

  function choose(key: EditorCommand) {
    if (!match || composing || editor.view.composing) return
    setHiddenAt(match.from)
    runEditorCommand(editor, key, match, onChooseImage)
  }
  useLayoutEffect(() => {
    setActive(0)
    if (!match) setHiddenAt(undefined)
  }, [match?.from, match?.query])
  useEffect(() => {
    const root = editor.view.dom
    const start = () => setComposing(true)
    const end = () => setComposing(false)
    root.addEventListener('compositionstart', start)
    root.addEventListener('compositionend', end)
    return () => {
      root.removeEventListener('compositionstart', start)
      root.removeEventListener('compositionend', end)
    }
  }, [editor])
  useLayoutEffect(() => {
    if (!open) return
    const root = editor.view.dom
    root.setAttribute('aria-controls', menuId)
    if (options.length) root.setAttribute('aria-activedescendant', menuId + '-' + active)
    document.getElementById(menuId + '-' + active)?.scrollIntoView({ block: 'nearest' })
    function onKey(event: KeyboardEvent) {
      if (isComposing(event) || editor.view.composing || !options.length) return
      if (!['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Enter') choose(options[active]?.[0] ?? options[0]![0])
      else setActive(index => (index + (event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length)
    }
    root.addEventListener('keydown', onKey, true)
    return () => {
      root.removeEventListener('keydown', onKey, true)
      root.removeAttribute('aria-controls')
      root.removeAttribute('aria-activedescendant')
    }
  }, [open, match, editor, active, menuId, options.length])

  return <Popover anchor={anchor} label="插入块" className="ed-slash" id={menuId} role="listbox"
    onDismiss={() => setHiddenAt(match?.from)}>
    {options.map(([key, label, icon, , hint, group], i) => <div key={key}>
      {options[i - 1]?.[5] !== group && <div className="ed-micro">{group}</div>}
      <MenuItem id={menuId + '-' + i} icon={icon} label={label} shortcut={hint} role="option" tabIndex={-1}
        aria-selected={i === active}
        onPointerMove={() => setActive(i)} onClick={() => choose(key)} />
    </div>)}
    {!options.length && <div className="ed-message">没有匹配的块，按 Esc 继续输入</div>}
  </Popover>
}
