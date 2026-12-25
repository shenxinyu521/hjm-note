import { Node, ReactNodeViewRenderer } from '@tiptap/react'
import { uuidv7 } from '../../../../shared/ids'
import { TocBlock } from '../components/TocBlock'

// Generate per insertion, never once in an attribute default. BlockIdExtension
// also supplies the global attribute and repairs pasted or duplicated nodes.
export function createTocBlock() {
  return { type: 'tocBlock', attrs: { blockId: uuidv7() } }
}

export const TocBlockExtension = Node.create({
  name: 'tocBlock', group: 'block', atom: true,
  parseHTML: () => [{ tag: 'nav[data-toc-block]' }],
  renderHTML: ({ HTMLAttributes }) => ['nav', { ...HTMLAttributes, 'data-toc-block': '' }],
  addNodeView: () => ReactNodeViewRenderer(TocBlock)
})
