import { useCallback, useState } from 'react'
import {
  FloatingPortal, autoUpdate, flip, offset, shift, useDismiss, useFloating, useFocus, useHover, useInteractions, useRole
} from '@floating-ui/react'
import { Node, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react'
import { AnimatePresence, motion } from 'motion/react'
import { TextQuote } from 'lucide-react'
import { useWorkspace } from '../../stores/workspaceStore'
import { LinkHoverPreview } from '../workbench/LinkHoverPreview'
import { createPreviewLoader, previewTarget } from '../workbench/linkPreview'
import { getClient, previewText, resolveTarget, sourceLabel, useKnowledgeQuery, type KnowledgeOptions } from './client'
import { TransclusionCard } from './TransclusionCard'
import { PageLabel, usePop } from './ui'

interface Attributes {
  targetDocId?: string
  targetBlockId?: string
  targetTitle?: string
  alias?: string
  excerpt?: string
  blockId?: string
}

function attributes(attrs: Record<string, unknown>): Attributes {
  const read = (key: string) => typeof attrs[key] === 'string' && attrs[key].trim() || undefined
  return {
    targetDocId: read('targetDocId') ?? read('docId'),
    targetBlockId: read('targetBlockId'),
    targetTitle: read('targetTitle') ?? read('title'),
    blockId: read('blockId'), alias: read('alias'), excerpt: read('excerpt')
  }
}

function InlineLink({ attrs, options }: { attrs: Attributes; options: KnowledgeOptions }) {
  const { targetTitle: title, targetDocId: docId, targetBlockId: blockId } = attrs
  const { client, onOpenDocument } = options
  const [open, setOpen] = useState(false)
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: setOpen, placement: 'top-start', strategy: 'fixed',
    whileElementsMounted: autoUpdate, middleware: [offset(8), flip(), shift({ padding: 12 })]
  })
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useHover(context, { delay: { open: 260, close: 80 }, move: false }),
    useFocus(context), useDismiss(context), useRole(context, { role: 'tooltip' })
  ])
  const load = useCallback(() => resolveTarget(getClient(client), { docId, blockId, title })
    .then(value => value ?? null), [blockId, client, docId, title])
  const { data, error } = useKnowledgeQuery(open || blockId ? load : null, client)
  const pop = usePop()
  const label = blockId ? previewText(data?.plainText || attrs.excerpt || '块引用', 22)
    : attrs.alias || (data?.found && sourceLabel(data)) || title || '未命名文档'
  async function jump() {
    try {
      const page = data ?? await load()
      if (page?.found) onOpenDocument(page.docId, page.blockId)
      else setOpen(true)
    } catch {
      setOpen(true)
    }
  }
  return <>
    <span role="link" tabIndex={0} ref={refs.setReference} className={blockId ? 'kn-link kn-ref' : 'kn-link'}
      {...getReferenceProps({ onMouseDown: event => event.preventDefault(), onClick: () => void jump(),
        onKeyDown: event => {
          if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault()
          event.stopPropagation()
          void jump()
        } })}>
      {blockId && <TextQuote size={12} />}<span>{label}</span><sup aria-hidden>↗</sup>
    </span>
    <FloatingPortal root={refs.domReference.current?.closest<HTMLElement>('[role="dialog"]') ?? undefined}>
      <AnimatePresence>{open && <div ref={refs.setFloating} className="kn-floating" style={floatingStyles}
        {...getFloatingProps()}>
        <motion.div {...pop} className="kn-glass kn-preview">
          {data?.found ? <>
            <PageLabel icon={data.docIcon} title={data.docTitle} />
            <p>{previewText(data.plainText, 148) || '页面暂无文字'}</p>
            <small>{data.backlinkCount} 条反向链接</small>
          </> : error || (data === undefined ? '读取预览…' : '找不到引用来源')}
        </motion.div>
      </div>}</AnimatePresence>
    </FloatingPortal>
  </>
}

const loadPreview = createPreviewLoader(id => window.hjmnote.documents.get(id))

