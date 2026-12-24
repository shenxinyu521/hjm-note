import { useEffect, useId, useState } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { CodeXml, Eye, Waypoints } from 'lucide-react'
import { SPRING_SNAPPY } from '../../../motion'
import { isComposing } from '../components/Popover'

function diagramTheme(dark: boolean) {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string) => style.getPropertyValue('--' + name).trim()
  return {
    darkMode: dark, background: token('bg-canvas'), primaryColor: token('accent-soft'),
    primaryTextColor: token('text-primary'), primaryBorderColor: token('border-strong'),
    secondaryColor: token('bg-hover'), secondaryTextColor: token('text-primary'),
    tertiaryColor: token('bg-sidebar'), tertiaryTextColor: token('text-secondary'),
    lineColor: token('text-secondary'), edgeLabelBackground: token('bg-elevated'),
    fontFamily: token('font-ui'), fontSize: '14px'
  }
}

function MermaidBlock({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const [sourceVisible, setSourceVisible] = useState(false)
  const [preview, setPreview] = useState<string | null>()
  const [theme, setTheme] = useState(document.documentElement.dataset.theme)
  const reduced = useReducedMotion()
  const id = 'diagram-' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const source: string = node.attrs.source

  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const { render } = await import('mermaid')
        const { svg } = await render(id, source, {
          config: { theme: 'base', themeVariables: diagramTheme(theme === 'deep-obsidian'), securityLevel: 'strict' }
        })
        // Isolate the generated SVG from the editor DOM, event handlers and document CSS.
        if (!cancelled) setPreview('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg))
      } catch {
        if (!cancelled) setPreview(null)
      }
    }, 180)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [id, source, theme])

  return <NodeViewWrapper className="ed-card ed-mermaid" contentEditable={false}>
    <div className="ed-mermaid-head">
      <Waypoints size={15} /> Mermaid
      <button className="ed-text-btn" aria-expanded={sourceVisible} onClick={() => setSourceVisible(!sourceVisible)}>
        {sourceVisible ? <Eye size={14} /> : <CodeXml size={14} />}{sourceVisible ? '预览' : '源码'}
      </button>
    </div>
    <AnimatePresence initial={false}>
      {sourceVisible && <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }}
        exit={{ opacity: 0, height: 0 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
        <textarea className="ed-source" aria-label="Mermaid 源码" spellCheck={false} rows={5} readOnly={!editable}
          value={source} onChange={event => updateAttributes({ source: event.target.value })}
          onKeyDown={event => {
            event.stopPropagation()
            if (!isComposing(event.nativeEvent) && event.key === 'Escape') setSourceVisible(false)
          }} />
      </motion.div>}
    </AnimatePresence>
    <div className="ed-diagram" aria-live="polite">
      {preview ? <img src={preview} alt="Mermaid 图表" /> :
        <span className={preview === null ? 'ed-error' : 'ed-muted'}>
          {preview === null ? '图表语法有误，请在源码中检查节点和连线。' : '正在绘制图表…'}
        </span>}
    </div>
  </NodeViewWrapper>
}

export const MermaidBlockNode = Node.create({
  name: 'mermaidBlock', group: 'block', atom: true,
  addAttributes: () => ({ source: { default: 'flowchart LR\n  A[灵感] --> B[笔记]\n  B --> C[知识库]' } }),
  parseHTML: () => [{ tag: 'div[data-mermaid]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['div', { ...HTMLAttributes, 'data-mermaid': '' }, node.attrs.source],
  renderText: ({ node }) => node.attrs.source,
  addNodeView: () => ReactNodeViewRenderer(MermaidBlock)
})
