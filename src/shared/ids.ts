import { generateKeyBetween } from 'fractional-indexing'

const randomMask = (1n << 74n) - 1n
const lowMask = (1n << 62n) - 1n

/** RFC 9562 v7. Increment the 74 random bits during bursts and clock rollback. */
export function createIdGenerator(now: () => number = Date.now): () => string {
  let timestamp = -1
  let random = 0n
  return () => {
    const ms = now()
    if (ms > timestamp) {
      timestamp = ms
      const [high, low] = globalThis.crypto.getRandomValues(new BigUint64Array(2))
      random = ((high! << 64n) | low!) & randomMask
    } else if (++random > randomMask) {
      timestamp++
      random = 0n
    }
    const bits = (BigInt(timestamp) << 80n) | (7n << 76n) | ((random >> 62n) << 64n)
      | (2n << 62n) | (random & lowMask)
    const hex = bits.toString(16).padStart(32, '0')
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
  }
}

export const uuidv7 = createIdGenerator()

/** Ranks use SQLite BINARY / JavaScript code-unit ordering, never localeCompare. */
export function rankBetween(before: string | null = null, after: string | null = null): string {
  if (before !== null && after !== null && before >= after) throw new RangeError('文档顺序无效')
  return generateKeyBetween(before, after)
}
