import { describe, expect, it } from 'vitest'
import {
  computeLineDiff, parseCsvTable, parseFrontmatter, portabilityArgValidators, renderStandaloneHtml, richDocToMarkdown
} from '../../src/shared/contracts/portability'
import { uuidv7 } from '../../src/shared/ids'

describe('line history diff', () => {
  it('numbers equal lines, additions and removals independently in Chinese and English', () => {
    expect(computeLineDiff('序言\r\n昨天\r\n今天', '序言\n明天\n今天\nAfter')).toEqual({
      lines: [
        { kind: 'equal', text: '序言', oldLine: 1, newLine: 1 },
        { kind: 'remove', text: '昨天', oldLine: 2 },
        { kind: 'add', text: '明天', newLine: 2 },
        { kind: 'equal', text: '今天', oldLine: 3, newLine: 3 },
        { kind: 'add', text: 'After', newLine: 4 }
      ], addedCount: 2, removedCount: 1
    })
  })
  it('handles empty, identical, inserted and deleted text including a trailing newline', () => {
    expect(computeLineDiff('', '')).toEqual({ lines: [], addedCount: 0, removedCount: 0 })
    expect(computeLineDiff('A\n', 'A\n').lines.map(l => l.kind)).toEqual(['equal', 'equal'])
    expect(computeLineDiff('', 'A').addedCount).toBe(1)
    expect(computeLineDiff('A', '').removedCount).toBe(1)
    expect(computeLineDiff('A\nC', 'A\nB\nC').lines[1]).toEqual({ kind: 'add', text: 'B', newLine: 2 })
    expect(computeLineDiff('A\nB\nC', 'A\nC').lines[1]).toEqual({ kind: 'remove', text: 'B', oldLine: 2 })
  })
  it('matches a reference edit distance and reconstructs both sides for repeated lines', () => {
    const cases = Array.from({ length: 32 }, (_, i) => i.toString(2).split(''))
    for (const a of cases) for (const b of cases) {
      let costs = [0, ...b.map((_, i) => i + 1)]
      a.forEach((left, i) => {
        const next = [i + 1]
        b.forEach((right, j) => next.push(left === right ? costs[j]! : Math.min(next[j]!, costs[j + 1]!) + 1))
        costs = next
      })
      const result = computeLineDiff(a.join('\n'), b.join('\n'))
      expect(result.addedCount + result.removedCount).toBe(costs.at(-1))
      expect(result.lines.filter(l => l.oldLine).map(l => l.text)).toEqual(a)
      expect(result.lines.filter(l => l.newLine).map(l => l.text)).toEqual(b)
    }
  })
  it('bounds quadratic work and finds distant anchors in a large file', () => {
    const a = Array.from({ length: 20_000 }, (_, i) => String(i))
    const b = ['start', ...a.slice(1, -1), 'end']
    b.splice(5000, 0, '插入')
    const result = computeLineDiff(a.join('\n'), b.join('\n'))
    expect([result.addedCount, result.removedCount]).toEqual([3, 2])
    expect(result.lines.filter(l => l.newLine).map(l => l.text)).toEqual(b)
    const all = computeLineDiff('a\n'.repeat(10_000), 'b\n'.repeat(10_000))
    expect([all.addedCount, all.removedCount]).toEqual([10_000, 10_000])
    const repeat = '- [ ] 待读\n'.repeat(8000)
    const checklist = computeLineDiff('before\n' + repeat + 'A', 'after\n' + repeat + 'B')
    expect([checklist.addedCount, checklist.removedCount]).toEqual([2, 2])
  })
})

