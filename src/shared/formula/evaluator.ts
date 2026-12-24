import type { CellValue } from '../contracts/database'
import { parseFormula, type FormulaFunction, type FormulaNode } from './parser'

export type FormulaValue = CellValue
export type FormulaResult = { ok: true; value: FormulaValue } | { ok: false; error: string }
export interface FormulaContext {
  properties?: Readonly<Record<string, FormulaValue>>
  formulas?: Readonly<Record<string, string>>
  getProperty?: (name: string) => FormulaValue
  now?: Date | number
  maxSteps?: number
}

const MAX_TEXT = 100_000
function fail(message: string): never { throw new Error(message) }
export function isEmpty(value: unknown) {
  return value == null || value === '' || (Array.isArray(value) && value.length === 0)
}

function checked(value: FormulaValue): FormulaValue {
  if (typeof value === 'number' && !Number.isFinite(value)) fail('数值超出范围')
  if (typeof value === 'string' && value.length > MAX_TEXT) fail('计算结果过长')
  return value
}

function number(value: FormulaValue | undefined) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('需要数字')
  return value
}

function join(values: FormulaValue[], separator = '') {
  let text = ''
  for (const [index, item] of values.entries()) {
    text += (index ? separator : '') + stringify(item)
    if (text.length > MAX_TEXT) fail('计算结果过长')
  }
  return text
}

function stringify(value: FormulaValue | undefined): string {
  return Array.isArray(value) ? join(value, ', ') : String(value ?? '')
}

function date(value: FormulaValue | undefined) {
  if (typeof value !== 'string' && typeof value !== 'number') fail('日期无效')
  // A date-only cell denotes local midnight, never the previous day west of UTC.
  const day = typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
  const result = new Date(day ? value + 'T00:00:00' : value)
  if (!Number.isFinite(result.getTime()) || (day && result.getDate() !== Number(value.slice(-2)))) fail('日期无效')
  return result
}

function formatDate(d: Date, pattern: string) {
  const pad = (n: number) => String(n).padStart(2, '0')
  const fields: Record<string, string> = {
    YYYY: String(d.getFullYear()).padStart(4, '0'), MM: pad(d.getMonth() + 1), DD: pad(d.getDate()),
    HH: pad(d.getHours()), mm: pad(d.getMinutes()), ss: pad(d.getSeconds())
  }
  return pattern.replace(/YYYY|yyyy|MM|DD|dd|HH|mm|ss/g, key => fields[key] ?? fields[key.toUpperCase()]!)
}

function dateBetween(a: Date, b: Date, unit: string) {
  const elapsed = a.getTime() - b.getTime()
  const days = (elapsed - (a.getTimezoneOffset() - b.getTimezoneOffset()) * 60_000) / 86_400_000
  switch (unit.toLowerCase().replace(/s$/, '')) {
    case 'millisecond': return elapsed
    case 'second': return Math.trunc(elapsed / 1000)
    case 'minute': return Math.trunc(elapsed / 60_000)
    case 'hour': return Math.trunc(elapsed / 3_600_000)
    case 'day': return Math.trunc(days)
    case 'week': return Math.trunc(days / 7)
    case 'month':
    case 'year': {
      const months = (a.getFullYear() - b.getFullYear()) * 12 + a.getMonth() - b.getMonth()
      const partial = Math.sign(months) * (a.getDate() - b.getDate()) < 0
      const whole = months - (partial ? Math.sign(months) : 0)
      return unit.toLowerCase().startsWith('year') ? Math.trunc(whole / 12) : whole
    }
    default: return fail('不支持的时间单位')
  }
}

