import { useEffect, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronRight, Eye, EyeOff, Plus, Trash2, X } from 'lucide-react'
import {
  aggregations, optionColors, propertyConfigSchema, propertyTypes, type DatabaseProperty, type DatabaseSummary,
  type PropertyConfig, type PropertyType, type SelectOption
} from '../../../shared/contracts/database'
import { displayValue, evaluateFormula, isChoice, parseFormula, propertyReferences } from '../../../shared/formula'
import { uuidv7 } from '../../../shared/ids'
import { useDatabase } from './context'
import { valueText } from './Cell'
import { aggregationNames, Button, Choice, Confirm, fieldInfo, Pill, Popover } from './ui'

const colorNames = { gray: '雾灰', terracotta: '陶土', amber: '琥珀', green: '松绿', blue: '湖蓝', purple: '丁香', rose: '玫瑰' }
function defaults(type: PropertyType): PropertyConfig {
  if (type === 'status') return { options: [
    { id: uuidv7(), label: '未开始', color: 'gray' }, { id: uuidv7(), label: '进行中', color: 'blue' },
    { id: uuidv7(), label: '已完成', color: 'green' }
  ] }
  if (isChoice({ type })) return { options: [] }
  if (type === 'number') return { numberFormat: 'number' }
  if (type === 'relation') return {}
  if (type === 'rollup') return { aggregation: 'count' }
  if (type === 'formula') return { expression: '' }
  return {}
}

function OptionSettings({ options, update }: { options: SelectOption[]; update: (items: SelectOption[]) => void }) {
  function swap(index: number, other: number) {
    const result = [...options]
    result[index] = options[other]!
    result[other] = options[index]!
    update(result)
  }
  return <div className="db-stack">
    <p className="db-label">选项与排序</p>
    {options.map((item, index) => {
      const change = (patch: Partial<SelectOption>) => update(options.map(o => o.id === item.id ? { ...o, ...patch } : o))
      return <div className="db-flex db-option-edit" key={item.id}>
        <Popover label={`${item.label}颜色`} className="db-btn" trigger={<i className="db-color db-tint" data-tone={item.color} />}>
          {close => optionColors.map(color => <Button className="db-menu-item" key={color}
            onClick={() => { change({ color }); close() }}>
            <Pill option={{ id: color, label: colorNames[color], color }} />
            {color === item.color && <Check size={14} />}
          </Button>)}
        </Popover>
        <input className="db-input" aria-label={`选项 ${index + 1}`} placeholder="选项名称" value={item.label}
          onChange={event => change({ label: event.target.value })} maxLength={100} />
        <Button label="选项上移" disabled={!index} onClick={() => swap(index, index - 1)}><ArrowUp size={13} /></Button>
        <Button label="选项下移" disabled={index === options.length - 1} onClick={() => swap(index, index + 1)}>
          <ArrowDown size={13} />
        </Button>
        <Button label="移除选项" onClick={() => update(options.filter(o => o.id !== item.id))}><X size={13} /></Button>
      </div>
    })}
    <Button className="db-menu-item" onClick={() => update([...options, {
      id: uuidv7(), label: '', color: optionColors[options.length % optionColors.length]!
    }])}><Plus size={14} />添加选项</Button>
  </div>
}

function RelationSettings({ config, update }: { config: PropertyConfig; update: (next: PropertyConfig) => void }) {
  const { session } = useDatabase()
  const [targets, setTargets] = useState<DatabaseSummary[]>([])
  useEffect(() => {
    let active = true
    session.api.list().then(list => { if (active) setTargets(list) }).catch(session.report)
    return () => { active = false }
  }, [session])
  return <Choice label="关联数据库" value={config.targetDatabaseId} placeholder="选择关联数据库"
    options={targets.map(db => ({ value: db.id, label: db.title || '未命名数据库' }))}
    onChange={targetDatabaseId => update({ targetDatabaseId })} />
}