describe('portable text formats', () => {
  it('reads BOM, quoted scalars, inline and block sequences, comments and CRLF without evaluating YAML', () => {
    const raw = '\uFEFF---\r\ntitle: "One: #two" # note\r\ntags: ["a,b", \'Bob\'\'s\', 中文]\r\n' +
      'aliases:\r\n  - A\r\n  - "B"\r\n__proto__: safe\r\ncreated: 2026-12-24\r\n---\r\n正文\r\n'
    const { attributes, body } = parseFrontmatter(raw)
    expect(attributes.title).toBe('One: #two')
    expect(attributes.tags).toEqual(['a,b', "Bob's", '中文'])
    expect(attributes.aliases).toEqual(['A', 'B'])
    expect(attributes.created).toBe('2026-12-24')
    expect(attributes.__proto__).toBe('safe')
    expect(body).toBe('正文\r\n')
    for (const text of ['正文\n---\nkey: value', '---\ntitle: missing end', '---more\n---', '---\n普通正文\n---\n后记', '---\n# 小节\n---\n后记']) {
      expect(parseFrontmatter(text)).toEqual({ attributes: {}, body: text })
    }
  })
  it('handles escaped quotes, quoted CRLF, commas, empty fields and a final record with no newline', () => {
    expect(parseCsvTable('\uFEFFName,"姓, 名",备注\r\n"John ""J""","第一行\r\n第二行",\r\n,末尾,""')).toEqual({
      headers: ['Name', '姓, 名', '备注'], rows: [['John "J"', '第一行\r\n第二行', ''], ['', '末尾', '']]
    })
    expect(parseCsvTable('a,b\n1,2\n')).toEqual({ headers: ['a', 'b'], rows: [['1', '2']] })
    expect(parseCsvTable('')).toEqual({ headers: [], rows: [] })
    expect(() => parseCsvTable('a\n"x')).toThrow('引号')
    expect(() => parseCsvTable('a\n"x"y')).toThrow('引号')
  })
  it('serializes the real editor vocabulary, marks, nested lists, tables and knowledge targets', () => {
    const id = uuidv7()
    const text = (value: string) => ({ type: 'text', text: value })
    const p = (value: string) => ({ type: 'paragraph', content: [text(value)] })
    const output = richDocToMarkdown({ type: 'doc', content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ ...text('章'), marks: [{ type: 'bold' }] }] },
      { type: 'callout', attrs: { tone: 'tip' }, content: [p('甲'), p('乙')] },
      { type: 'toggleBlock', attrs: { title: '展开' }, content: [p('内容')] },
      { type: 'columns', content: [{ type: 'column', content: [p('左')] }, { type: 'column', content: [p('右')] }] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [
        p('完成'), { type: 'bulletList', content: [{ type: 'listItem', content: [p('嵌套')] }] }
      ] }] },
      { type: 'orderedList', attrs: { start: 4 }, content: [{ type: 'listItem', content: [p('编号')] }] },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('```')] },
      { type: 'mermaidBlock', attrs: { source: 'A-->B' } },
      { type: 'mathBlock', attrs: { latex: 'a^2' } },
      { type: 'table', content: ['表头', '列|值'].map(value => ({
        type: 'tableRow', content: [{ type: 'tableCell', content: [p(value)] }]
      })) },
      { type: 'imageBlock', attrs: { src: 'hjm-asset://' + id, alt: '图' } },
      { type: 'paragraph', content: [
        { type: 'wikiLink', attrs: { targetTitle: '目标', alias: '别名' } },
        { type: 'mathInline', attrs: { latex: 'x' } },
        { type: 'blockRef', attrs: { targetBlockId: id } }
      ] },
      { type: 'transclusionCard', attrs: { targetTitle: '标题', blockId: uuidv7() } },
      { type: 'transclusionCard', attrs: { targetBlockId: id } }
    ] }, '', new Map([[id, '../assets/a b.png']]))
    for (const part of ['## **章**', '> [!TIP]\n> 甲\n> 乙', '**展开**', '左\n\n右', '- [x] 完成\n  - 嵌套', '4. 编号',
      '````ts\n```\n````', '```mermaid\nA-->B', '$$\na^2\n$$', '| 表头 |\n| --- |\n| 列\\|值 |',
      '![图](../assets/a%20b.png)', '[[目标|别名]]$x$((' + id + '))', '![[标题]]', '!((' + id + '))']) {
      expect(output).toContain(part)
    }
    expect(richDocToMarkdown(null, '原文')).toBe('原文')
    expect(richDocToMarkdown({ type: 'doc', content: [{ type: 'heading', text: 'M0', level: 3 }] }, '')).toBe('### M0')
  })
  it('generates a standalone printable article with inert user text and no external resources', () => {
    const html = renderStandaloneHtml({
      title: '茶 & "</title><script>alert(1)</script>', tags: ["'><img src=x onerror=evil>"], updatedAt: 0,
      theme: 'crisp-light', markdown: [
        '# 古籍', '[[书签]] **粗体** *斜体* `<svg>`', '> 一段话', '- [x] 完成', '  - child',
        '| 名称 | 内容 |', '| --- | --- |', '| 1 | A |', '```html', '</code><script>evil</script>', '```',
        '[不安全](javascript:alert(1)) ![外部](https://outside.example/photo.png)',
        '[文件](file:///etc/passwd) [安全](https://example.org?a=1&b=2)',
        '![内嵌](data:image/png;base64,AAAA)', '![危险](data:image/svg+xml;base64,AAAA)',
        '<iframe src="file:///etc/passwd">', '</style><script>evil()</script>'
      ].join('\n')
    })
    for (const safe of ['@media print', '@page', 'data-theme="crisp-light"', 'default-src \'none\'', '<h2>古籍</h2>',
      '&amp;', '&quot;', '&#39;', '&lt;script&gt;', '<table>', '☑ 完成', '<strong>粗体</strong>', '<blockquote>',
      'href="https://example.org?a=1&amp;b=2"', 'src="data:image/png;base64,AAAA"']) expect(html).toContain(safe)
    expect(html).not.toContain('javascript:')
    expect(html).not.toMatch(/<script|<iframe|<svg|<img src=x|href="(?:javascript|file):|src="https?:|image\/svg/i)
  })
  it('renders multi-megabyte image URLs without overflowing the regular expression stack', () => {
    const data = 'A'.repeat(12 * 1024 * 1024)
    const markdown = '![书\\[二\\]](data:image/png;base64,' + data + ' "图注") [外链](https://example.org/(a))'
    const html = renderStandaloneHtml({ title: '图集', markdown, tags: [], updatedAt: 0 })
    expect(html.includes('<img src="data:image/png;base64,')).toBe(true)
    expect(html.endsWith(' alt="书[二]"><small>图注</small> <a rel="noreferrer noopener" ' +
      'href="https://example.org/(a)">外链</a></p>\n</article></body></html>')).toBe(true)
  })
  it('allows only public reasons, typed IDs, local paths and known formats', () => {
    const docId = uuidv7()
    expect(portabilityArgValidators['history:create'].parse([{ docId, label: ' 初稿 ' }])[0].label).toBe('初稿')
    expect(portabilityArgValidators['history:create'].safeParse([{ docId, reason: 'pre_restore' }]).success).toBe(false)
    expect(portabilityArgValidators['history:get'].safeParse(['../test']).success).toBe(false)
    expect(portabilityArgValidators['history:restore'].safeParse([docId, true]).success).toBe(false)
    expect(portabilityArgValidators['portability:importFolder'].safeParse([{ sourceDir: 'https://host/' }]).success).toBe(false)
    expect(portabilityArgValidators['portability:exportVaultMarkdown'].safeParse([{ targetDir: '/x\0y' }]).success).toBe(false)
    expect(portabilityArgValidators['portability:exportDocument'].safeParse([{ docId, format: 'js', targetPath: '/a' }]).success).toBe(false)
  })
})
