import { describe, expect, it } from 'vitest'
import { createIdGenerator, rankBetween, uuidv7 } from '../../src/shared/ids'
import { displayTitle, localDateKey, outline, parseLine, wordCount } from '../../src/shared/text'
import { parseArgs } from '../../src/shared/validation'

describe('shared primitives', () => {
  it('generates monotone RFC 9562 UUIDv7 across bursts and clock rollback', () => {
    let now = 1_760_000_000_000
    const next = createIdGenerator(() => now)
    const all = Array.from({ length: 10_000 }, () => next())
    expect(new Set(all).size).toBe(all.length)
    expect(all).toEqual([...all].sort())
    expect(all[0]).toMatch(/^[a-f\d]{8}-[a-f\d]{4}-7[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/)
    expect(parseInt(all[0]!.replaceAll('-', '').slice(0, 12), 16)).toBe(now)
    now -= 2000
    const rolled = next()
    expect(rolled > all.at(-1)!).toBe(true)
    now += 3000
    expect(next() > rolled).toBe(true)
  })

  it('generates ranks before, after and repeatedly between adjacent siblings', () => {
    const a = rankBetween()
    const b = rankBetween(a)
    let right = b
    for (let i = 0; i < 200; i++) {
      const middle = rankBetween(a, right)
      expect(a < middle && middle < right).toBe(true)
      right = middle
    }
    expect(rankBetween(null, a) < a).toBe(true)
    expect(() => rankBetween(b, a)).toThrow()
  })

  it('keeps CJK and English counts, local dates and line offsets consistent', () => {
    expect(wordCount('两篇笔记，Hello SQLite 123!')).toBe(7)
    expect(wordCount(' \n- 👋')).toBe(0)
    expect(localDateKey(new Date(2025, 1, 9, 0, 1))).toBe('2025-02-09')
    expect(parseLine('#标签')).toEqual({ type: 'paragraph', text: '#标签' })
    expect(outline('# 一\n正文\n\n### 二')).toEqual([
      { text: '一', level: 1, index: 0 }, { text: '二', level: 3, index: 3 }
    ])
    expect(displayTitle('  ')).toBe('未命名文档')
    expect(displayTitle(' 标题 ')).toBe('标题')
  })

  it('validates the IPC payload and rejects unknown fields, invalid IDs and out-of-range settings', () => {
    const id = uuidv7()
    expect(parseArgs('documents:create', [{ id, title: '写作' }])).toEqual([{ id, title: '写作' }])
    expect(parseArgs('documents:listTree', [])).toEqual([])
    expect(() => parseArgs('documents:get', ['../'])).toThrow()
    expect(() => parseArgs('documents:update', [id, { rank: 'a0' }])).toThrow()
    expect(() => parseArgs('documents:update', [id, { title: 'bad\0value' }])).toThrow()
    expect(() => parseArgs('settings:update', [{ sidebarWidth: 1200 }])).toThrow()
    expect(() => parseArgs('search:query', ['hello', { limit: -1 }])).toThrow()
    expect(() => parseArgs('vault:switchVault', [''])).toThrow()
  })
})
