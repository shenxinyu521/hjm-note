import { useState } from 'react'
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState, type ReactNodeViewProps } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { common, createLowlight } from 'lowlight'
import { motion, useReducedMotion } from 'motion/react'
import { Check, ChevronDown, ListOrdered, Search, WrapText } from 'lucide-react'
import { SPRING_SNAPPY } from '../../../motion'
import { CopyButton } from '../components/CopyButton'
import { isComposing, Popover } from '../components/Popover'

// Keep fence names and highlighter aliases together. All are included in common.
export const codeLanguages = [
  ['TypeScript', 'typescript', 'ts'], ['TSX', 'tsx'], ['JavaScript', 'javascript', 'js'], ['JSX', 'jsx'],
  ['Python', 'python', 'py'], ['Rust', 'rust', 'rs'], ['Go', 'go', 'golang'], ['Swift', 'swift'],
  ['Java', 'java'], ['Kotlin', 'kotlin', 'kt'], ['C', 'c'], ['C++', 'cpp', 'c++'], ['C#', 'csharp', 'c#', 'cs'],
  ['PHP', 'php'], ['Ruby', 'ruby', 'rb'], ['Lua', 'lua'], ['SQL', 'sql'], ['GraphQL', 'graphql', 'gql'],
  ['Bash', 'bash', 'sh'], ['Shell', 'shell', 'console'], ['JSON', 'json'], ['YAML', 'yaml', 'yml'], ['INI', 'ini'],
  ['Markdown', 'markdown', 'md'], ['HTML', 'html'], ['XML', 'xml'], ['CSS', 'css'], ['SCSS', 'scss'],
  ['Diff', 'diff', 'patch'], ['Plaintext', 'plaintext', 'txt', 'text']
] as const

// ProseMirror nodes are immutable. Share the offsets between the node view
// and the decorations, including when edits elsewhere move this code block.
const offsets = new WeakMap<PMNode, number[]>()
function lineStarts(node: PMNode) {
  const cached = offsets.get(node)
  if (cached) return cached
  const starts = [0]
  const text = node.textContent
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  offsets.set(node, starts)
  return starts
}

function CodeBlock({ editor, node, updateAttributes }: ReactNodeViewProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [query, setQuery] = useState('')
  const editable = useEditorState({ editor, selector: ({ editor }) => editor.isEditable })
  const language: string = node.attrs.language || 'plaintext'
  const digits = node.attrs.showLineNumbers ? Math.max(3, String(lineStarts(node).length).length) : 0
  const selected = codeLanguages.find(([, ...names]) => names.some(name => name === language.toLowerCase()))
  const matches = codeLanguages.filter(names => names.some(name => name.toLowerCase().includes(query.trim().toLowerCase())))
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  function choose(name: string) {
    if (!editor.isEditable || editor.view.composing) return
    updateAttributes({ language: name })
    setAnchor(null)
    editor.commands.focus()
  }
  return <NodeViewWrapper className="ed-card ed-code" data-line-numbers={node.attrs.showLineNumbers}
    data-wrap-lines={node.attrs.wrapLines} style={digits ? { '--ed-line-width': digits + 'ch' } : undefined}>
    <div contentEditable={false} className="ed-code-tools">
      <button type="button" className="ed-language" disabled={!editable} aria-label="代码语言" aria-expanded={!!anchor}
        onClick={event => { setAnchor(anchor ? null : event.currentTarget); setQuery('') }}>
        {selected?.[0] ?? language}
        {editable && <ChevronDown size={12} />}
      </button>
      <div className="ed-tool-group ed-reveal">
        {editable && ([
          ['showLineNumbers', '显示行号', ListOrdered], ['wrapLines', '自动换行', WrapText]
        ] as const).map(([key, label, Icon]) => <motion.button key={key} type="button" className="ed-tool"
          aria-label={label} aria-pressed={node.attrs[key]} title={label} transition={transition}
          whileTap={reduced ? undefined : { scale: .97 }} onMouseDown={event => event.preventDefault()}
          onClick={() => {
            if (editor.isEditable && !editor.view.composing) updateAttributes({ [key]: !node.attrs[key] })
          }}>
          <motion.span initial={false} animate={{ scale: reduced || !node.attrs[key] ? 1 : 1.08 }} transition={transition}>
            <Icon size={14} />
          </motion.span>
        </motion.button>)}
        <CopyButton label="复制代码" text={() => node.textContent} />
      </div>
      <Popover label="选择代码语言" anchor={editable ? anchor : null} focusFirst className="ed-languages" onDismiss={() => setAnchor(null)}>
        <label className="ed-field"><Search size={14} />
          <input value={query} placeholder="搜索语言" aria-label="搜索语言" onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (isComposing(event.nativeEvent)) return
              if (event.key === 'Enter' && matches[0]) {
                event.preventDefault()
                choose(matches[0][1])
              }
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                event.currentTarget.closest('.ed-pop')?.querySelector('button')?.focus()
              }
            }} />
        </label>
        <div className="ed-micro">代码语言</div>
        {matches.map(option => <button type="button" key={option[1]} className="ed-item" onClick={() => choose(option[1])}>
          {option[0]}{selected === option && <Check size={14} />}
        </button>)}
        {!matches.length && <div className="ed-message">没有匹配的语言</div>}
      </Popover>
    </div>
    <pre spellCheck={false}><NodeViewContent<'code'> as="code" className={'language-' + language} /></pre>
  </NodeViewWrapper>
}

const lineKey = new PluginKey<DecorationSet>('codeLineNumbers')

/** A widget at each logical line start follows native wrapping, syntax spans
 * and font changes without measuring text or adding numbers to the document. */
export function codeLineNumbers(doc: PMNode): DecorationSet {
  const widgets: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock' || !node.attrs.showLineNumbers) return !node.isTextblock
    lineStarts(node).forEach((start, index) => {
      const number = String(index + 1)
      widgets.push(Decoration.widget(pos + 1 + start, () => {
        const gutter = document.createElement('span')
        gutter.className = 'ed-line-number'
        gutter.setAttribute('aria-hidden', 'true')
        gutter.dataset.line = number
        return gutter
      }, { side: -1, key: 'line-' + number, marks: [], ignoreSelection: true }))
    })
    return false
  })
  return DecorationSet.create(doc, widgets)
}

export const CodeBlockNode = CodeBlockLowlight.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      showLineNumbers: {
        default: false, validate: 'boolean',
        parseHTML: element => element.getAttribute('data-line-numbers') === 'true',
        renderHTML: attrs => attrs.showLineNumbers ? { 'data-line-numbers': 'true' } : {}
      },
      wrapLines: {
        default: false, validate: 'boolean',
        parseHTML: element => element.getAttribute('data-wrap-lines') === 'true',
        renderHTML: attrs => attrs.wrapLines ? { 'data-wrap-lines': 'true' } : {}
      }
    }
  },
  addProseMirrorPlugins() {
    return [...this.parent?.() ?? [], new Plugin<DecorationSet>({
      key: lineKey,
      state: {
        init: (_, state) => codeLineNumbers(state.doc),
        apply: (tr, set) => tr.docChanged ? codeLineNumbers(tr.doc) : set
      },
      props: { decorations: state => lineKey.getState(state) }
    })]
  },
  addNodeView: () => ReactNodeViewRenderer(CodeBlock, { contentDOMElementTag: 'span' })
}).configure({
  lowlight: createLowlight(common), defaultLanguage: 'plaintext', enableTabIndentation: true, tabSize: 2
})
