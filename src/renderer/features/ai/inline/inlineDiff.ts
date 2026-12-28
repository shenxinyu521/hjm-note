export interface InlineDiffPart {
  kind: 'equal' | 'remove' | 'add'
  text: string
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const words = (value: string) => Array.from(segmenter.segment(value), token => token.segment)
const paragraphs = (value: string) => value.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? []

/** Align paragraphs first so a repeated word can't jump across an unchanged paragraph.
 * Only changed runs need word segmentation. Whitespace and line endings are original
 * slices, so either input can be reconstructed exactly from the result. */
export function inlineDiff(original: string, result: string): InlineDiffPart[] {
  const parts: InlineDiffPart[] = []
  let budget = 1_000_000 // Bound the LCS tables to 2 MB even for a full 24k rewrite.

  function push(kind: InlineDiffPart['kind'], text: string) {
    if (!text) return
    const last = parts.at(-1)
    if (last?.kind === kind) last.text += text
    else parts.push({ kind, text })
  }

  function align(a: string[], b: string[], refine: boolean) {
    let left = 0
    let right = 0
    let endA = a.length
    let endB = b.length
    while (left < endA && right < endB && a[left] === b[right]) { left++; right++ }
    push('equal', a.slice(0, left).join(''))
    while (left < endA && right < endB && a[endA - 1] === b[endB - 1]) { endA--; endB-- }

    function change(i: number, j: number) {
      const removed = a.slice(left, i).join('')
      const added = b.slice(right, j).join('')
      if (refine && removed && added) align(words(removed), words(added), false)
      else {
        push('remove', removed)
        push('add', added)
      }
    }

    const rows = endA - left + 1
    const cols = endB - right + 1
    if (rows > 1 && cols > 1 && rows * cols <= budget) {
      budget -= rows * cols
      const length = new Uint16Array(rows * cols)
      const offset = left * cols + right
      for (let i = endA - 1; i >= left; i--) {
        for (let j = endB - 1; j >= right; j--) {
          const at = i * cols + j - offset
          length[at] = a[i] === b[j] ? 1 + length[at + cols + 1]!
            : Math.max(length[at + cols]!, length[at + 1]!)
        }
      }
      let i = left
      let j = right
      while (i < endA && j < endB) {
        const at = i * cols + j - offset
        if (a[i] === b[j]) {
          change(i, j)
          push('equal', a[i]!)
          left = ++i
          right = ++j
        } else if (length[at + cols]! >= length[at + 1]!) i++
        else j++
      }
    }
    change(endA, endB)
    push('equal', a.slice(endA).join(''))
  }

  if (original === result) push('equal', original)
  else align(paragraphs(original), paragraphs(result), true)
  return parts
}
