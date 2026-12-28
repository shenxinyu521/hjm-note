import { useContext, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { SPRING_SNAPPY } from '../../motion'
import { ArrowUpRight, CalendarDays, Check, CircleAlert, FileText, Search, X } from 'lucide-react'
import type { CellValue, DatabaseProperty, DatabaseRowRecord, SelectOption } from '../../../shared/contracts/database'
import { cellValue, displayValue, isChoice, isEmpty } from '../../../shared/formula'
import { useDatabase } from './context'
import { GridNavigation } from './views/gridNavigation'
import { DatePicker } from './DatePicker'
import { shortDate } from '../../../shared/formula/calendar'
import { Button, Editable, Glyph, Pill, Popover, Toggle } from './ui'

const numeric = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 })
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 1 })
const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })

export function formatNumber(value: number, property?: DatabaseProperty, forcePercent = false) {
  const config = property?.config
  if (forcePercent || config?.numberFormat === 'percent' || config?.aggregation === 'percent_checked') return percent.format(value)
  return config?.numberFormat === 'currency' ? currency.format(value) : numeric.format(value)
}
export function valueText(value: CellValue, field?: DatabaseProperty) {
  if (typeof value === 'number') return formatNumber(value, field)
  if (typeof value === 'boolean') return value ? '已选中' : '未选中'
  return Array.isArray(value) ? value.join('、') : String(value ?? '')
}

type CellProps = { row: DatabaseRowRecord; field: DatabaseProperty }

function selected(field: DatabaseProperty, value: CellValue) {
  const ids = Array.isArray(value) ? value : [value]
  return ids.flatMap(id => field.config.options?.filter(option => option.id === id) ?? [])
}

export function CellPreview({ row, field }: CellProps) {
  const value = cellValue(row, field)
  const error = row.computationErrors?.[field.id]
  if (error) return <span className="db-badge db-error-text" title={error}><CircleAlert size={13} />计算错误</span>
  if (isEmpty(value)) return null
  if (isChoice(field)) return <>{selected(field, value).map(option => <Pill key={option.id} option={option} />)}</>
  if (field.type === 'date' && typeof value === 'string') return <span className="db-date" title={value}>
    <CalendarDays size={13} />{shortDate(value)}
  </span>
  if (field.type === 'checkbox') return <span className="db-meta">
    {value && <Check size={13} />}{field.name}{value ? '' : ' · 未选'}
  </span>
  const display = valueText(displayValue(row, field), field)
  if (!display) return null
  if (field.type === 'formula' || field.type === 'rollup') {
    return <span className="db-badge db-clip" title={display}>{display}</span>
  }
  return <span className="db-meta" title={display}>
    {field.type === 'relation' && <FileText size={13} />}
    <span className="db-clip">{display}</span>
  </span>
}

export function PreviewFields({ row, omit }: { row: DatabaseRowRecord; omit?: string }) {
  const { visible } = useDatabase()
  return <div className="db-previews">
    {visible.filter(p => p.type !== 'title' && p.id !== omit).map(field =>
      <CellPreview key={field.id} row={row} field={field} />)}
  </div>
}

function Options({ items, value, update, multiple, relation, close }: {
  items: { id: string; label: string; option?: SelectOption; icon?: string | null }[]
  value: CellValue; update: (value: CellValue) => void; multiple: boolean; relation: boolean; close: () => void
}) {
  const [query, setQuery] = useState('')
  const inGrid = useContext(GridNavigation) !== null
  const chosen = Array.isArray(value) ? value : [value]
  const available = new Set(items.map(item => item.id))
  const matches = items.filter(item => item.label.toLowerCase().includes(query.trim().toLowerCase()))
  function choose(id: string, confirm = false) {
    if (multiple) {
      // A linked document may have been trashed outside this database.
      const ids = chosen.filter((item): item is string => typeof item === 'string' && available.has(item))
      update(ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id])
    } else update(chosen.includes(id) ? null : id)
    if (!multiple || confirm) close()
  }
  return <div className="db-options">
    {(relation || items.length > 6) && <label className="db-search">
      <Search size={14} /><input aria-label="查找选项" placeholder="搜索…" value={query}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || !matches.length) return
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            event.currentTarget.closest('.db-options')?.querySelector<HTMLButtonElement>('button')?.focus()
          } else if (event.key === 'Enter') {
            event.preventDefault()
            choose(matches[0]!.id, inGrid)
          }
        }} />
    </label>}
    {!matches.length && <p className="db-hint">{items.length ? '没有匹配的结果' : relation ? '暂无可关联的记录' : '请先在属性中添加选项'}</p>}
    {matches.map(({ id, label, option, icon }) => {
      const active = chosen.includes(id)
      return <Button key={id} className="db-menu-item" aria-pressed={active} onClick={() => choose(id)}
        onKeyDown={event => {
          // Space toggles another tag. Enter commits and advances one row.
          if (!inGrid || !multiple || event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          choose(id, true)
        }}>
        {option ? <Pill option={option} /> : <><Glyph name={icon ?? null} size={14} />
          <span className="db-clip">{label}</span></>}
        {active && <Check size={14} />}
      </Button>
    })}
    {!isEmpty(value) && <Button className="db-menu-item db-clear" onClick={() => { update(multiple ? [] : null); close() }}>
      <X size={14} />清除选择
    </Button>}
  </div>
}

