import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowUpRight, CalendarCheck2, CalendarPlus, Check, FilePlus2, LayoutTemplate, Square, SquareCheck, X } from 'lucide-react'
import { displayTitle, parseLine } from '../../../shared/text'
import type { DocumentDetail, DocumentSummary } from '../../../shared/types'
import { PageIcon } from '../../components/common'
import { MountainCover } from '../../components/MountainCover'
import { SPRING_SNAPPY } from '../../motion'
import { errorMessage, workbenchApi } from './api'
import { useSplitStore } from './splitStore'
import { WorkbenchDialog, WorkbenchSearch } from './WorkbenchDialog'

export interface TemplatesModalProps {
  open?: boolean
  onClose: () => void
  startSaving?: boolean
  currentDocId?: string | null
  parentId?: string | null
  vaultId?: string
  beforeSave?: () => Promise<boolean>
  onCreated?: (doc: DocumentDetail) => void
  onSaved?: (template: DocumentDetail) => void
}

function PreviewLine({ text }: { text: string }) {
  const block = parseLine(text)
  if (block.type === 'heading') return <h4 data-level={block.level}>{block.text}</h4>
  if (!text.trim()) return <div className="wb-line-space" />
  if (text.startsWith('> ')) return <blockquote>{text.slice(2)}</blockquote>
  const task = /^- \[([ xX])\] (.*)$/.exec(text)
  if (task) {
    const Box = task[1] === ' ' ? Square : SquareCheck
    return <p className="wb-task"><Box size={14} />{task[2]}</p>
  }
  return <p>{text.startsWith('- ') ? '•  ' + text.slice(2) : text}</p>
}

function TemplatePreview({ template }: { template: DocumentSummary }) {
  const [preview, setPreview] = useState<DocumentDetail | null>(null)
  const [error, setError] = useState('')
  const reduced = useReducedMotion()
  useEffect(() => {
    let live = true
    void window.hjmnote.documents.get(template.id).then(page => {
      if (!live) return
      if (!page || page.kind !== 'template' || page.deletedAt !== null) setError('此模板已不可用')
      else setPreview(page)
    }, reason => { if (live) setError(errorMessage(reason)) })
    return () => { live = false }
  }, [template.id, template.revision])
  const lines = preview?.plainText.split('\n', 301)
  return <motion.article className="wb-preview" aria-label="模板预览" data-font={template.fontFamily}
    tabIndex={0} initial={reduced ? false : { opacity: 0, y: 4, scale: .99 }} animate={{ opacity: 1, y: 0, scale: 1 }}
    transition={SPRING_SNAPPY}>
    {template.cover === 'mountains' && <MountainCover />}
    <div className="wb-preview-meta"><PageIcon icon={template.icon} size={17} />模板预览
      <span>{template.wordCount} 字</span>
    </div>
    <h3>{displayTitle(template.title)}</h3>
    {error && <p className="wb-error" role="alert">{error}</p>}
    {lines?.slice(0, 300).map((line, index) => <PreviewLine key={index} text={line} />)}
    {lines && lines.length > 300 && <p className="wb-preview-meta">预览前 300 行，创建时保留完整内容</p>}
  </motion.article>
}

