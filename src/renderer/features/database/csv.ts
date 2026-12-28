import type { CellValue, DatabaseProperty, DatabaseRowRecord } from '../../../shared/contracts/database'
import { displayValue } from '../../../shared/formula/calculation'

export interface ImportRow { title: string; values: Record<string, CellValue> }
export interface ImportPreview {
  rows: ImportRow[]
  unmatchedColumns: string[]
  matchedColumns: number
  invalidCells: number
}

// Guard headers as well as cells. Spreadsheet readers can ignore leading
// whitespace. Double a literal apostrophe so the prefix is reversible.
const unsafe = /^(?:'|[\t\r\n]|[\s\u0000-\u001f]*[=+\-@＝＋－＠])/
function escapeField(value: string) {
  const safe = unsafe.test(value) ? "'" + value : value
  return /[",\r\n]/.test(safe) || !safe ? '"' + safe.replaceAll('"', '""') + '"' : safe
}

function decode(value: string) {
  return value.startsWith("'") && unsafe.test(value.slice(1)) ? value.slice(1) : value
}

const separator = /[,;、，；|]/
function format(value: CellValue) {
  if (!Array.isArray(value)) return String(value ?? '')
  // Avoid ambiguity when a single option label itself contains a delimiter.
  if (value.some(item => separator.test(String(item)) || String(item).startsWith('['))) return JSON.stringify(value)
  return value.join(', ')
}

export function exportViewToCsv(properties: readonly DatabaseProperty[], rows: readonly DatabaseRowRecord[]): string {
  const lines = [properties.map(field => escapeField(field.name)).join(',')]
  for (const row of rows) {
    lines.push(properties.map(field => escapeField(format(displayValue(row, field)))).join(','))
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

// Consume quoted newlines verbatim. CRLF, LF and CR are record boundaries
// only outside quotes. Reject malformed input before scheduling writes.
function* records(input: string) {
  let i = input.startsWith('\uFEFF') ? 1 : 0
  while (i < input.length) {
    const start = i
    const fields: string[] = []
    while (true) {
      let value = ''
      if (input[i] === '"') {
        i++
        while (true) {
          const end = input.indexOf('"', i)
          if (end < 0) throw new Error('CSV 中有未闭合的双引号')
          value += input.slice(i, end)
          i = end + 1
          if (input[i] !== '"') break
          value += '"'
          i++
        }
        if (i < input.length && !/[,\r\n]/.test(input[i]!)) throw new Error('CSV 引号后有多余的字符')
      } else {
        const from = i
        while (i < input.length && !/[,\r\n]/.test(input[i]!)) {
          if (input[i] === '"') throw new Error('CSV 字段内的双引号需要转义')
          i++
        }
        value = input.slice(from, i)
      }
      fields.push(decode(value))
      if (input[i] !== ',') break
      i++
    }
    if (i > start) yield fields
    if (input[i] === '\r') i++
    if (input[i] === '\n') i++
  }
}

function dateValue(text: string) {
  const match = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(text)
  if (!match) return
  const iso = [match[1], match[3]!.padStart(2, '0'), match[4]!.padStart(2, '0')].join('-')
  const date = new Date(iso + 'T00:00:00Z')
  if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso)) return iso
}

function multiValue(text: string, options: Map<string, string>) {
  let items: string[]
  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (!Array.isArray(parsed) || !parsed.every(item => typeof item === 'string')) return
      items = parsed
    } catch { return }
  } else {
    items = text.split(separator)
    // A third-party CSV can contain a single quoted label such as "甲,乙".
    const literal = options.get(text)
    if (literal && items.some(item => !options.has(item.trim()))) return [literal]
  }
  const values = new Set<string>()
  for (const item of items) {
    const id = options.get(item.trim())
    if (!id) return
    values.add(id)
  }
  return [...values]
}

function converter(field: DatabaseProperty) {
  const options = new Map(field.config.options?.map(option => [option.label, option.id]))
  for (const id of [...options.values()]) if (!options.has(id)) options.set(id, id)
  return (value: string): CellValue | undefined => {
    const text = value.trim()
    switch (field.type) {
      case 'title': return value.length <= 1024 ? value : undefined
      case 'number': {
        if (!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(text)) return
        const number = Number(text.replaceAll(',', '').replace(/%$/, '')) / (text.endsWith('%') ? 100 : 1)
        return Number.isFinite(number) ? number : undefined
      }
      case 'checkbox':
        if (/^(true|yes|1|是|已选中|已勾选|✓|✔)$/i.test(text)) return true
        if (/^(false|no|0|否|未选中|未勾选)$/i.test(text)) return false
        return
      case 'date': return dateValue(text)
      case 'select': case 'status': return options.get(text)
      case 'multi_select': return multiValue(text, options)
      case 'text': case 'email': case 'url': return value.length <= 100_000 ? value : undefined
      default: return
    }
  }
}

export function parseCsvForImport(csvText: string, properties: readonly DatabaseProperty[]): ImportPreview {
  if (csvText.includes('\0')) throw new Error('CSV 含有空字符，请使用 UTF-8 编码保存')
  const input = records(csvText)
  const header = input.next().value
  if (!header) throw new Error('CSV 文件没有表头')
  const preview: ImportPreview = { rows: [], unmatchedColumns: [], matchedColumns: 0, invalidCells: 0 }
  const fields = new Map(properties.map(field => [field.name.trim().toLowerCase(), field]))
  const title = properties.find(field => field.type === 'title')
  const seen = new Set<string>()
  const columns = header.map((name, index) => {
    const key = name.trim().toLowerCase()
    const field = fields.get(key) ?? (/^(标题|名称|title|name)$/.test(key) ? title : undefined)
    if (!field || seen.has(field.id) || ['formula', 'rollup', 'relation'].includes(field.type)) {
      preview.unmatchedColumns.push(name || '第 ' + (index + 1) + ' 列')
      return
    }
    seen.add(field.id)
    preview.matchedColumns++
    return { field, convert: converter(field) }
  })
  for (const values of input) {
    const row: ImportRow = { title: '', values: {} }
    let matched = false
    for (const [index, raw] of values.entries()) {
      if (!raw) continue
      const column = columns[index]
      if (!column) {
        if (index >= columns.length) preview.invalidCells++
        continue
      }
      const value = column.convert(raw)
      if (value === undefined) { preview.invalidCells++; continue }
      matched = true
      if (column.field.type === 'title') row.title = String(value)
      else row.values[column.field.id] = value
    }
    if (matched) preview.rows.push(row)
  }
  return preview
}
