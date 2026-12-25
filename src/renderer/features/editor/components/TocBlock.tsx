import { useEffect, useRef, useState } from 'react'
import { NodeViewWrapper, type EditorEvents, type ReactNodeViewProps } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { ArrowDownRight, ListTree } from 'lucide-react'
import { extractNodeText, type OutlineHeading } from '../../../../shared/contracts/editor'
import { revealBlock, scrollBehavior } from '../navigation'

export function tocHeadings(doc: PMNode) {
  const headings: OutlineHeading[] = []
  doc.descendants((node, position) => {
    const { level, blockId } = node.attrs
    if (node.type.name === 'heading' && (level === 1 || level === 2 || level === 3) && blockId) {
      headings.push({ level, blockId, position, text: extractNodeText(node.toJSON()) })
    }
    return !node.isTextblock
  })
  return headings
}

export function TocBlock({ editor }: ReactNodeViewProps) {
  const [headings, setHeadings] = useState(() => tocHeadings(editor.state.doc))
  const frame = useRef(0)
  useEffect(() => {
    function update() {
      const next = tocHeadings(editor.state.doc)
      setHeadings(old => old.length === next.length && old.every((item, i) => {
        const current = next[i]!
        return current.blockId === item.blockId && current.level === item.level &&
          current.text === item.text && current.position === item.position
      }) ? old : next)
    }
    // A mirrored snapshot from the other pane deliberately suppresses 'update'.
    function mirror({ transaction }: EditorEvents['transaction']) {
      if (transaction.docChanged && transaction.getMeta('preventUpdate')) update()
    }
    update()
    editor.on('update', update)
    editor.on('transaction', mirror)
    return () => {
      cancelAnimationFrame(frame.current)
      editor.off('update', update)
      editor.off('transaction', mirror)
    }
  }, [editor])

  function jump(heading: OutlineHeading) {
    const target = editor.view.nodeDOM(heading.position)
    if (!(target instanceof HTMLElement) || editor.state.doc.nodeAt(heading.position)?.attrs.blockId !== heading.blockId) return
    revealBlock(target)
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      if (!target.isConnected) return
      const behavior = scrollBehavior()
      target.scrollIntoView({ block: 'center', behavior })
      target.animate([{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'transparent' }],
        { duration: behavior === 'instant' ? 400 : 1450, easing: 'ease-in' })
    })
  }

  return <NodeViewWrapper as="nav" aria-label="文章目录" className="ed-card ed-toc" contentEditable={false}>
    <div className="ed-toc-title"><ListTree size={15} />目录</div>
    {headings.length ? headings.map(heading =>
      <button type="button" key={heading.blockId} data-level={heading.level} onClick={() => jump(heading)}>
        <span>{heading.text.trim() || '未命名标题'}</span><ArrowDownRight size={14} />
      </button>) : <div className="ed-toc-hint">输入 # 添加标题后，目录将自动生成</div>}
  </NodeViewWrapper>
}