function RollupSettings({ config, update }: { config: PropertyConfig; update: (next: PropertyConfig) => void }) {
  const { detail, related } = useDatabase()
  const relations = detail.properties.filter(p => p.type === 'relation')
  const relation = relations.find(p => p.id === config.relationPropertyId)
  const target = [detail, ...related].find(db => db.database.id === relation?.config.targetDatabaseId)
  const field = target?.properties.find(p => p.id === config.targetPropertyId)
  if (!relations.length) return <p className="db-hint">请先添加一个关联属性。</p>
  return <>
    <Choice label="使用关联" placeholder="选择关联属性" value={config.relationPropertyId}
      options={relations.map(p => ({ value: p.id, label: p.name }))}
      onChange={relationPropertyId => update({ relationPropertyId, aggregation: 'count' })} />
    <Choice label="汇总属性" placeholder="选择目标属性" value={config.targetPropertyId}
      options={target?.properties.map(p => ({ value: p.id, label: p.name })) ?? []}
      onChange={targetPropertyId => update({ ...config, targetPropertyId, aggregation: 'count' })} />
    <Choice label="汇总方式" value={config.aggregation} options={aggregations
      .filter(key => key === 'count' || key === 'show_original' ||
        (key === 'percent_checked' ? field?.type === 'checkbox' : field && ['number', 'rollup', 'formula'].includes(field.type)))
      .map(key => ({ value: key, label: aggregationNames[key] }))}
      onChange={aggregation => update({ ...config, aggregation })} />
  </>
}

function formulaError(expression: string) {
  try { parseFormula(expression); return null }
  catch (error) { return error instanceof Error ? error.message : '语法错误' }
}

function FormulaSettings({ expression, id, update }: { expression: string; id?: string; update: (value: string) => void }) {
  const { detail } = useDatabase()
  const fields = detail.properties.filter(p => p.id !== id)
  const sample = detail.rows[0]
  let preview = '输入公式，即时预览首行结果'
  let error = expression ? formulaError(expression) : null
  if (expression && !error) {
    const node = parseFormula(expression)
    const unknown = propertyReferences(node).find(ref => !fields.some(p => p.name === ref.name))
    if (unknown) error = `找不到属性“${unknown.name}”`
    else if (!sample) preview = '语法正确，添加记录后即可试算'
    else {
      const result = evaluateFormula(node, {
        getProperty: name => displayValue(sample, fields.find(p => p.name === name)!)
      })
      if (result.ok) preview = `首行试算 · ${valueText(result.value) || '空值'}`
      else error = result.error
    }
  }
  return <div className="db-stack">
    <div className="db-flex db-between"><span className="db-label">表达式</span>
      <Popover label="插入属性" trigger={<><Plus size={13} />插入属性</>}>
        {close => fields.map(p => <Button key={p.id} className="db-menu-item"
          onClick={() => { update(expression + `prop(${JSON.stringify(p.name)})`); close() }}>{p.name}</Button>)}
      </Popover>
    </div>
    <textarea className="db-input db-expression" value={expression} aria-label="公式表达式" maxLength={8192}
      spellCheck={false} placeholder={'例如  length(prop("标题"))'} onChange={event => update(event.target.value)} />
    <p className={error ? 'db-error-text' : 'db-hint'} aria-live="polite">{error || preview}</p>
  </div>
}

