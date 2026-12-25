import { Extension } from '@tiptap/react'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { z } from 'zod'
import { uuidv7 } from '../../../../shared/ids'

const blockKey = new PluginKey('editorBlockIds')
const id = z.uuidv7()
export const preserveBlockId = 'hjm:preserveBlockId'

export const BlockIdExtension = Extension.create({
  name: 'blockId',
  addGlobalAttributes() {
    // Include custom top-level nodes contributed by knowledge and database extensions.
    const types = this.extensions.filter(ext => ext.type === 'node' &&
      !['doc', 'text', 'hardBreak', 'mathInline'].includes(ext.name)).map(ext => ext.name)
    return [{
      types,
      attributes: {
        blockId: {
          default: null, keepOnSplit: false,
          // A clipboard fragment always becomes a new identity, even across documents.
          parseHTML: () => null,
          renderHTML: attrs => attrs.blockId ? { 'data-block-id': attrs.blockId } : {}
        }
      }
    }]
  },
  onCreate() {
    this.editor.view.dispatch(this.editor.state.tr.setMeta(blockKey, true).setMeta('addToHistory', false))
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      key: blockKey,
      appendTransaction(transactions, previous, state) {
        if (!transactions.some(tr => tr.docChanged || tr.getMeta(blockKey))) return null
        const tr = state.tr
        const used = new Set<string>()
        const before = new Map<string, number>()
        const owners = new Map<string, number>()
        const converted = transactions.find(change => change.getMeta(preserveBlockId))?.getMeta(preserveBlockId)
        // In a paste before the original, the original owns the ID, even though
        // the duplicate is visited first. Avoid repeated nodeAt scans on long pages.
        previous.doc.forEach((node, pos) => {
          if (node.attrs.blockId) before.set(node.attrs.blockId,
            transactions.reduce((offset, change) => change.mapping.map(offset, 1), pos))
        })
        state.doc.forEach((node, pos) => {
          const key = node.attrs.blockId
          if (key && (!owners.has(key) || before.get(key) === pos)) owners.set(key, pos)
        })
        state.doc.descendants((node, pos, parent) => {
          const top = parent === state.doc
          let key = node.attrs.blockId
          if (!top && node.type.name !== 'heading' && node.type.name !== 'tocBlock') {
            if (key && used.has(key)) tr.setNodeAttribute(pos, 'blockId', null)
            return !node.isTextblock
          }
          // Wrapping a paragraph in a list, quote, callout etc. transfers its
          // identity to the wrapper. A lift can then take it back again.
          if (top && !key) {
            let child = node.firstChild
            while (child && !child.attrs.blockId) child = child.firstChild
            const inherited = converted?.pos === pos ? converted.id : child?.attrs.blockId
            if (before.has(inherited) && !owners.has(inherited)) key = inherited
          }
          if (typeof key !== 'string' || !id.safeParse(key).success || used.has(key) ||
            (owners.has(key) && owners.get(key) !== pos)) key = uuidv7()
          if (key !== node.attrs.blockId) tr.setNodeAttribute(pos, 'blockId', key)
          used.add(key)
          return !node.isTextblock
        })
        return tr.docChanged ? tr : null
      }
    })]
  }
})
