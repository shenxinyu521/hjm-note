import { useEffect, useState } from 'react'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { common, createLowlight } from 'lowlight'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, ChevronDown, Copy, Search, TriangleAlert } from 'lucide-react'
import { SPRING_SNAPPY } from '../../../motion'
import { isComposing, Popover } from '../components/Popover'

const languages = [
  'TypeScript', 'JavaScript', 'Python', 'Rust', 'Go', 'SQL', 'Bash', 'JSON', 'Markdown', 'HTML', 'CSS', 'Plaintext'
]

function CodeBlock({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const [feedback, setFeedback] = useState<'copied' | 'failed' | null>(null)
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const language: string = node.attrs.language || 'plaintext'
  const matches = languages.filter(name => name.toLowerCase().includes(query.trim().toLowerCase()))
  const reduced = useReducedMotion()
  useEffect(() => {
    if (!feedback) return
    const timeout = setTimeout(() => setFeedback(null), 1600)
    return () => clearTimeout(timeout)
  }, [feedback])
  function choose(name: string) {
    updateAttributes({ language: name.toLowerCase() })
    setAnchor(null)
    editor.commands.focus()
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(node.textContent)
      setFeedback('copied')
    } catch { setFeedback('failed') }
  }
  const Feedback = feedback === 'copied' ? Check : feedback === 'failed' ? TriangleAlert : Copy
  const copyLabel = feedback === 'copied' ? '已复制' : feedback === 'failed' ? '复制失败' : '复制代码'
  return <NodeViewWrapper className="ed-card ed-code">
    <div contentEditable={false} className="ed-code-tools">
      <button type="button" className="ed-language" disabled={!editable} aria-label="代码语言" aria-expanded={!!anchor}
        onClick={event => { setAnchor(anchor ? null : event.currentTarget); setQuery('') }}>
        {languages.find(name => name.toLowerCase() === language) ?? language}
        {editable && <ChevronDown size={12} />}
      </button>
      <button type="button" className="ed-tool ed-reveal" aria-label={copyLabel} title={copyLabel} onClick={copy}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.span key={copyLabel} initial={{ opacity: 0, scale: reduced ? 1 : 0.8 }}
            animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}
            transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
            <Feedback size={14} />
          </motion.span>
        </AnimatePresence>
      </button>
      <Popover label="选择代码语言" anchor={anchor} focusFirst className="ed-languages" onDismiss={() => setAnchor(null)}>
        <label className="ed-field"><Search size={14} />
          <input value={query} placeholder="搜索语言" aria-label="搜索语言" onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (isComposing(event.nativeEvent)) return
              if (event.key === 'Enter' && matches[0]) choose(matches[0])
              if (event.key === 'ArrowDown') event.currentTarget.closest('.ed-pop')?.querySelector('button')?.focus()
            }} />
        </label>
        <div className="ed-micro">代码语言</div>
        {matches.map(name => <button type="button" key={name} className="ed-item" onClick={() => choose(name)}>
          {name}{name.toLowerCase() === language && <Check size={14} />}
        </button>)}
        {!matches.length && <div className="ed-message">没有匹配的语言</div>}
      </Popover>
    </div>
    <pre spellCheck={false}><NodeViewContent<'code'> as="code" className={'language-' + language} /></pre>
  </NodeViewWrapper>
}

export const CodeBlockNode = CodeBlockLowlight.extend({
  addNodeView: () => ReactNodeViewRenderer(CodeBlock, { contentDOMElementTag: 'span' })
}).configure({
  lowlight: createLowlight(common), defaultLanguage: 'plaintext', enableTabIndentation: true, tabSize: 2
})
