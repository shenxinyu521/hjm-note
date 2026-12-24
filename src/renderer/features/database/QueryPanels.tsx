import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react'
import type {
  CellValue, DatabaseProperty, FilterCondition, FilterGroup, SortRule
} from '../../../shared/contracts/database'
import { uuidv7 } from '../../../shared/ids'
import { isChoice } from '../../../shared/formula'
import { OptionPicker } from './Cell'
import { useDatabase } from './context'
import { DatePicker } from './DatePicker'
import { Button, Choice, Editable, Popover } from './ui'

type Operator = FilterCondition['operator']
const operatorNames: Record<Operator, string> = {
  equals: '等于', not_equals: '不等于', contains: '包含', not_contains: '不包含',
  gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于', before: '早于', after: '晚于',
  is_empty: '为空', is_not_empty: '不为空', is_checked: '已选中', is_unchecked: '未选中'
}
function operators(field: DatabaseProperty): Operator[] {
  const equality: Operator[] = ['equals', 'not_equals']
  const blanks: Operator[] = ['is_empty', 'is_not_empty']
  switch (field.type) {
    case 'checkbox': return ['is_checked', 'is_unchecked']
    case 'date': return ['before', 'after', ...equality, ...blanks]
    case 'select': case 'status': return [...equality, ...blanks]
    case 'relation': case 'multi_select': return ['contains', 'not_contains', ...blanks]
    case 'number': return [...equality, 'gt', 'gte', 'lt', 'lte', ...blanks]
    case 'formula': case 'rollup': return [...equality, 'gt', 'gte', 'lt', 'lte', 'contains', 'not_contains', ...blanks]
    default: return ['contains', 'not_contains', ...equality, ...blanks]
  }
}

function FieldChoice({ value, select, fields }: { value: string; select: (id: string) => void; fields: DatabaseProperty[] }) {
  return <Choice value={value} label="选择属性" options={fields.map(p => ({ value: p.id, label: p.name }))}
    onChange={select} />
}

function ConditionValue({ field, condition, change }: {
  field: DatabaseProperty; condition: FilterCondition; change: (value: CellValue) => void
}) {
  const value = typeof condition.value === 'string' || typeof condition.value === 'number' ? condition.value : null
  if (isChoice(field) || field.type === 'relation') {
    return <OptionPicker label="筛选选项" single field={field} value={value} update={change} />
  }
  if (field.type === 'date') return <DatePicker label="筛选日期" value={typeof value === 'string' ? value : null} onChange={change} />
  const numeric = field.type === 'number' || ['gt', 'gte', 'lt', 'lte'].includes(condition.operator)
  return <Editable label="筛选值" className="db-input" placeholder="输入值…" value={String(value ?? '')}
    inputMode={numeric ? 'decimal' : 'text'} onCommit={text => {
      const number = numeric || ((field.type === 'formula' || field.type === 'rollup') && Number.isFinite(Number(text)))
      change(number ? (text.trim() && Number.isFinite(Number(text)) ? Number(text) : null) : text)
    }} />
}

function Condition({ condition, update, remove }: {
  condition: FilterCondition; update: (next: FilterCondition) => void; remove: () => void
}) {
  const { detail } = useDatabase()
  const field = detail.properties.find(p => p.id === condition.propertyId)
  if (!field) return null
  return <div className="db-rule">
    <FieldChoice fields={detail.properties} value={field.id} select={propertyId => {
      const property = detail.properties.find(p => p.id === propertyId)!
      update({ id: condition.id, propertyId, operator: operators(property)[0]! })
    }} />
    <Choice label="比较方式" value={condition.operator} onChange={operator => update({ ...condition, operator })}
      options={operators(field).map(key => ({ value: key, label: operatorNames[key] }))} />
    <div className="db-condition-value">
      {!condition.operator.startsWith('is_') &&
        <ConditionValue key={field.id} field={field} condition={condition} change={value => update({ ...condition, value })} />}
    </div>
    <Button label="移除条件" onClick={remove}><X size={14} /></Button>
  </div>
}

