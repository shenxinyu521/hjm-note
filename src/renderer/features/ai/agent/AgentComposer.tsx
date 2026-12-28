import {
  useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type Dispatch, type KeyboardEvent, type RefObject, type SetStateAction
} from 'react'
import {
  ArrowUp, AtSign, CalendarDays, FileText, Folder, ImagePlus, Plus, Settings2, Slash,
  Square, Table2, Tag, TextQuote, X, Zap
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { AgentContextRef, AgentSkill } from '../../../../shared/contracts/agent'
import { errorText } from './AgentSessions'
import {
  addContext, contextKey, contextLabel, contextOptions, imageTypes, matchesQuery, readImage, triggerAt, validateImages
} from './composerModel'
import type { AgentContextCandidate, AgentDraft } from './types'
import { Button, composing, IconButton, ModeSwitch, useAgentMotion } from './ui'

interface ComposerProps {
  draft: AgentDraft
  setDraft: Dispatch<SetStateAction<AgentDraft>>
  candidates: AgentContextCandidate
  skills: AgentSkill[]
  input: RefObject<HTMLTextAreaElement | null>
  onManage: () => void
  onSend: () => void
  onStop: () => void
  running: boolean
  pending: boolean
  disabled: boolean
}

const groups = {
  document: ['文档', FileText], folder: ['文件夹', Folder], database: ['多维表', Table2],
  tag: ['标签', Tag], daily: ['今日日记', CalendarDays], selection: ['选区', TextQuote]
} as const

type Option = { group: string; ref: AgentContextRef } | { group: string; skill: AgentSkill }
  | { group: ''; manage: true } | { group: string; more: true }
const pageSize = 12
type Trigger = NonNullable<ReturnType<typeof triggerAt>>

export function ContextChip({ context, onRemove }: { context: AgentContextRef; onRemove?: () => void }) {
  const Icon = groups[context.type][1]
  const label = contextLabel(context)
  return <span className="ag-chip" title={context.type === 'selection' ? context.text : label}>
    <Icon size={12} /><span className="ag-clip">{label}</span>
    {onRemove && <IconButton label={'移除 ' + label} onClick={onRemove}><X size={11} /></IconButton>}
  </span>
}

function optionsFor(trigger: Trigger | null, candidates: AgentContextCandidate, skills: AgentSkill[], limit: number): Option[] {
  if (!trigger) return []
  if (trigger.kind === '@') {
    let previous = ''
    let count = 0
    return contextOptions(candidates, trigger.query, limit + 1).map(ref => {
      const group = groups[ref.type][0]
      if (previous !== group) count = 0
      previous = group
      return ++count > limit ? { group, more: true } : { group, ref }
    })
  }
  const options: Option[] = skills.filter(skill => matchesQuery(skill.slashCommand + ' ' + skill.name, trigger.query))
    .map(skill => ({ group: skill.builtin ? '内置技能' : '我的技能', skill }))
  return [...options, { group: '', manage: true }]
}

function OptionLabel({ option }: { option: Option }) {
  if ('more' in option) return <><Plus size={14} />显示更多{option.group}</>
  if ('manage' in option) return <><Settings2 size={14} />管理技能</>
  if ('skill' in option) return <>
    <span className="ag-tile"><Zap size={14} /></span>
    <span className="ag-grow">
      <strong>/{option.skill.slashCommand}</strong> {option.skill.name}
      <span className="ag-meta ag-clip">{option.skill.description}</span>
    </span>
    <span className="ag-tag">{option.skill.defaultMode === 'plan' ? 'Plan' : 'Agent'}</span>
  </>
  const Icon = groups[option.ref.type][1]
  return <>
    <span className="ag-tile"><Icon size={14} /></span>
    <span className="ag-clip">{contextLabel(option.ref)}</span>
    {option.ref.type === 'daily' && <span className="ag-meta ag-end">{option.ref.dailyKey}</span>}
  </>
}

export function AgentComposer({ draft, setDraft, input, candidates, skills, onManage,
  onSend, onStop, running, pending, disabled }: ComposerProps) {
  const { entrance, visible, snappy } = useAgentMotion()
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [active, setActive] = useState(0)
  const [limit, setLimit] = useState(pageSize)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const composingRef = useRef(false)
  const reserved = useRef(0)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const fileInput = useRef<HTMLInputElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const id = useId()
  const options = useMemo(() => optionsFor(trigger, candidates, skills, limit), [trigger, candidates, skills, limit])
  const ready = !disabled && !pending && !running && !reading && !trigger && !!draft.prompt.trim() && draft.prompt.length <= 12_000

  useLayoutEffect(() => {
    if (!input.current) return
    input.current.style.height = 'auto'
    input.current.style.height = input.current.scrollHeight + 'px'
  }, [draft.prompt, input])
  useEffect(() => {
    if (trigger) menu.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [trigger, active])

  function change(prompt: string, caret: number) {
    setDraft(previous => ({ ...previous, prompt, skillId: prompt.trim() ? previous.skillId : undefined }))
    setTrigger(triggerAt(prompt, caret))
    setActive(0)
    setLimit(pageSize)
    setError('')
  }
  function focusAt(caret: number) {
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(caret, caret)
    })
  }
  function openMenu(kind: Trigger['kind']) {
    const field = input.current
    if (!field) return
    const start = trigger?.start ?? field.selectionStart
    const end = trigger?.end ?? field.selectionEnd
    const left = draft.prompt.slice(0, start)
    const insert = /[a-zA-Z0-9_./:]$/.test(left) ? ' ' + kind : kind
    change(left + insert + draft.prompt.slice(end), start + insert.length)
    focusAt(start + insert.length)
  }
  function pick(option: Option) {
    if (!trigger) return
    if ('more' in option) { setLimit(limit + pageSize); return }
    const left = draft.prompt.slice(0, trigger.start)
    const right = draft.prompt.slice(trigger.end)
    const insert = 'skill' in option ? option.skill.promptTemplate : ''
    const prompt = left + insert + right
    if (prompt.length > 12_000) { setError('指令过长，请先缩短草稿。'); return }
    try {
      const contexts = 'ref' in option ? addContext(draft.contexts, option.ref) : draft.contexts
      setDraft(previous => ({
        ...previous, prompt, contexts,
        ...('skill' in option && { skillId: option.skill.id, mode: option.skill.defaultMode })
      }))
      setError('')
      setTrigger(null)
      if ('manage' in option) onManage()
      else focusAt(left.length + insert.length)
    } catch (reason) { setError(errorText(reason)) }
  }
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (composingRef.current || composing(event.nativeEvent)) { event.stopPropagation(); return }
    if (trigger) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setTrigger(null)
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        if (options.length) setActive((active + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
        return
      }
      if (!event.shiftKey && (event.key === 'Enter' || event.key === 'Tab') && options[active]) {
        event.preventDefault()
        pick(options[active])
        return
      }
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) setTrigger(null)
    }
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    if (ready) { setError(''); onSend() }
  }

  async function attach(files: File[]) {
    if (!files.length || disabled) return
    const issue = validateImages(files, draft.images.length + reserved.current)
    if (issue) { setError(issue); return }
    // Reserve before reading, so two rapid pastes cannot bypass the four-image cap.
    const request = generation.current
    reserved.current += files.length
    setError('')
    setReading(true)
    try {
      const images = await Promise.all(files.map(readImage))
      if (request === generation.current) setDraft(previous => ({ ...previous, images: [...previous.images, ...images] }))
    } catch (reason) {
      if (request === generation.current) setError(errorText(reason))
    }
    finally {
      reserved.current -= files.length
      if (request === generation.current) setReading(reserved.current > 0)
    }
  }

  return <div className="ag-composer" data-dragging={dragging}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setTrigger(null) }}
    onDragOver={event => {
      if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragging(true) }
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false)
    }}
    onDrop={event => {
      if (!event.dataTransfer.files.length) return
      event.preventDefault()
      event.stopPropagation()
      setDragging(false)
      void attach(Array.from(event.dataTransfer.files))
    }}
    onPaste={event => {
      const files = Array.from(event.clipboardData.files)
      if (!files.length) {
        for (const item of event.clipboardData.items) {
          const file = item.kind === 'file' && item.getAsFile()
          if (file) files.push(file)
        }
      }
      if (files.length) { event.preventDefault(); void attach(files) }
    }}>
    <AnimatePresence>
      {trigger && <motion.div className="ag-pop ag-options" ref={menu} initial={entrance} animate={visible}
        exit={{ opacity: 0 }} transition={snappy} role="listbox" id={id} aria-label={trigger.kind === '@' ? '挂载上下文' : '选择技能'}>
        {options.length === 0 && <p className="ag-empty-note">没有匹配的上下文</p>}
        {options.map((option, index) => <div role="presentation" data-manage={'manage' in option} key={'ref' in option ? contextKey(option.ref)
          : 'skill' in option ? option.skill.id : 'more' in option ? option.group : 'manage'}>
          {option.group && options[index - 1]?.group !== option.group && <div className="ag-group">{option.group}</div>}
          <Button role="option" tabIndex={-1} aria-selected={active === index} id={id + '-' + index}
            onMouseDown={event => event.preventDefault()} onMouseMove={() => setActive(index)} onClick={() => pick(option)}>
            <OptionLabel option={option} />
          </Button>
        </div>)}
      </motion.div>}
    </AnimatePresence>
    {draft.contexts.length > 0 && <div className="ag-contexts ag-row ag-wrap">
      {draft.contexts.map(ref => <ContextChip key={contextKey(ref)} context={ref} onRemove={() =>
        setDraft(previous => ({ ...previous, contexts: previous.contexts.filter(item => item !== ref) }))} />)}
    </div>}
    {(reading || draft.images.length > 0) && <div className="ag-images ag-row">
      {draft.images.map(image => <div key={image.id} className="ag-thumb">
        <img src={image.dataUrl} alt={image.name} />
        <IconButton label={'移除图片 ' + image.name} onClick={() => {
          setDraft(previous => ({ ...previous, images: previous.images.filter(item => item.id !== image.id) }))
          setError('')
        }}><X size={12} /></IconButton>
      </div>)}
      {reading && <span className="ag-meta" role="status">读取图片中…</span>}
    </div>}
    <textarea ref={input} aria-label="给 Agent 的指令" maxLength={12000} rows={2} value={draft.prompt}
      readOnly={disabled} placeholder={pending ? '请先处理上方审批，可在这里起草下一条指令' : '输入指令，@ 挂载资料，/ 选择技能'}
      aria-autocomplete="list" aria-controls={trigger ? id : undefined}
      aria-activedescendant={trigger && options[active] ? id + '-' + active : undefined}
      onChange={event => change(event.target.value, event.target.selectionStart)}
      onCompositionStart={() => { composingRef.current = true }}
      onCompositionEnd={() => { composingRef.current = false }}
      onClick={() => setTrigger(null)} onKeyDown={keyDown} />
    {error && <p className="ag-error" role="alert">{error}</p>}
    <div className="ag-row ag-toolbar">
      <ModeSwitch value={draft.mode} disabled={disabled} onChange={mode => setDraft(previous => ({ ...previous, mode }))} />
      <IconButton disabled={disabled} label="挂载上下文" title="挂载上下文 (@)" onClick={() => openMenu('@')}><AtSign size={16} /></IconButton>
      <IconButton disabled={disabled} label="选择技能" title="选择技能 (/)" onClick={() => openMenu('/')}><Slash size={14} /></IconButton>
      <IconButton disabled={disabled} label="添加图片" title="添加图片 · 支持粘贴和拖放" onClick={() => fileInput.current?.click()}>
        <ImagePlus size={16} />
      </IconButton>
      <input hidden type="file" multiple accept={imageTypes} ref={fileInput} onChange={event => {
        void attach(Array.from(event.target.files ?? []))
        event.target.value = ''
      }} />
      {running ? <IconButton className="ag-send ag-end" label="停止" onClick={onStop}><Square size={12} fill="currentColor" /></IconButton>
        : <IconButton className="ag-send ag-end" label="发送" title="发送 (Enter)" disabled={!ready} onClick={onSend}>
          <ArrowUp size={17} strokeWidth={2.2} />
        </IconButton>}
    </div>
    {dragging && <span className="ag-drop"><Plus size={18} />松开以添加图片</span>}
  </div>
}
