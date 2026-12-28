import { Extension, Mark } from '@tiptap/react'

export const blockTones = ['note', 'info', 'tip', 'warn', 'danger'] as const
export const textTones = ['muted', ...blockTones] as const
export type BlockTone = typeof blockTones[number]
export type Tone = typeof textTones[number]
export const toneLabels: Record<Tone, string> = {
  muted: '浅墨灰', note: '暖陶琥珀', info: '雾蓝', tip: '青苔绿', warn: '麦黄', danger: '蔷薇红'
}

export const tonedBlocks = [
  'paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'callout', 'toggleBlock'
]

function isTextTone(value: unknown): value is Tone {
  return textTones.some(tone => tone === value)
}
function isBlockTone(value: unknown): value is BlockTone {
  return blockTones.some(tone => tone === value)
}

export const TextTone = Mark.create({
  name: 'textTone',
  addAttributes: () => ({
    tone: {
      default: 'muted',
      validate(value: unknown) {
        if (!isTextTone(value)) throw new RangeError('无效的文字颜色')
      },
      parseHTML: element => element.getAttribute('data-text-tone'),
      renderHTML: attrs => isTextTone(attrs.tone) ? { 'data-text-tone': attrs.tone } : {}
    }
  }),
  parseHTML: () => [{
    tag: 'span[data-text-tone]',
    getAttrs: element => isTextTone(element.getAttribute('data-text-tone')) ? null : false
  }],
  renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, 0]
})

export const BlockToneExtension = Extension.create({
  name: 'blockTone',
  addGlobalAttributes: () => [{
    types: tonedBlocks,
    attributes: {
      bgTone: {
        default: null,
        validate(value: unknown) {
          if (value !== null && !isBlockTone(value)) throw new RangeError('无效的块底色')
        },
        parseHTML: element => {
          const value = element.getAttribute('data-bg-tone')
          return isBlockTone(value) ? value : null
        },
        renderHTML: attrs => isBlockTone(attrs.bgTone) ? { 'data-bg-tone': attrs.bgTone } : {}
      }
    }
  }]
})
