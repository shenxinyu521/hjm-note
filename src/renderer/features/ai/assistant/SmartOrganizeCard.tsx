import { useState } from 'react'
import { Check, FileText, Link2, ListChecks, ScanText, Tags, type LucideIcon } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { AiApi, AiOrganizeSuggestion } from '../../../../shared/contracts/ai'
import { displayTitle } from '../../../../shared/text'
import { SPRING_SNAPPY } from '../../../motion'
import { AssistantButton } from './CitationRenderer'

type Apply = (docId: string, selections: string[]) => void | Promise<void>
export interface SmartOrganizeCardProps {
  currentDocument: { id: string; title: string } | null
  onOrganizeDocument: AiApi['organizeDocument']
  /** Only selected additions are passed. The host merges them into the current tag list. */
  onApplyTags: Apply
  /** The host inserts wiki links and unchecked tasks from these plain titles and task labels. */
  onInsertLinks: Apply
  onAppendTasks: Apply
}

interface Choice {
  value: string
  label: string
  reason?: string
  badge?: string
}

interface GroupProps {
  icon: LucideIcon
  title: string
  action: string
  items: Choice[]
  apply: (values: string[]) => void | Promise<void>
}

function SuggestionGroup({ icon: Icon, title, action, items, apply }: GroupProps) {
  const [selected, setSelected] = useState(() => new Set(items.map(item => item.value)))
  const [applied, setApplied] = useState(new Set<string>())
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const reduced = useReducedMotion()
  const unique = new Map(items.map(item => [item.value, item]))
  function toggle(value: string) {
    const next = new Set(selected)
    if (next.has(value)) next.delete(value)
    else next.add(value)
    setSelected(next)
  }
  async function commit() {
    if (!selected.size || pending) return
    setError('')
    setPending(true)
    setApplied(new Set([...applied, ...selected]))
    setSelected(new Set())
    try {
      await apply([...selected])
    } catch (cause) {
      setSelected(selected)
      setApplied(applied)
      setError(cause instanceof Error ? cause.message : '应用失败，请重试')
    } finally {
      setPending(false)
    }
  }
  return <section className="va-group" aria-label={title}>
    <header className="va-row">
      <Icon size={15} /><h4>{title}</h4><span className="va-count">{unique.size}</span>
      {unique.size > 0 && <AssistantButton className="va-link-button"
        disabled={!selected.size || pending} onClick={() => void commit()}>
        {pending ? '应用中…' : applied.size === unique.size ? '已应用' : action + (selected.size ? ' ' + selected.size : '')}
      </AssistantButton>}
    </header>
    {!unique.size && <p className="va-muted">暂无建议</p>}
    {[...unique.values()].map(({ value, label, reason, badge }) => {
      const done = applied.has(value)
      const checked = selected.has(value) || done
      return <AssistantButton key={value} role="checkbox" aria-checked={checked} disabled={done || pending}
        data-applied={done} className="va-choice" onClick={() => toggle(value)}>
        <span className="va-check">
          {checked && <motion.span initial={reduced ? false : { scale: .6 }} animate={{ scale: 1 }}
            transition={SPRING_SNAPPY}><Check size={12} strokeWidth={2.5} /></motion.span>}
        </span>
        <span className="va-choice-copy">
          <span>{label}{badge && !done && <small>{badge}</small>}{done && <small>已应用</small>}</span>
          {reason && <span className="va-muted">{reason}</span>}
        </span>
      </AssistantButton>
    })}
    {error && <p className="va-error" role="alert">{error}</p>}
  </section>
}

function Analysis({ currentDocument, onOrganizeDocument, onApplyTags, onInsertLinks, onAppendTasks }: SmartOrganizeCardProps) {
  const [suggestion, setSuggestion] = useState<AiOrganizeSuggestion>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const reduced = useReducedMotion()
  if (!currentDocument) return <div className="va-intro">
    <FileText size={22} /><h3>先打开一篇文档</h3>
    <p>选择文档后，可以从正文提炼待办，查找相关标签和笔记。</p>
  </div>
  const { id, title } = currentDocument
  async function analyze() {
    if (busy) return
    setBusy(true)
    setSuggestion(undefined)
    setError('')
    try {
      const result = await onOrganizeDocument({ docId: id })
      if (result.docId !== id) throw new Error('当前文档已改变，请重新分析')
      if (!result.summary && !result.suggestedTags.length && !result.suggestedLinks.length && !result.extractedTasks.length) {
        throw new Error('没有找到可用的整理建议，可以补充正文后重试。')
      }
      setSuggestion(result)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '分析失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  return <section className="va-organize" aria-label="智能整理">
    <div className="va-intro">
      <div className="va-row va-muted"><FileText size={14} />当前文档</div>
      <h3>{displayTitle(title)}</h3>
      <p>{suggestion?.summary || '对照库内标签和旧笔记，找出值得补上的双链与待办。勾选后再应用。'}</p>
      <AssistantButton className={suggestion ? 'va-button' : 'va-button va-primary'}
        disabled={busy} onClick={() => void analyze()}>
        <ScanText size={15} />{busy ? '正在分析…' : suggestion ? '重新分析' : '一键智能整理'}
      </AssistantButton>
    </div>
    {error && <p role="alert" className="va-error">{error}</p>}
    {suggestion && <motion.div className="va-groups" initial={reduced ? false : { y: 4, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }} transition={SPRING_SNAPPY}>
      <SuggestionGroup title="推荐标签" icon={Tags} action="应用标签" apply={values => onApplyTags(id, values)}
        items={suggestion.suggestedTags.map(({ name, existingTagId, reason }) =>
          ({ value: name, label: '#' + name, reason, badge: existingTagId ? '已有' : '新标签' }))} />
      <SuggestionGroup title="发现隐藏双链" icon={Link2} action="插入双链" apply={values => onInsertLinks(id, values)}
        items={suggestion.suggestedLinks.map(({ title, reason }) =>
          ({ value: title, label: '[[' + title + ']]', reason }))} />
      <SuggestionGroup title="提炼待办" icon={ListChecks} action="追加待办" apply={values => onAppendTasks(id, values)}
        items={suggestion.extractedTasks.map(task => ({ value: task, label: task }))} />
    </motion.div>}
  </section>
}

export function SmartOrganizeCard(props: SmartOrganizeCardProps) {
  // Switching documents also discards outstanding completions from the previous document.
  return <Analysis key={props.currentDocument?.id} {...props} />
}
