import { useState } from 'react'
import { Check, ChevronDown, Copy, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { CellValue, DatabaseProperty } from '../../../shared/contracts/database'
import { SPRING_SNAPPY } from '../../motion'
import { useDatabase } from './context'
import { Button, Choice, fieldInfo, Pill, Popover } from './ui'

function PropertyForm({ fields, apply }: {
  fields: DatabaseProperty[]; apply: (propertyId: string, value: CellValue) => void
}) {
  const [id, choose] = useState(fields[0]?.id)
  const [values, setValues] = useState<string[]>([])
  const [checked, setChecked] = useState(true)
  const field = fields.find(item => item.id === id) ?? fields[0]
  if (!field) return <p className="db-hint db-form">请先添加单选、多选、状态或复选框属性。</p>
  const multiple = field.type === 'multi_select'
  const value = field.type === 'checkbox' ? checked : multiple ? values : values[0] ?? null
  return <div className="db-form db-bulk-form">
    <span className="db-label">批量设置属性</span>
    <Choice label="选择要修改的属性" options={fields.map(item => {
      const Icon = fieldInfo[item.type][1]
      return { value: item.id, label: item.name, content: <span className="db-flex"><Icon size={14} />{item.name}</span> }
    })} value={field.id} onChange={next => { choose(next); setValues([]) }} />
    {field.type === 'checkbox' ? <div className="db-segment">
      {[true, false].map(next => <Button key={String(next)} aria-pressed={checked === next}
        onClick={() => setChecked(next)}>{next ? '勾选' : '取消勾选'}</Button>)}
    </div> : <div className="db-bulk-options">
      {field.config.options?.map(option => {
        const active = values.includes(option.id)
        return <Button key={option.id} className="db-menu-item" aria-pressed={active} onClick={() =>
          setValues(active ? values.filter(id => id !== option.id) : multiple ? [...values, option.id] : [option.id])}>
          <Pill option={option} />{active && <Check size={14} />}
        </Button>
      })}
    </div>}
    <div className="db-flex db-end">
      {multiple && <span className="db-hint db-push">替换已有选项</span>}
      <Button className="db-primary" onClick={() => apply(field.id, value)}>
        {field.type !== 'checkbox' && !values.length ? '清空属性值' : '应用修改'}
      </Button>
    </div>
  </div>
}

interface BulkProps {
  ids: string[]
  editing: boolean
  edit: (open: boolean) => void
  duplicate: () => void
  remove: () => void
  clear: () => void
}

export function BulkBar({ ids, editing, edit, duplicate, remove, clear }: BulkProps) {
  const { detail, session } = useDatabase()
  const reduced = useReducedMotion()
  const fields = detail.properties.filter(field => ['select', 'multi_select', 'status', 'checkbox'].includes(field.type))
  return <motion.div role="group" aria-label="批量操作" className="db-bulk db-flex"
    initial={reduced ? false : { opacity: 0, y: 4, scale: .97 }} animate={{ opacity: 1, y: 0, scale: 1 }}
    exit={{ opacity: 0, y: reduced ? 0 : 4 }} transition={reduced ? { duration: 0 } : SPRING_SNAPPY}
    onKeyDown={event => {
      if (event.key === 'Escape' && !editing && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault()
        clear()
      }
    }}>
    <strong aria-live="polite">已选 {ids.length} 项</strong>
    <Popover label="批量设置属性" placement="top-start" open={editing} onOpenChange={edit}
      trigger={<><SlidersHorizontal size={15} /><span>改属性</span><ChevronDown size={12} /></>}>
      {close => <PropertyForm fields={fields} apply={(id, value) => {
        session.updateRows(ids, { values: { [id]: value } })
        close()
        clear()
      }} />}
    </Popover>
    <Button label="复制副本" onClick={duplicate}><Copy size={15} /><span>复制副本</span></Button>
    <Button label="批量删除" className="db-danger" onClick={remove}><Trash2 size={15} /><span>删除</span></Button>
    <Button label="取消选择" onClick={clear}><X size={15} /></Button>
  </motion.div>
}