export function OptionPicker({ field, value, update, label, single = false }: {
  field: DatabaseProperty; value: CellValue; update: (value: CellValue) => void; label: string; single?: boolean
}) {
  const { detail, related } = useDatabase()
  const relation = field.type === 'relation'
  const target = relation && [detail, ...related].find(item => item.database.id === field.config.targetDatabaseId)
  const items = target ? target.rows.map(item => ({ id: item.id, label: item.title || '未命名记录', icon: item.icon })) :
    (field.config.options ?? []).map(option => ({ id: option.id, label: option.label, option }))
  const ids = Array.isArray(value) ? value : [value]
  const titles = items.filter(item => ids.includes(item.id)).map(item => item.label)
  const options = selected(field, value)
  return <Popover label={label} className="db-cell-btn" trigger={!titles.length
    ? <span className="db-empty-value">{relation ? '关联记录' : '选择…'}</span>
    : relation ? <span className="db-meta"><FileText size={13} /><span className="db-clip">{titles.join('、')}</span></span>
    : <>{options.map(option => <Pill key={option.id} option={option} />)}</>}>
    {close => <Options items={items} value={value} update={update} close={close}
      multiple={!single && (field.type === 'multi_select' || relation)} relation={relation} />}
  </Popover>
}

function NumberEditor({ value, field, update }: {
  value: CellValue; field: DatabaseProperty; update: (value: number | null) => void
}) {
  const [editing, setEditing] = useState(false)
  const cancel = useRef(false)
  const { session } = useDatabase()
  const reduced = useReducedMotion()
  if (!editing) return <motion.button type="button" className="db-cell-btn db-number" aria-label={field.name}
    whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}
    onFocus={() => setEditing(true)} onClick={() => setEditing(true)}>{valueText(value, field)}</motion.button>
  return <input autoFocus data-commit-on-blur="" className="db-edit db-number" aria-label={field.name} inputMode="decimal"
    defaultValue={value == null ? '' : String(value)} onFocus={event => event.currentTarget.select()}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancel.current = true
        const cell = event.currentTarget.closest('td[data-col]')
        if (cell instanceof HTMLElement) cell.focus({ preventScroll: true })
        else event.currentTarget.blur()
      }
      if (event.key === 'Enter') event.currentTarget.blur()
    }} onBlur={event => {
      if (cancel.current) { cancel.current = false; setEditing(false); return }
      const text = event.target.value.trim().replaceAll(',', '')
      const n = text ? Number(text) : null
      if (n !== null && !Number.isFinite(n)) session.report(new Error('请输入有效的数字'))
      else if (n !== value) update(n)
      setEditing(false)
    }} />
}

function hrefFor(value: string, email: boolean) {
  if (email) return /^[^\s@?]+@[^\s@?]+$/.test(value) ? 'mailto:' + value : null
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href
  } catch { return null }
  return null
}

export function CellEditor({ row, field }: CellProps) {
  const { session, openUrl } = useDatabase()
  const value = cellValue(row, field)
  const text = typeof value === 'string' ? value : ''
  function update(next: CellValue) { session.updateRow(row.id, { values: { [field.id]: next } }) }
  if (isChoice(field) || field.type === 'relation') {
    return <OptionPicker label={field.name} field={field} value={value} update={update} />
  }
  switch (field.type) {
    case 'title': return <Editable label={field.name} value={row.title} placeholder="未命名记录"
      onCommit={title => session.updateRow(row.id, { title })} />
    case 'date': return <DatePicker value={text || null} onChange={update} label={field.name} />
    case 'checkbox': return <Toggle label={field.name} checked={value === true} onChange={update} />
    case 'number': return <NumberEditor value={value} field={field} update={update} />
    case 'rollup': case 'formula': return <CellPreview field={field} row={row} />
    default: {
      const email = field.type === 'email'
      const url = (email || field.type === 'url') && hrefFor(text, email)
      return <><Editable label={field.name} value={text} maxLength={100_000}
        inputMode={email ? 'email' : field.type === 'url' ? 'url' : 'text'}
        className={url ? 'db-link-input' : ''} onCommit={update} />
        {url && <a href={url} aria-label={email ? '发送邮件' : '打开链接'} target="_blank" rel="noopener noreferrer"
          className="db-btn db-external" onClick={event => {
            if (openUrl) { event.preventDefault(); openUrl(url) }
          }}><ArrowUpRight size={13} /></a>}
      </>
    }
  }
}