function TemplatesContent({ onClose, startSaving = false, currentDocId, parentId, vaultId, onCreated, onSaved, beforeSave }: TemplatesModalProps) {
  const [templates, setTemplates] = useState<DocumentSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<string>()
  const [dailyId, setDailyId] = useState<string | null>(null)
  const [vault, setVault] = useState<string>()
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState(startSaving)
  const [name, setName] = useState('')
  const [pending, setPending] = useState<'create' | 'save' | 'default'>()
  const [error, setError] = useState('')
  const reduced = useReducedMotion()
  const list = useRef<HTMLDivElement>(null)
  const focusSaved = useRef<string | null>(null)
  const group = useId()
  const visible = templates.filter(template =>
    displayTitle(template.title).toLowerCase().includes(query.trim().toLowerCase()))
  const choice = visible.find(template => template.id === selected) ?? visible[0]
  const isDefault = !!choice && choice.id === dailyId

  useLayoutEffect(() => {
    if (!choice || focusSaved.current !== choice.id) return
    focusSaved.current = null
    list.current?.querySelector<HTMLElement>('[aria-selected=true]')?.focus()
  }, [choice])

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const api = workbenchApi()
        const rows = await api.listTemplates()
        if (!active) return
        setTemplates(rows)
        setLoading(false)
        const id = vaultId ?? (await window.hjmnote.vault.getStatus()).activeVault.id
        const preferences = await api.getPreferences(id)
        if (active) { setVault(id); setDailyId(preferences.dailyTemplateId) }
      } catch (reason) {
        if (active) { setLoading(false); setError(errorMessage(reason)) }
      }
    }
    void load()
    return () => { active = false }
  }, [vaultId])

  async function save() {
    if (!currentDocId || pending) return
    setPending('save')
    setError('')
    try {
      if (beforeSave && !await beforeSave()) throw new Error('当前文档还没有保存成功，请重试')
      const page = await workbenchApi().saveAsTemplate({ docId: currentDocId, title: name.trim() || undefined })
      focusSaved.current = page.id
      setTemplates(rows => [...rows, page])
      setSelected(page.id)
      setQuery('')
      setName('')
      setSaving(false)
      onSaved?.(page)
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setPending(undefined) }
  }

  async function create(template = choice) {
    if (!template || pending) return
    setError('')
    setPending('create')
    try {
      const doc = await workbenchApi().createFromTemplate({ templateId: template.id, parentId })
      if (onCreated) onCreated(doc)
      else useSplitStore.getState().openTab({ id: doc.id, refId: doc.id, kind: 'document', title: doc.title })
      onClose()
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setPending(undefined) }
  }

  async function toggleDefault() {
    if (!choice || !vault || pending) return
    const dailyTemplateId = isDefault ? null : choice.id
    setDailyId(dailyTemplateId)
    setPending('default')
    setError('')
    try {
      await workbenchApi().updatePreferences({ vaultId: vault, dailyTemplateId })
    } catch (reason) {
      setDailyId(dailyId)
      setError(errorMessage(reason))
    } finally { setPending(undefined) }
  }

  return <>
    <header className="wb-modal-heading">
      <LayoutTemplate size={17} /><h2>模板库</h2>
      <button type="button" className="wb-icon" aria-label="关闭模板库" onClick={onClose}><X size={16} /></button>
    </header>
    <div className="wb-templates-body">
      <aside className="wb-template-sidebar">
        <WorkbenchSearch label="搜索模板" autoFocus={!saving} value={query} setValue={setQuery} />
        <div className="wb-template-count">全部模板<span>{visible.length}</span></div>
        <div ref={list} className="wb-template-list" role="listbox" aria-label="选择模板">
          {visible.map((template, index) => {
            const active = template.id === choice?.id
            return <button type="button" key={template.id} className="wb-template-option" role="option"
              aria-selected={active} tabIndex={active ? 0 : -1} onClick={() => setSelected(template.id)}
              onKeyDown={event => {
                let target = index
                if (event.key === 'ArrowDown') target++
                else if (event.key === 'ArrowUp') target--
                else if (event.key === 'Home') target = 0
                else if (event.key === 'End') target = visible.length - 1
                else if (event.key === 'Enter') { event.preventDefault(); void create(template); return }
                else return
                event.preventDefault()
                target = (target + visible.length) % visible.length
                setSelected(visible[target]!.id)
                list.current?.querySelectorAll<HTMLElement>('[role=option]')[target]?.focus()
              }}>
              {active && <motion.span className="wb-template-fill" layoutId={'template-' + group}
                transition={reduced ? { duration: 0 } : SPRING_SNAPPY} />}
              <span className="wb-template-glyph"><PageIcon icon={template.icon} size={15} /></span>
              <span className="wb-clip">{displayTitle(template.title)}</span>
              {dailyId === template.id ? <CalendarCheck2 size={14} aria-label="日记默认模板" /> :
                active && <Check size={14} />}
            </button>
          })}
        </div>
        {!visible.length && <p className="wb-no-matches">{loading ? '正在读取模板…' : '没有匹配的模板'}</p>}
        <AnimatePresence initial={false}>
          {saving && <motion.form className="wb-template-save" onSubmit={event => { event.preventDefault(); void save() }}
            initial={reduced ? false : { y: 4, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ opacity: 0 }}
            transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>
            <input autoFocus data-wb-autofocus aria-label="模板名称" value={name} placeholder="默认使用文档标题" maxLength={1024}
              onChange={event => setName(event.target.value)} />
            <button className="wb-icon" type="submit" disabled={!!pending} aria-label="确认保存模板"><Check size={16} /></button>
            <button className="wb-icon" type="button" disabled={!!pending}
              aria-label="取消保存" onClick={() => setSaving(false)}><X size={14} /></button>
          </motion.form>}
        </AnimatePresence>
        {!saving && <button className="wb-action wb-save-trigger" disabled={!currentDocId || !!pending}
          title={currentDocId ? undefined : '请先打开一篇文档'} onClick={() => setSaving(true)}>
          <FilePlus2 size={15} />保存当前文档为模板
        </button>}
      </aside>
      <div className="wb-preview-wrap">
        {choice ? <TemplatePreview key={choice.id} template={choice} /> :
          <div className="wb-blank"><LayoutTemplate size={24} />{loading ? '正在读取模板…' : '选择模板，预览页面内容'}</div>}
      </div>
    </div>
    <footer className="wb-template-footer">
      {error && <p className="wb-error" role="alert">{error}</p>}
      {choice && vault && <button type="button" className="wb-action wb-default" aria-pressed={isDefault}
        disabled={!!pending} onClick={() => void toggleDefault()}>
        {isDefault ? <CalendarCheck2 size={15} /> : <CalendarPlus size={15} />}
        {isDefault ? '取消日记默认模板' : '设为日记默认模板'}
      </button>}
      <button type="button" className="wb-action wb-primary" disabled={!choice || !!pending}
        onClick={() => void create()}>{pending === 'create' ? '正在创建…' : '使用此模板创建'}<ArrowUpRight size={15} /></button>
    </footer>
  </>
}

export function TemplatesModal(props: TemplatesModalProps) {
  return <WorkbenchDialog title="模板库" open={props.open ?? true} onClose={props.onClose}>
    <TemplatesContent key={props.vaultId} {...props} />
  </WorkbenchDialog>
}
