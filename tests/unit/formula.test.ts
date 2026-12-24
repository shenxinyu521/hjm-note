import { describe, expect, it } from 'vitest'
import { evaluateFormula, type FormulaContext } from '../../src/shared/formula/evaluator'
import { parseFormula, propertyReferences, renamePropertyReferences } from '../../src/shared/formula/parser'

function value(expression: string, context?: FormulaContext) {
  const result = evaluateFormula(expression, context)
  if (!result.ok) throw new Error(result.error)
  return result.value
}

describe('formula grammar and safe evaluation', () => {
  it.each([
    ['1 + 2 * 3 - (22 % 4)', 5], ['24 / 4 / 3', 2], ['-(-.25e2) * 2', 50],
    ['true or false and false', true], ['not (1 > 2) and 3 >= 3 and 1 < 2 and 1 <= 1', true],
    ['null == null and 1 != "1"', true], ['"or" + "+" + "not"', 'or+not'],
    ['if(true, "保留", 1 / 0)', '保留'], ['false and prop("missing")', false],
    ['true or 3 % 0', true], ['coalesce(null, "", false, 1 / 0)', false],
    ['coalesce("", null, 0, 1)', 0], ['coalesce(null, "")', null],
    ['empty(null) and empty("") and not empty(0) and not empty(false)', true],
    ['concat(upper("hjm"), "·", lower("NOTE"), 2, null)', 'HJM·note2'],
    ['slice("书📚屋", 1, 2)', '📚'], ['slice("书📚屋", -2)', '📚屋'],
    ['length("书📚屋")', 3], ['contains("结构化笔记", "笔记")', true],
    ['replace("a.b.c", ".", "$&")', 'a$&b$&c'],
    [String.raw`concat('it\'s', "\n", "\u7b14\"")`, 'it\'s\n笔"'],
    ['round(3.14159, 2)', 3.14], ['round(125.1, -1)', 130],
    ['abs(floor(-1.5)) + ceil(2.1)', 5], ['min(2, 3, 1) + max(3, 8, 4)', 9]
  ] as const)('evaluates %s', (expression, expected) => expect(value(expression)).toEqual(expected))

  it('resolves labels, arrays and formula dependencies, and caches repetitions per evaluation', () => {
    const context = {
      properties: { 完成: false, 状态: '进行中', 标签: ['桌面', '文档'] },
      formulas: { 进度: 'if(prop("完成"), "100%", if(prop("状态") == "进行中", "50%", "0%"))' }
    }
    expect(value('prop("进度")', context)).toBe('50%')
    expect(value('contains(prop("标签"), "文档") and length(prop("标签")) == 2', context)).toBe(true)
    expect(value('slice(prop("标签"), 1)', context)).toEqual(['文档'])
    let resolutions = 0
    expect(value('prop("x") + prop("x")', { getProperty: () => ++resolutions })).toBe(2)
  })

  it('handles local dates, leap years, time units, and a stable clock', () => {
    const now = new Date(2024, 1, 29, 19, 3, 9)
    expect(value('now()', { now })).toBe(now.toISOString())
    expect(value('formatDate(now(), "YYYY年MM月DD日 HH:mm:ss")', { now })).toBe('2024年02月29日 19:03:09')
    expect(value('formatDate("2024-02-29", "yyyy-MM-dd")')).toBe('2024-02-29')
    expect(value('dateBetween("2024-03-01", "2024-02-28", "days")')).toBe(2)
    expect(value('dateBetween("2024-01-01", "2024-01-16", "week")')).toBe(-2)
    expect(value('dateBetween("2025-06-03", "2024-02-04", "months")')).toBe(15)
    expect(value('dateBetween("2025-06-03", "2024-02-04", "years")')).toBe(1)
    expect(value('dateBetween(7200000, 0, "hours")')).toBe(2)
    expect(value('dateBetween(7200000, 0, "minutes")')).toBe(120)
    expect(value('dateBetween(7200000, 0, "seconds")')).toBe(7200)
  })

  it('renames only property accesses, including escaped quotes and duplicate references', () => {
    const source = `concat('旧', prop( "旧" ), prop('旧'), prop("保留"))`
    const renamed = renamePropertyReferences(source, '旧', '新"名')
    expect(value(renamed, { properties: { '新"名': '新', 保留: '尾' } })).toBe('旧新新尾')
    expect(propertyReferences(parseFormula(renamed)).map(ref => ref.name).sort()).toEqual(['保留', '新"名', '新"名'])
  })

  it.each([
    '', '1+', '3 4', '(1 + 4', '"abc', '1e999', '1e308 * 100', '3 / 0', '4 % 0', 'foo(1)', 'prop(1)',
    'if(true, 1)', 'round(1, 1.2)', 'prop("missing")', 'sqrt(9)', 'null < 1', String.raw`"\q"`,
    'formatDate("2025-02-29", "DD")', 'dateBetween(now(), now(), "centuries")',
    'globalThis.process.exit()', 'constructor("return 1")()', 'eval("1+1")', 'new Function("x")',
    'prop("constructor")', 'prop("__proto__")', '1;throw 1', '({}).constructor', '1["__proto__"]'
  ])('rejects malformed or unsafe input without throwing: %s', source => {
    expect(evaluateFormula(source, { properties: {} })).toEqual({ ok: false, error: expect.any(String) })
  })

  it('bounds work, nesting, expansion and cycles without executing unused dependencies', () => {
    expect(evaluateFormula('1 + 2', { maxSteps: 2 })).toMatchObject({ ok: false, error: expect.stringContaining('步数') })
    expect(evaluateFormula('('.repeat(100) + '1' + ')'.repeat(100))).toMatchObject({ ok: false })
    expect(evaluateFormula('1 + '.repeat(5000) + '1')).toMatchObject({ ok: false })
    expect(evaluateFormula('replace(prop("a"), "a", prop("a"))', {
      properties: { a: 'a'.repeat(5000) }
    })).toMatchObject({ ok: false })
    const formulas = { A: 'prop("B")', B: 'prop("C")', C: 'prop("A")', D: 'prop("D")' }
    for (const name of Object.keys(formulas)) {
      expect(evaluateFormula(`prop("${name}")`, { formulas })).toMatchObject({
        ok: false, error: expect.stringContaining('循环依赖')
      })
    }
    expect(value('if(false, prop("A"), 42)', { formulas })).toBe(42)
  })
})