function call(name: Exclude<FormulaFunction, 'if' | 'coalesce'>, args: FormulaValue[], now: Date): FormulaValue {
  const [a, b, c] = args
  switch (name) {
    case 'empty': return isEmpty(a)
    case 'concat': return join(args)
    case 'length': return Array.isArray(a) ? a.length : Array.from(stringify(a)).length
    case 'lower': return stringify(a).toLowerCase()
    case 'upper': return stringify(a).toUpperCase()
    case 'contains': return Array.isArray(a) ? a.some(value => value === b) : stringify(a).includes(stringify(b))
    case 'slice': {
      const start = number(b)
      const end = c === undefined ? undefined : number(c)
      return Array.isArray(a) ? a.slice(start, end) : Array.from(stringify(a)).slice(start, end).join('')
    }
    case 'replace': {
      const from = stringify(b)
      const to = stringify(c)
      if (!from) return stringify(a)
      const pieces = stringify(a).split(from)
      if ((pieces.length - 1) * to.length > MAX_TEXT) fail('计算结果过长')
      return pieces.join(to)
    }
    case 'round': {
      const digits = b === undefined ? 0 : number(b)
      if (!Number.isInteger(digits) || Math.abs(digits) > 15) fail('舍入位数应为 -15 至 15 的整数')
      const factor = 10 ** digits
      return Math.round(number(a) * factor) / factor
    }
    case 'floor': return Math.floor(number(a))
    case 'ceil': return Math.ceil(number(a))
    case 'abs': return Math.abs(number(a))
    case 'min': return Math.min(...args.map(number))
    case 'max': return Math.max(...args.map(number))
    case 'now': return now.toISOString()
    case 'dateBetween': return dateBetween(date(a), date(b), stringify(c))
    case 'formatDate': return formatDate(date(a), stringify(b))
  }
}

export function evaluateFormula(source: string | FormulaNode, context: FormulaContext = {}): FormulaResult {
  const now = new Date(context.now ?? Date.now())
  let remaining = Math.min(context.maxSteps ?? 4096, 10_000)
  const pending = new Set<string>()
  const memo = new Map<string, FormulaValue>()
  function resolve(name: string, depth: number): FormulaValue {
    if (memo.has(name)) return memo.get(name)!
    if (pending.has(name)) fail(`检测到循环依赖：${name}`)
    let value: FormulaValue
    if (context.formulas && Object.hasOwn(context.formulas, name)) {
      pending.add(name)
      value = visit(parseFormula(context.formulas[name]!), depth + 1)
      pending.delete(name)
    } else if (context.getProperty) value = context.getProperty(name)
    else if (context.properties && Object.hasOwn(context.properties, name)) value = context.properties[name]!
    else fail(`找不到属性“${name}”`)
    memo.set(name, checked(value))
    return value
  }
  function visit(node: FormulaNode, depth: number): FormulaValue {
    if (!(--remaining >= 0)) fail('超出计算步数限制')
    if (depth > 128) fail('公式依赖过深')
    const read = (child: FormulaNode) => visit(child, depth + 1)
    switch (node.kind) {
      case 'literal': return checked(node.value)
      case 'property': return resolve(node.name, depth)
      case 'unary': return node.op === 'not' ? !read(node.operand) : -number(read(node.operand))
      case 'call': {
        const { name, args } = node
        // Untaken branches must neither fail nor introduce phantom cyclic dependencies.
        if (name === 'if') return read(args[0]!) ? read(args[1]!) : read(args[2]!)
        if (name === 'coalesce') {
          for (const child of args) {
            const value = read(child)
            if (!isEmpty(value)) return value
          }
          return null
        }
        return checked(call(name, args.map(read), now))
      }
      case 'binary': {
        const left = read(node.left)
        if (node.op === 'and') return Boolean(left) && Boolean(read(node.right))
        if (node.op === 'or') return Boolean(left) || Boolean(read(node.right))
        const right = read(node.right)
        switch (node.op) {
          case '==': return left === right
          case '!=': return left !== right
          case '+': return checked(typeof left === 'string' || typeof right === 'string'
            ? stringify(left) + stringify(right) : number(left) + number(right))
          case '-': return checked(number(left) - number(right))
          case '*': return checked(number(left) * number(right))
          case '/':
          case '%':
            if (number(right) === 0) fail('除数不能为零')
            return checked(node.op === '/' ? number(left) / number(right) : number(left) % number(right))
          default: {
            const delta = typeof left === 'string' && typeof right === 'string'
              ? left === right ? 0 : left < right ? -1 : 1
              : number(left) - number(right)
            if (node.op === '>') return delta > 0
            if (node.op === '>=') return delta >= 0
            if (node.op === '<') return delta < 0
            return delta <= 0
          }
        }
      }
    }
  }
  try {
    return { ok: true, value: visit(typeof source === 'string' ? parseFormula(source) : source, 0) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '公式计算失败' }
  }
}
