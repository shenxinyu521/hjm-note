export type Literal = string | number | boolean | null
export type BinaryOperator = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '>' | '>=' | '<' | '<=' | 'and' | 'or'

const signatures = {
  if: [3, 3], empty: [1, 1], coalesce: [1, 128],
  concat: [0, 128], length: [1, 1], lower: [1, 1], upper: [1, 1], contains: [2, 2],
  slice: [2, 3], replace: [3, 3],
  round: [1, 2], floor: [1, 1], ceil: [1, 1], abs: [1, 1], min: [1, 128], max: [1, 128],
  now: [0, 0], dateBetween: [3, 3], formatDate: [2, 2]
} as const
export type FormulaFunction = keyof typeof signatures
export type FormulaNode =
  | { kind: 'literal'; value: Literal }
  | { kind: 'property'; name: string; start: number; end: number }
  | { kind: 'unary'; op: '-' | 'not'; operand: FormulaNode }
  | { kind: 'binary'; op: BinaryOperator; left: FormulaNode; right: FormulaNode }
  | { kind: 'call'; name: FormulaFunction; args: FormulaNode[] }

type Token = {
  kind: 'number' | 'string' | 'word' | 'symbol' | 'end'
  text: string
  start: number
  end: number
}

function syntax(message: string, offset: number): never {
  throw new SyntaxError(`${message}（第 ${offset + 1} 个字符）`)
}

export function tokenize(source: string): Token[] {
  if (source.length > 8192) throw new SyntaxError('公式过长')
  const tokens: Token[] = []
  const lexeme = /\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z_]\w*|==|!=|>=|<=|[(),+\-*/%><]/y
  const escapes: Record<string, string> = {
    n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '\\': '\\', '"': '"', "'": "'", '/': '/'
  }
  let i = 0
  while (i < source.length) {
    if (tokens.length >= 2048) syntax('公式过于复杂', i)
    const start = i
    const quote = source[i]!
    if (quote === '"' || quote === "'") {
      let text = ''
      i++
      while (i < source.length && source[i] !== quote) {
        const char = source[i++]!
        if (char !== '\\') { text += char; continue }
        const key = source[i++]
        if (key === 'u' && /^[\da-f]{4}$/i.test(source.slice(i, i + 4))) {
          text += String.fromCharCode(parseInt(source.slice(i, i + 4), 16))
          i += 4
        } else if (key && Object.hasOwn(escapes, key)) text += escapes[key]
        else syntax('转义字符无效', i - 2)
      }
      if (i >= source.length) syntax('字符串缺少结束引号', start)
      tokens.push({ kind: 'string', text, start, end: ++i })
      continue
    }
    lexeme.lastIndex = i
    const text = lexeme.exec(source)?.[0]
    if (!text) syntax(`无法识别“${source[i]}”`, i)
    i = lexeme.lastIndex
    if (!text.trim()) continue
    const kind = /^[\d.]/.test(text) ? 'number' : /^[a-zA-Z_]/.test(text) ? 'word' : 'symbol'
    tokens.push({ kind, text, start, end: i })
  }
  tokens.push({ kind: 'end', text: '', start: i, end: i })
  return tokens
}

// Left-associative at each precedence level. A string containing "+" is never an operator.
const levels: readonly (readonly BinaryOperator[])[] = [
  ['or'], ['and'], ['==', '!='], ['>', '>=', '<', '<='], ['+', '-'], ['*', '/', '%']
]
export function parseFormula(source: string): FormulaNode {
  const tokens = tokenize(source)
  let cursor = 0
  const peek = () => tokens[cursor]!
  function accept(value: string) {
    if (peek().kind !== 'symbol' || peek().text !== value) return false
    cursor++
    return true
  }
  function expect(value: string) {
    if (!accept(value)) syntax(`需要“${value}”`, peek().start)
  }
  function primary(depth: number): FormulaNode {
    const t = peek()
    if (depth > 64) syntax('公式嵌套过深', t.start)
    if (accept('(')) {
      const node = expression(depth + 1)
      expect(')')
      return node
    }
    if (accept('-') || (t.kind === 'word' && t.text === 'not')) {
      if (t.text === 'not') cursor++
      return { kind: 'unary', op: t.text === '-' ? '-' : 'not', operand: primary(depth + 1) }
    }
    cursor++
    if (t.kind === 'string') return { kind: 'literal', value: t.text }
    if (t.kind === 'number') {
      if (!Number.isFinite(Number(t.text))) syntax('数字超出范围', t.start)
      return { kind: 'literal', value: Number(t.text) }
    }
    if (t.kind !== 'word') syntax('需要数值、属性或函数', t.start)
    if (t.text === 'null') return { kind: 'literal', value: null }
    if (t.text === 'true' || t.text === 'false') return { kind: 'literal', value: t.text === 'true' }
    expect('(')
    if (t.text === 'prop') {
      const key = peek()
      if (key.kind !== 'string' || !key.text.trim()) syntax('prop 需要用引号包围的属性名', key.start)
      cursor++
      expect(')')
      return { kind: 'property', name: key.text, start: key.start, end: key.end }
    }
    if (!Object.hasOwn(signatures, t.text)) syntax(`未知函数“${t.text}”`, t.start)
    const name = t.text as FormulaFunction
    const [min, max] = signatures[name]
    const args: FormulaNode[] = []
    if (!accept(')')) {
      do { args.push(expression(depth + 1)) } while (accept(','))
      expect(')')
    }
    if (args.length < min || args.length > max) syntax(`${name} 的参数数量不正确`, t.start)
    return { kind: 'call', name, args }
  }
  function expression(depth: number, level = 0): FormulaNode {
    const operators = levels[level]
    if (!operators) return primary(depth)
    let left = expression(depth, level + 1)
    while (peek().kind === 'word' || peek().kind === 'symbol') {
      const op = operators.find(operator => operator === peek().text)
      if (!op) break
      cursor++
      left = { kind: 'binary', op, left, right: expression(depth, level + 1) }
    }
    return left
  }
  const root = expression(0)
  if (peek().kind !== 'end') syntax('公式末尾存在多余内容', peek().start)
  return root
}

export function propertyReferences(root: FormulaNode) {
  const refs: Extract<FormulaNode, { kind: 'property' }>[] = []
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()!
    if (node.kind === 'property') refs.push(node)
    if (node.kind === 'unary') pending.push(node.operand)
    if (node.kind === 'binary') pending.push(node.left, node.right)
    if (node.kind === 'call') pending.push(...node.args)
  }
  return refs
}

/** Replace only property literals from right to left so whitespace and unrelated strings survive. */
export function renamePropertyReferences(source: string, from: string, to: string): string {
  const refs = propertyReferences(parseFormula(source))
  for (const ref of refs) {
    if (ref.name === from) source = source.slice(0, ref.start) + JSON.stringify(to) + source.slice(ref.end)
  }
  return source
}
