import { useState } from 'react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import { Check, Sigma } from 'lucide-react'
import katex from 'katex'
import { isComposing, Popover } from '../components/Popover'

function renderFormula(source: string, displayMode: boolean) {
  if (!source.trim()) return null
  try {
    return katex.renderToString(source, {
      displayMode, throwOnError: true, trust: false, maxSize: 24, maxExpand: 500, strict: 'ignore'
    })
  } catch { return null }
}

function Formula({ node, editor, updateAttributes }: ReactNodeViewProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [draft, setDraft] = useState('')
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const latex: string = node.attrs.latex
  const inline = node.isInline
  const result = renderFormula(latex, !inline)
  const preview = anchor && renderFormula(draft, !inline)
  function apply() {
    if (!preview || !editor.isEditable) return
    updateAttributes({ latex: draft })
    setAnchor(null)
    editor.commands.focus()
  }
  return <NodeViewWrapper as={inline ? 'span' : 'div'} contentEditable={false}
    className={inline ? 'ed-inline-math' : 'ed-card ed-math'}>
    <button type="button" className="ed-equation" disabled={!editable} aria-label={inline ? '编辑行内公式' : '编辑块公式'}
      aria-expanded={!!anchor} onClick={event => { setAnchor(anchor ? null : event.currentTarget); setDraft(latex) }}>
      {result ? <span dangerouslySetInnerHTML={{ __html: result }} /> :
        <span className="ed-muted"><Sigma size={15} /> {latex ? '公式有误，点击修改' : '输入 LaTeX 公式'}</span>}
    </button>
    <Popover anchor={anchor} placement="bottom" focusFirst className="ed-equation-pop"
      label="编辑公式" onDismiss={() => setAnchor(null)}>
      <div className="ed-micro">LaTeX · {inline ? '行内公式' : '块公式'}</div>
      <textarea className="ed-source" rows={2} value={draft} aria-label="LaTeX 公式" placeholder="例如  E = mc^2"
        spellCheck={false} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => {
          if (!isComposing(event.nativeEvent) && event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            apply()
          }
        }} />
      <div className="ed-math-preview" aria-live="polite">
        {preview ? <span dangerouslySetInnerHTML={{ __html: preview }} /> :
          <span className={draft ? 'ed-error' : 'ed-muted'}>{draft ? '暂时无法解析，请检查命令和括号是否配对。' : '公式预览'}</span>}
      </div>
      <div className="ed-row">
        <button className="ed-text-btn" onClick={() => setAnchor(null)}>取消</button>
        <button className="ed-primary" disabled={!preview} onClick={apply}><Check size={14} />完成 <kbd>↵</kbd></button>
      </div>
    </Popover>
  </NodeViewWrapper>
}

function formulaNode(inline: boolean) {
  const tag = inline ? 'span' : 'div'
  return Node.create({
    name: inline ? 'mathInline' : 'mathBlock', group: inline ? 'inline' : 'block', inline, atom: true,
    addAttributes: () => ({ latex: { default: '' } }),
    parseHTML: () => [{ tag: tag + '[data-latex]' }],
    renderHTML: ({ node, HTMLAttributes }) => [tag, { ...HTMLAttributes, 'data-latex': '' }, node.attrs.latex],
    renderText: ({ node }) => node.attrs.latex,
    addNodeView: () => ReactNodeViewRenderer(Formula)
  })
}

export const MathInlineNode = formulaNode(true)
export const MathBlockNode = formulaNode(false)