function Group({ group, update, depth = 0, remove }: {
  group: FilterGroup; update: (group: FilterGroup) => void; depth?: number; remove?: () => void
}) {
  const { detail } = useDatabase()
  const { conditions, conjunction } = group
  const replace = (index: number, next: FilterGroup | FilterCondition) => {
    update({ ...group, conditions: conditions.map((item, i) => i === index ? next : item) })
  }
  const drop = (index: number) => update({ ...group, conditions: conditions.filter((_, i) => i !== index) })
  const add = (isGroup = false) => {
    const title = detail.properties.find(p => p.type === 'title')!
    const filter: FilterCondition = { propertyId: title.id, id: uuidv7(), operator: 'contains', value: '' }
    const next: FilterCondition | FilterGroup = isGroup
      ? { conjunction: conjunction === 'and' ? 'or' : 'and', conditions: [filter] } : filter
    update({ ...group, conditions: [...conditions, next] })
  }
  return <div className={depth ? 'db-stack db-subgroup' : 'db-stack'}>
    <div className="db-flex db-between">
      <div className="db-flex"><strong>{depth ? '条件组' : '筛选'}</strong>
        <div className="db-segment">{(['and', 'or'] as const).map(value =>
          <Button key={value} aria-pressed={value === conjunction} onClick={() => update({ ...group, conjunction: value })}>
            {value === 'and' ? '且' : '或'}
          </Button>)}</div>
      </div>
      {remove ? <Button label="移除条件组" onClick={remove}><X size={14} /></Button> :
        !!conditions.length && <Button onClick={() => update({ ...group, conditions: [] })}>清空筛选</Button>}
    </div>
    {conditions.map((condition, index) => 'conditions' in condition
      ? <Group key={index} group={condition} update={next => replace(index, next)}
          remove={() => drop(index)} depth={depth + 1} />
      : <Condition key={condition.id} condition={condition} update={next => replace(index, next)} remove={() => drop(index)} />)}
    <div className="db-flex"><Button onClick={() => add()}><Plus size={14} />添加条件</Button>
      {depth < 8 && <Button onClick={() => add(true)}><Plus size={14} />添加条件组</Button>}
    </div>
  </div>
}

export function Filters() {
  const { view, configure } = useDatabase()
  return <div className="db-form db-filter">
    <Group group={view.config.filter ?? { conjunction: 'and', conditions: [] }} update={filter => configure({ filter })} />
  </div>
}

export function Sorts() {
  const { detail, configure, view } = useDatabase()
  const sorts = view.config.sorts ?? []
  const unused = detail.properties.filter(p => !sorts.some(sort => sort.propertyId === p.id))
  function move(index: number, delta: number) {
    const next = [...sorts]
    next.splice(index + delta, 0, ...next.splice(index, 1))
    configure({ sorts: next })
  }
  return <div className="db-form db-sorts">
    <div className="db-flex db-between"><strong>排序优先级</strong>
      {!!sorts.length && <Button onClick={() => configure({ sorts: [] })}>清空排序</Button>}
    </div>
    {sorts.map((sort, i) => {
      function patch(change: Partial<SortRule>) {
        configure({ sorts: sorts.map((s, index) => i === index ? { ...s, ...change } : s) })
      }
      return <div key={sort.propertyId} className="db-sort-rule">
        <FieldChoice fields={detail.properties.filter(p => p.id === sort.propertyId || unused.includes(p))}
          value={sort.propertyId} select={propertyId => patch({ propertyId })} />
        <Choice label="排序方向" value={sort.direction} options={[{ value: 'asc', label: '升序' }, { value: 'desc', label: '降序' }]}
          onChange={direction => patch({ direction })} />
        <Button label="提高优先级" disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={14} /></Button>
        <Button label="降低优先级" disabled={i === sorts.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} /></Button>
        <Button label="移除排序" onClick={() => configure({ sorts: sorts.filter(s => s !== sort) })}><X size={14} /></Button>
      </div>
    })}
    {!!unused.length && <Popover label="添加排序" trigger={<><Plus size={14} />添加排序</>}>
      {close => unused.map(p => <Button key={p.id} className="db-menu-item" onClick={() => {
        configure({ sorts: [...sorts, { propertyId: p.id, direction: 'asc' }] })
        close()
      }}>{p.name}</Button>)}
    </Popover>}
  </div>
}
