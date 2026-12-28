import { useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowLeft, Check, ChevronRight, CopyPlus, Plus, Trash2, X, Zap } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { saveAgentSkillSchema, type AgentApi, type AgentSkill, type SaveAgentSkillInput } from '../../../../shared/contracts/agent'
import { errorText } from './AgentSessions'
import { Button, composing, CopyButton, IconButton, ModeSwitch, useAgentMotion } from './ui'

interface SkillManagerProps {
  open: boolean
  api: Pick<AgentApi, 'saveSkill' | 'deleteSkill'>
  skills: AgentSkill[]
  onSave: (skill: AgentSkill) => void
  onDelete: (id: string) => void
  onClose: () => void
}

const blank: SaveAgentSkillInput = {
  slashCommand: '', name: '', description: '', promptTemplate: '', defaultMode: 'agent'
}

function formValues(skill: AgentSkill): SaveAgentSkillInput {
  const { id, slashCommand, name, description, defaultMode, promptTemplate } = skill
  return { id, slashCommand, name, description, defaultMode, promptTemplate }
}

function Manager({ api, skills, onSave, onDelete, onClose }: SkillManagerProps) {
  const [form, setForm] = useState<SaveAgentSkillInput | null>(null)
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const active = skills.find(item => item.id === form?.id)
  const readonly = !!active?.builtin

  function show(values: SaveAgentSkillInput | null) {
    setForm(values)
    setError('')
    setRemoving(false)
  }
  async function save() {
    if (readonly || busy || !form) return
    const result = saveAgentSkillSchema.safeParse({ ...form, slashCommand: form.slashCommand.trim().replace(/^\//, '') })
    if (!result.success) { setError(result.error.issues[0]?.message ?? '请检查技能内容。'); return }
    const command = result.data.slashCommand
    if (/[\s/@]/u.test(command)) { setError('触发词不能包含空格、/ 或 @。'); return }
    if (skills.some(skill => skill.id !== form.id && skill.slashCommand.toLowerCase() === command.toLowerCase())) {
      setError('这个触发词已被使用，请换一个。')
      return
    }
    setBusy(true)
    try {
      onSave(await api.saveSkill(result.data))
      show(null)
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }
  async function remove() {
    if (!active || readonly || busy) return
    setBusy(true)
    try {
      await api.deleteSkill(active.id)
      onDelete(active.id)
      show(null)
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }
  return <>
    <div className="ag-row ag-modal-head">
      {form && <IconButton label="返回技能列表" onClick={() => show(null)} disabled={busy}><ArrowLeft size={16} /></IconButton>}
      <Dialog.Title className="ag-grow">{!form ? '管理技能' : readonly ? '内置技能' : form.id ? '编辑技能' : '新建技能'}</Dialog.Title>
      {!form && <Button className="ag-secondary" onClick={() => show(blank)}><Plus size={14} />新建技能</Button>}
      <IconButton label="关闭技能管理" onClick={onClose} disabled={busy}><X size={16} /></IconButton>
    </div>
    {!form ? <div className="ag-skills">
      {[false, true].map(builtin => <section key={String(builtin)}>
        <h3 className="ag-meta">{builtin ? '内置技能 · 只读' : '我的技能'}</h3>
        {!builtin && skills.every(skill => skill.builtin) && <p className="ag-empty-note">新建技能，或从内置技能复制一份。</p>}
        {skills.filter(skill => skill.builtin === builtin).map(skill =>
          <Button key={skill.id} onClick={() => show(formValues(skill))} className="ag-skill">
            <Zap size={15} />
            <span className="ag-grow">
              <strong>/{skill.slashCommand}</strong> {skill.name}
              <span className="ag-clip ag-meta">{skill.description}</span>
            </span>
            <span className="ag-tag">{skill.defaultMode === 'agent' ? 'Agent' : 'Plan'}</span>
            <ChevronRight size={13} />
          </Button>)}
      </section>)}
    </div> : <form className="ag-skill-form" onSubmit={event => { event.preventDefault(); void save() }}
      onKeyDown={event => {
        if (composing(event.nativeEvent) && event.key === 'Enter') event.preventDefault()
        else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save() }
      }}>
      <div className="ag-row">
        <label className="ag-grow">技能名称
          <input autoFocus={!readonly} readOnly={readonly} value={form.name} maxLength={64} placeholder="例会纪要"
            onChange={event => setForm({ ...form, name: event.target.value })} />
        </label>
        <label className="ag-grow">斜杠触发词
          <input readOnly={readonly} value={form.slashCommand} maxLength={32} placeholder="例会"
            onChange={event => setForm({ ...form, slashCommand: event.target.value })} />
        </label>
      </div>
      <label>说明
        <input readOnly={readonly} value={form.description} maxLength={200} placeholder="说明适用的场景（选填）"
          onChange={event => setForm({ ...form, description: event.target.value })} />
      </label>
      <label>指令模板
        <textarea readOnly={readonly} maxLength={4000} rows={6} value={form.promptTemplate}
          placeholder="读取我挂载的会议记录，提炼决策和下一步行动…"
          onChange={event => setForm({ ...form, promptTemplate: event.target.value })} />
      </label>
      <div className="ag-row">默认模式
        <ModeSwitch value={form.defaultMode ?? 'agent'} disabled={readonly} label="默认模式"
          onChange={defaultMode => setForm({ ...form, defaultMode })} />
      </div>
      {error && <p className="ag-error" role="alert">{error}</p>}
      <div className="ag-row ag-wrap ag-form-actions">
        {readonly ? <>
          <CopyButton label="复制指令模板" text={form.promptTemplate} />
          <Button key="copy-builtin" className="ag-primary ag-end" onClick={() => show({
            ...form, id: undefined, slashCommand: form.slashCommand.slice(0, 29) + '副本', name: form.name.slice(0, 60) + ' 副本'
          })}><CopyPlus size={14} />复制为自定义技能</Button>
        </> : removing ? <>
          <span className="ag-grow">确定删除此技能？</span>
          <Button key="cancel-delete" disabled={busy} onClick={() => setRemoving(false)}>取消</Button>
          <Button key="confirm-delete" className="ag-destructive" disabled={busy} onClick={() => void remove()}>确认删除</Button>
        </> : <>
          {active && <Button key="delete-skill" className="ag-destructive" disabled={busy} onClick={() => setRemoving(true)}>
            <Trash2 size={14} />删除技能
          </Button>}
          <Button key="save-skill" type="submit" className="ag-primary ag-end" disabled={busy}><Check size={14} />保存技能</Button>
        </>}
      </div>
    </form>}
  </>
}

export function SkillManagerModal(props: SkillManagerProps) {
  const { entrance, visible, modal } = useAgentMotion()
  return <AnimatePresence>
    {props.open && <Dialog.Root open key="skills" onOpenChange={open => { if (!open) props.onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay asChild>
          <motion.div className="ag-overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={modal} />
        </Dialog.Overlay>
        <Dialog.Content asChild aria-describedby={undefined}
          onEscapeKeyDown={event => { if (composing(event)) event.preventDefault() }}>
          <motion.div className="ag-ui ag-modal" initial={entrance} animate={visible} exit={{ opacity: 0 }} transition={modal}>
            <Manager {...props} />
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>}
  </AnimatePresence>
}
