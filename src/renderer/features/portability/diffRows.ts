import type { DiffLine } from '../../../shared/contracts/portability'

export interface DiffRow { left?: DiffLine; right?: DiffLine }

/** Align each replacement run without allowing insertions to shift later equal lines. */
export function diffRows(lines: DiffLine[], split: boolean) {
  const rows: DiffRow[] = []
  const changes: number[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.kind === 'equal') {
      rows.push(split ? { left: line, right: line } : { left: line })
      i++
      continue
    }
    changes.push(rows.length)
    const first = rows.length
    let removed = 0
    let added = 0
    while (i < lines.length && lines[i]!.kind !== 'equal') {
      const change = lines[i++]!
      if (!split) rows.push({ left: change })
      else {
        const column = change.kind === 'remove' ? 'left' : 'right'
        const index = first + (column === 'left' ? removed++ : added++)
        const row = rows[index] ??= {}
        row[column] = change
      }
    }
  }
  return { rows, changes }
}
