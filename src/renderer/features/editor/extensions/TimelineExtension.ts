import { Extension } from '@tiptap/react'
import type { Node as PMNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const pluginKey = new PluginKey<DecorationSet>('timeline')
const timePattern = /^(\d{2}:\d{2})(?:\s*)$/
const tagPattern = /(?:^|[\s\u3000])([#＃][\p{L}\p{M}\p{N}_-]{1,40})(?=$|[\s\u3000,，。、；;!?！？])/gu
const CARD_CHAR_THRESHOLD = 36

interface TimeMatch {
  from: number
  to: number
  text: string
}

function leadingTimestamp(item: PMNode, itemPos: number): TimeMatch | null {
  const first = item.firstChild
  if (!first || first.type.name !== 'paragraph' || first.childCount === 0) return null
  const head = first.firstChild
  if (!head || !head.isText || !head.text) return null
  const bold = head.marks.some(mark => mark.type.name === 'bold')
  if (!bold) return null
  const match = timePattern.exec(head.text)
  if (!match) return null
  const from = itemPos + 2 // listItem (+1) -> paragraph (+1)
  return { from, to: from + match[1]!.length, text: match[1]! }
}

function isRichCard(item: PMNode, timeText: string): boolean {
  if (item.childCount > 1) return true
  let hasBreakOrMedia = false
  item.descendants(node => {
    if (node.type.name === 'hardBreak' || node.type.name === 'imageBlock') {
      hasBreakOrMedia = true
      return false
    }
    return true
  })
  if (hasBreakOrMedia) return true
  const raw = item.textContent
  if (raw.includes('\n')) return true
  const body = raw.slice(raw.indexOf(timeText) + timeText.length)
    .replace(tagPattern, ' ')
    .trim()
  return Array.from(body).length > CARD_CHAR_THRESHOLD
}

function collectTagDecorations(item: PMNode, itemPos: number, skipTo: number, out: Decoration[]) {
  item.descendants((node, offset) => {
    if (!node.isText || !node.text) return true
    if (node.marks.some(mark => mark.type.name === 'code' || mark.type.name === 'link')) return true
    const base = itemPos + 1 + offset
    tagPattern.lastIndex = 0
    for (let match = tagPattern.exec(node.text); match; match = tagPattern.exec(node.text)) {
      const token = match[1]!
      const start = base + match.index + match[0].length - token.length
      const end = start + token.length
      if (start >= skipTo) out.push(Decoration.inline(start, end, { class: 'ed-timeline-tag' }))
    }
    return true
  })
}

export function buildTimelineDecorations(doc: PMNode): DecorationSet {
  const decorations: Decoration[] = []
  let attachFollowingImages = false
  let afterHeading = false
  let pendingSpacers: Array<{ from: number; to: number }> = []

  doc.forEach((node, pos) => {
    if (node.type.name === 'imageBlock' && attachFollowingImages) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'ed-timeline-attachment' }))
      return
    }
    attachFollowingImages = false
    if (node.type.name === 'heading') {
      afterHeading = true
      pendingSpacers = []
      return
    }
    if (afterHeading && node.type.name === 'paragraph' && node.textContent.trim().length === 0 &&
      (node.childCount === 0 || (node.childCount === 1 && node.firstChild?.isText))) {
      pendingSpacers.push({ from: pos, to: pos + node.nodeSize })
      return
    }
    if (node.type.name !== 'bulletList' || node.childCount === 0) {
      afterHeading = false
      pendingSpacers = []
      return
    }

    const entries: Array<{ item: PMNode; pos: number; time: TimeMatch | null; empty: boolean }> = []
    let stamped = 0
    let invalid = false
    node.forEach((item, offset) => {
      if (item.type.name !== 'listItem') {
        invalid = true
        return
      }
      const itemPos = pos + 1 + offset
      const time = leadingTimestamp(item, itemPos)
      const empty = item.textContent.trim().length === 0 && item.childCount === 1
      if (time) stamped++
      else if (!empty) invalid = true
      entries.push({ item, pos: itemPos, time, empty })
    })
    if (invalid || stamped === 0) {
      afterHeading = false
      pendingSpacers = []
      return
    }

    for (const spacer of pendingSpacers) {
      decorations.push(Decoration.node(spacer.from, spacer.to, { class: 'ed-timeline-spacer' }))
    }
    afterHeading = false
    pendingSpacers = []

    decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'ed-timeline-list' }))
    for (const { item, pos: itemPos, time } of entries) {
      if (time) {
        const card = isRichCard(item, time.text)
        decorations.push(Decoration.node(itemPos, itemPos + item.nodeSize, {
          class: 'ed-timeline-item',
          ...(card && { 'data-card': 'true' })
        }))
        decorations.push(Decoration.inline(time.from, time.to, { class: 'ed-timeline-time' }))
        collectTagDecorations(item, itemPos, time.to, decorations)
      } else {
        decorations.push(Decoration.node(itemPos, itemPos + item.nodeSize, {
          class: 'ed-timeline-item',
          'data-draft': 'true'
        }))
      }
    }
    attachFollowingImages = true
  })

  return DecorationSet.create(doc, decorations)
}

export const TimelineExtension = Extension.create({
  name: 'timeline',
  addProseMirrorPlugins() {
    return [new Plugin<DecorationSet>({
      key: pluginKey,
      state: {
        init: (_, state) => buildTimelineDecorations(state.doc),
        apply: (tr, set, _, nextState) => tr.docChanged ? buildTimelineDecorations(nextState.doc) : set
      },
      props: {
        decorations: state => pluginKey.getState(state) ?? DecorationSet.empty
      }
    })]
  }
})