function WikiLink({ attrs, options }: { attrs: Attributes; options: KnowledgeOptions }) {
  const page = useWorkspace(state => previewTarget(state.docs, attrs.targetDocId, attrs.targetTitle))
  if (!page) return <InlineLink attrs={attrs} options={options} />
  return <LinkHoverPreview className="kn-link" docId={page.id} loadPreview={() => loadPreview(page)}
    onOpen={(id, split) => {
      if (split) void useWorkspace.getState().openInRightSplit(id)
      else options.onOpenDocument(id)
    }}>
    <span>{attrs.alias || page.title || attrs.targetTitle || '未命名文档'}</span><sup aria-hidden>↗</sup>
  </LinkHoverPreview>
}

function InlineView({ node, extension }: ReactNodeViewProps) {
  const attrs = attributes(node.attrs)
  if (node.type.name === 'blockRef') attrs.targetBlockId ??= attrs.blockId
  const options = extension.options as KnowledgeOptions
  const Link = node.type.name === 'wikiLink' && !attrs.targetBlockId && !options.client ? WikiLink : InlineLink
  return <NodeViewWrapper as="span" contentEditable={false} className="kn-inline">
    <Link attrs={attrs} options={options} />
  </NodeViewWrapper>
}

function CardView({ node, extension }: ReactNodeViewProps) {
  const options = extension.options as KnowledgeOptions
  const attrs = attributes(node.attrs)
  return <NodeViewWrapper contentEditable={false}>
    <TransclusionCard client={options.client} onOpenDocument={options.onOpenDocument} sourceDocId={options.docId}
      sourceBlockId={attrs.blockId} blockId={attrs.targetBlockId} docId={attrs.targetDocId} title={attrs.targetTitle} />
  </NodeViewWrapper>
}

function knowledgeNode(name: 'wikiLink' | 'blockRef' | 'transclusionCard') {
  const card = name === 'transclusionCard'
  const tag = card ? 'div' : 'span'
  const markup = (attrs: Attributes) => {
    const block = attrs.targetBlockId ?? (name === 'blockRef' ? attrs.blockId : undefined)
    const target = attrs.targetTitle ?? attrs.targetDocId ?? ''
    return (card ? '!' : '') + (block ? '((' + block + '))' :
      '[[' + target + (attrs.alias ? '|' + attrs.alias : '') + ']]')
  }
  return Node.create<KnowledgeOptions>({
    name, inline: !card, group: card ? 'block' : 'inline', atom: true, selectable: true, isolating: card,
    addAttributes() {
      const keys = ['targetTitle', 'targetDocId', 'alias', 'targetBlockId', 'excerpt', 'blockId', 'title', 'docId']
      return Object.fromEntries(keys.map(key => {
        const data = 'data-' + key.replace(/[A-Z]/g, ch => '-' + ch.toLowerCase())
        return [key, {
          default: null,
          parseHTML: (element: HTMLElement) => element.getAttribute(data),
          renderHTML: (attrs: Record<string, unknown>) => typeof attrs[key] === 'string' ? { [data]: attrs[key] } : {}
        }]
      }))
    },
    parseHTML: () => [{ tag: tag + '[data-knowledge="' + name + '"]' }],
    renderHTML: ({ node, HTMLAttributes }) =>
      [tag, { ...HTMLAttributes, 'data-knowledge': name }, markup(attributes(node.attrs))],
    renderText: ({ node }) => markup(attributes(node.attrs)),
    addNodeView: () => card ? ReactNodeViewRenderer(CardView) : ReactNodeViewRenderer(InlineView, {
      as: 'span',
      stopEvent: ({ event }) => event.target instanceof Element && !!event.target.closest('.kn-link') &&
        (event.type.startsWith('key') || event.type === 'mousedown')
    })
  })
}

export const WikiLinkNode = knowledgeNode('wikiLink')
export const BlockRefNode = knowledgeNode('blockRef')
export const TransclusionCardNode = knowledgeNode('transclusionCard')
