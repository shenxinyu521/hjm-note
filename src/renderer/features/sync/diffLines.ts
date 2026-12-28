export interface DiffLine {
  kind: 'equal' | 'insert' | 'delete' | 'replace'
  local: string | null
  remote: string | null
  localLine: number | null
  remoteLine: number | null
}

function lines(text: string) {
  return text === '' ? [] : text.replace(/\r\n?/g, '\n').split('\n')
}

/** Last DP row for two ranges, forward or reversed. No quadratic matrix. */
function scores(a: string[], start: number, end: number, b: string[], from: number, to: number, reverse: boolean) {
  const row = new Uint32Array(to - from + 1)
  for (let i = 0; i < end - start; i++) {
    const value = a[reverse ? end - 1 - i : start + i]
    let diagonal = 0
    for (let j = 1; j < row.length; j++) {
      const above = row[j]!
      row[j] = value === b[reverse ? to - j : from + j - 1] ? diagonal + 1 : Math.max(above, row[j - 1]!)
      diagonal = above
    }
  }
  return row
}

/** Hirschberg LCS. Align adjacent removals and insertions on a single visual row. */
export function diffLines(local: string, remote: string): DiffLine[] {
  const a = lines(local)
  const b = lines(remote)
  const result: DiffLine[] = []
  let left = 0
  let right = 0
  function emit(kind: DiffLine['kind']) {
    const i = kind === 'insert' ? null : left++
    const j = kind === 'delete' ? null : right++
    result.push({
      kind, local: i === null ? null : a[i]!, remote: j === null ? null : b[j]!,
      localLine: i === null ? null : i + 1, remoteLine: j === null ? null : j + 1
    })
  }
  function gap(end: number, to: number) {
    while (left < end && right < to) emit('replace')
    while (left < end) emit('delete')
    while (right < to) emit('insert')
  }

  // Anchor only the LCS itself. An edit may straddle a recursive split.
  function anchor(i: number, j: number) {
    gap(i, j)
    emit('equal')
  }
  // Distant edits often leave thousands of common lines in order. If every
  // possible local match fits, the greedy subsequence reaches the LCS upper
  // bound. Otherwise fall back to exact bisection before emitting rows.
  function matchInOrder(start: number, end: number, from: number, to: number) {
    const candidates = new Set(b.slice(from, to))
    const pairs: number[] = []
    let j = from
    for (let i = start; i < end; i++) {
      if (!candidates.has(a[i]!)) continue
      while (j < to && b[j] !== a[i]) j++
      if (j === to) return false
      pairs.push(i, j++)
    }
    for (let k = 0; k < pairs.length; k += 2) anchor(pairs[k]!, pairs[k + 1]!)
    return true
  }
  function splitAt(start: number, mid: number, end: number, from: number, to: number) {
    if ((end - start) * (to - from) > 1_000_000 && matchInOrder(start, end, from, to)) return -1
    const before = scores(a, start, mid, b, from, to, false)
    const after = scores(a, mid, end, b, from, to, true)
    let best = 0
    let split = -1
    for (let j = 0; j <= to - from; j++) {
      const score = before[j]! + after[to - from - j]!
      if (score > best) { best = score; split = from + j }
    }
    return split
  }
  function match(start: number, end: number, from: number, to: number) {
    while (start < end && from < to && a[start] === b[from]) anchor(start++, from++)
    let tail = 0
    while (start < end && from < to && a[end - 1] === b[to - 1]) {
      end--
      to--
      tail++
    }
    if (end - start === 1) {
      for (let j = from; j < to; j++) {
        if (b[j] === a[start]) { anchor(start, j); break }
      }
    } else if (start < end && from < to) {
      const mid = (start + end) >>> 1
      const split = splitAt(start, mid, end, from, to)
      if (split !== -1) {
        match(start, mid, from, split)
        match(mid, end, split, to)
      }
    }
    for (let i = 0; i < tail; i++) anchor(end + i, to + i)
  }
  match(0, a.length, 0, b.length)
  gap(a.length, b.length)
  return result
}