function PropertyForm({ field, back, close }: {
  field?: DatabaseProperty; back: () => void; close: () => void
}) {
  const { session, detail, view, configure } = useDatabase()
  const [name, setName] = useState(field?.name ?? '')
  const [type, setType] = useState<PropertyType>(field?.type ?? 'text')
  const [config, setConfig] = useState<PropertyConfig>(field?.config ?? {})
  const [label, Icon] = fieldInfo[type]
  const duplicate = detail.properties.some(p => p.id !== field?.id && p.name === name.trim())
  const validConfig = propertyConfigSchema.safeParse(config).success
  const invalid = !name.trim() || duplicate || !validConfig ||
    (type === 'relation' && !config.targetDatabaseId) ||
    (type === 'rollup' && (!config.relationPropertyId || !config.targetPropertyId)) ||
    (type === 'formula' && !!formulaError(config.expression ?? ''))
  const removingOptions = field?.config.options?.some(old => !config.options?.some(o => o.id === old.id))

  function save() {
    if (invalid) return
    const input = { name: name.trim(), type, config }
    if (field) session.updateProperty(field.id, input)
    else {
      const id = session.addProperty(input)
      const visible = view.config.visiblePropertyIds
      if (visible) configure({ visiblePropertyIds: [...visible, id] })
    }
    close()
  }
  return <div className="db-form">
    <div className="db-flex"><Button label="返回属性" onClick={back}><ArrowLeft size={15} /></Button>
      <strong>{field ? '编辑属性' : '新建属性'}</strong>
    </div>
    <input className="db-input" value={name} placeholder="属性名称" aria-label="属性名称" maxLength={100}
      onChange={event => setName(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) save() }} />
    {duplicate && <p className="db-error-text">属性名称已存在</p>}
    {field ? <div className="db-flex db-hint"><Icon size={15} />{label}</div> :
      <Choice label="属性类型" value={type} options={propertyTypes.filter(t => t !== 'title').map(t => {
        const [text, Glyph] = fieldInfo[t]
        return { value: t, label: text, content: <span className="db-flex"><Glyph size={14} />{text}</span> }
      })} onChange={t => { setType(t); setConfig(defaults(t)) }} />}
    {isChoice({ type }) && <OptionSettings options={config.options ?? []} update={options => setConfig({ options })} />}
    {!validConfig && isChoice({ type }) && <p className="db-error-text">请填写选项名称，并确保名称不重复。</p>}
    {removingOptions && <p className="db-error-text">保存后，已有记录也会移除这些选项。</p>}
    {type === 'number' && <Choice label="数字格式" value={config.numberFormat ?? 'number'}
      options={[{ value: 'number', label: '数字' }, { value: 'percent', label: '百分比' }, { value: 'currency', label: '人民币' }]}
      onChange={numberFormat => setConfig({ numberFormat })} />}
    {type === 'formula' && <FormulaSettings expression={config.expression ?? ''} id={field?.id}
      update={expression => setConfig({ expression })} />}
    {type === 'relation' && <RelationSettings config={config} update={setConfig} />}
    {type === 'rollup' && <RollupSettings config={config} update={setConfig} />}
    <div className="db-flex db-end">
      {field && type !== 'title' && <Confirm className="db-btn db-push db-danger" label="删除属性"
        description={`删除“${field.name}”及此列的所有值？`}
        onConfirm={() => { session.deleteProperty(field.id); close() }} trigger={<><Trash2 size={14} />删除</>} />}
      <Button onClick={back}>取消</Button>
      <Button disabled={invalid} className="db-primary" onClick={save}>{field ? '保存' : '添加属性'}</Button>
    </div>
  </div>
}

export function Properties({ initial, close }: {
  initial?: DatabaseProperty | 'new'; close: () => void
}) {
  const { detail, visible, configure } = useDatabase()
  const [selected, setSelected] = useState(initial)
  if (selected) return <PropertyForm field={selected === 'new' ? undefined : selected}
    back={() => setSelected(undefined)} close={close} />
  const shown = new Set(visible.map(p => p.id))
  return <>
    <div className="db-menu-head"><span>视图属性</span>
      <Button onClick={() => configure({ visiblePropertyIds: detail.properties.map(p => p.id) })}>显示全部</Button>
    </div>
    {detail.properties.map(p => {
      const Icon = fieldInfo[p.type][1]
      const active = shown.has(p.id)
      return <div className="db-flex db-property-item" key={p.id}>
        <Button className="db-menu-item" onClick={() => setSelected(p)}>
          <Icon size={15} /><span className="db-clip">{p.name}</span><ChevronRight size={14} />
        </Button>
        {p.type !== 'title' && <Button label={(active ? '隐藏' : '显示') + p.name} aria-pressed={active}
          onClick={() => {
            if (active) shown.delete(p.id)
            else shown.add(p.id)
            configure({ visiblePropertyIds: [...shown] })
          }}>{active ? <Eye size={15} /> : <EyeOff size={15} />}</Button>}
      </div>
    })}
    <Button className="db-menu-item" onClick={() => setSelected('new')}><Plus size={14} />新建属性</Button>
  </>
}
