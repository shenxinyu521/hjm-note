import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { Settings2, X } from 'lucide-react'
import type { AgentMode, AgentSkill } from '../../../../shared/contracts/agent'
import { AgentComposer } from './AgentComposer'
import { AgentSessions, errorText } from './AgentSessions'
import { availableSkills, emptyDraft, mergeHandoff } from './composerModel'
import { MessageList } from './MessageList'
import { SessionHeader } from './SessionHeader'
import { SkillManagerModal } from './SkillManagerModal'
import type { AgentDraft, AgentWorkbenchDrawerProps } from './types'
import { Button, composing, IconButton, useAgentMotion } from './ui'
import './agent.css'
import './conversation.css'
import './approval.css'
import './composer.css'

export type { AgentContextCandidate, AgentWorkbenchDrawerProps } from './types'

export function AgentWorkbenchDrawer(props: AgentWorkbenchDrawerProps) {
  return <VaultWorkbench key={props.vaultId} {...props} />
}

function VaultWorkbench({ api, ref, open, onOpenChange, onStreamEvent, aiEnabled, providerLabel, quota,
  selectedModel, selectedReasoningEffort, onSelectModel, onSelectReasoningEffort,
  candidates, activeDoc, activeFolder, pendingHandoff, onConsumeHandoff, onOpenCitation,
  onOpenEntity, onVaultMutated, onOpenSettings, onSaveAsDocument }: AgentWorkbenchDrawerProps) {
  const [controller] = useState(() => new AgentSessions(api, onVaultMutated))
  const view = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot)
  const { active, loading } = view
  const [wide, setWide] = useState(false)
  const [skills, setSkills] = useState(() => availableSkills([]))
  const [managing, setManaging] = useState(false)
  const [drafts, setDrafts] = useState(() => new Map<string, AgentDraft>())
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const panel = useRef<HTMLElement>(null)
  const consumed = useRef<string | null>(null)
  const requested = useRef<string | null>(null)
  const newWhenOpen = useRef<AgentMode | null>(null)
  const { panel: transition, reduced } = useAgentMotion()
  const key = active?.id ?? ''
  const draft = drafts.get(key) ?? emptyDraft(active?.mode)
  const disabled = !aiEnabled || loading || submitting
  const running = active?.status === 'running'
  const pending = !!active?.hasPendingInterrupt || active?.status === 'awaiting_plan' || active?.status === 'awaiting_approval'

  function setDraft(change: SetStateAction<AgentDraft>) {
    setDrafts(previous => {
      const value = previous.get(key) ?? emptyDraft(active?.mode)
      return new Map(previous).set(key, typeof change === 'function' ? change(value) : change)
    })
  }

  useImperativeHandle(ref, () => ({
    newSession(mode = 'agent') {
      if (open) void controller.create(mode)
      else { newWhenOpen.current = mode; onOpenChange(true) }
    },
    manageSkills() {
      if (!open) onOpenChange(true)
      setManaging(true)
    },
    toggleWidth() {
      if (!open) onOpenChange(true)
      setWide(value => !value)
    }
  }), [controller, open, onOpenChange])

  useLayoutEffect(() => () => controller.detach(), [controller])
  useLayoutEffect(() => {
    controller.api = api
    controller.onMutation = onVaultMutated
  }, [api, controller, onVaultMutated])
  useEffect(() => controller.setQuota(quota), [controller, quota])
  useEffect(() => onStreamEvent(controller.receive), [controller, onStreamEvent])
  useEffect(() => {
    if (!open) { setManaging(false); return }
    let disposed = false
    void controller.refresh().then(() => {
      if (disposed || !newWhenOpen.current) return
      const mode = newWhenOpen.current
      newWhenOpen.current = null
      void controller.create(mode)
    })
    void controller.api.listSkills().then(items => {
      if (!disposed) setSkills(availableSkills(items))
    }).catch(reason => { if (!disposed) setError(errorText(reason)) })
    return () => { disposed = true }
  }, [controller, open])

  useEffect(() => {
    function toggle(event: KeyboardEvent) {
      if (event.defaultPrevented || composing(event) || event.repeat || event.altKey || !event.shiftKey ||
        !(event.metaKey || event.ctrlKey) || event.code !== 'KeyA' || managing) return
      event.preventDefault()
      onOpenChange(!open)
    }
    window.addEventListener('keydown', toggle)
    return () => window.removeEventListener('keydown', toggle)
  }, [onOpenChange, open, managing])

  useLayoutEffect(() => {
    if (!open) return
    const previous = document.activeElement
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected && panel.current?.contains(document.activeElement)) {
        previous.focus({ preventScroll: true })
      }
    }
  }, [open])
  useEffect(() => {
    if (!open || loading || managing) return
    input.current?.focus({ preventScroll: true })
  }, [open, loading, key, managing])

  useEffect(() => {
    if (!pendingHandoff || pendingHandoff.id === consumed.current) return
    if (!open) {
      if (requested.current !== pendingHandoff.id) {
        requested.current = pendingHandoff.id
        onOpenChange(true)
      }
      return
    }
    if (loading || submitting) return
    try {
      const next = mergeHandoff(draft, pendingHandoff)
      consumed.current = pendingHandoff.id
      setDraft(next)
      onConsumeHandoff?.(pendingHandoff.id)
      input.current?.focus()
    } catch (reason) { setError(errorText(reason)) }
  }, [open, pendingHandoff, onConsumeHandoff, onOpenChange, loading, submitting, draft])

  async function send() {
    if (disabled || running || pending || !draft.prompt.trim()) return
    const prompt = draft.prompt.trim()
    setSubmitting(true)
    setError('')
    setNotice('')
    try {
      const target = active ?? await controller.create(draft.mode)
      if (!target) return
      if (!active) setDrafts(previous => {
        const next = new Map(previous)
        next.delete('')
        return next.set(target.id, draft)
      })
      const models = view.quota?.models ?? []
      const activeModel = models.find(m => m.id === selectedModel) ?? models.find(m => m.isDefault) ?? models[0]
      const levels = activeModel?.reasoningLevels
      const effectiveEffort = activeModel?.supportsReasoning === false
        ? undefined
        : (selectedReasoningEffort && (!levels?.length || levels.includes(selectedReasoningEffort))
          ? selectedReasoningEffort
          : activeModel?.defaultReasoningEffort)
      await controller.send({
        ...draft,
        prompt,
        ...(activeModel ? { model: activeModel.id } : selectedModel ? { model: selectedModel } : {}),
        ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {})
      }, activeDoc?.id, activeFolder?.id)
      setDrafts(previous => new Map(previous).set(target.id, emptyDraft(draft.mode)))
    } catch (reason) { setError(errorText(reason)) }
    finally { setSubmitting(false) }
  }

  async function save(title: string, markdown: string) {
    if (onSaveAsDocument) {
      await onSaveAsDocument(title, markdown)
      return true
    }
    // AgentApi has no direct document write. Leave a reversible draft until the user sends it.
    const prompt = '请新建文档《' + title + '》，逐字保存以下 Markdown 内容：\n\n' + markdown
    if (draft.prompt.trim() || draft.contexts.length || draft.images.length) throw new Error('请先处理输入框中的草稿，再填入保存指令。')
    if (prompt.length > 12_000) throw new Error('回复超过指令长度上限，请复制后粘贴到新文档。')
    setDraft({ ...draft, prompt, mode: 'agent' })
    setNotice('已填入保存指令，发送后由 Agent 创建文档。')
    input.current?.focus()
    return false
  }
  function chooseSkill(skill: AgentSkill) {
    setDraft(previous => ({ ...previous, mode: skill.defaultMode, skillId: skill.id,
      prompt: [previous.prompt, skill.promptTemplate].filter(Boolean).join('\n') }))
    input.current?.focus()
  }

  if (typeof document === 'undefined') return null
  return createPortal(<MotionConfig reducedMotion="user">
    <AnimatePresence>
      {open && <motion.aside ref={panel} role="dialog" aria-label="HJM·Agent 工作台" className="ag-ui ag-drawer"
        data-testid="agent-workbench-drawer" data-wide={wide}
        initial={reduced ? false : { x: 44, opacity: 0, width: wide ? 680 : 440 }}
        animate={{ x: 0, opacity: 1, width: wide ? 680 : 440 }}
        exit={{ x: reduced ? 0 : 44, opacity: 0 }} transition={transition}
        onKeyDown={event => {
          if (event.key !== 'Escape' || composing(event.nativeEvent) || event.defaultPrevented || managing) return
          event.stopPropagation()
          if (running) void controller.abort()
          else onOpenChange(false)
        }}>
        <SessionHeader sessions={view.sessions} current={active} wide={wide} loading={loading}
          onCreate={() => void controller.create()} onSelect={controller.select}
          onRename={(id, title) => controller.rename(id, title)} onDelete={async id => {
            await controller.remove(id)
            setDrafts(previous => { const next = new Map(previous); next.delete(id); return next })
          }}
          providerLabel={providerLabel} quota={view.quota}
          selectedModel={selectedModel} selectedReasoningEffort={selectedReasoningEffort}
          onSelectModel={onSelectModel} onSelectReasoningEffort={onSelectReasoningEffort}
          onOpenSettings={onOpenSettings}
          onResize={() => setWide(!wide)} onClose={() => onOpenChange(false)} />
        {loading && !active ? <div className="ag-empty-note ag-grow" role="status">正在读取会话…</div>
          : <MessageList key={key} session={active} controller={controller} skills={skills} onSkill={chooseSkill}
            disabled={disabled} candidates={candidates} onOpenCitation={onOpenCitation} onOpenEntity={onOpenEntity} onSave={save} />}
        <div className="ag-dock">
          {!aiEnabled && <div className="ag-row ag-banner">
            AI 已关闭{onOpenSettings && <Button onClick={onOpenSettings}><Settings2 size={14} />前往设置</Button>}
          </div>}
          {(error || view.error || notice) && <div className="ag-row ag-banner" role={error || view.error ? 'alert' : 'status'}>
            <span className={'ag-grow' + (error || view.error ? ' ag-error' : '')}>{error || view.error || notice}</span>
            {view.error && <Button onClick={controller.refresh}>重新加载</Button>}
            <IconButton label="关闭提示" onClick={() => { setError(''); setNotice(''); controller.clearError() }}><X size={13} /></IconButton>
          </div>}
          <AgentComposer key={key} draft={draft} setDraft={setDraft} candidates={candidates} input={input}
            onManage={() => setManaging(true)} onSend={() => void send()} onStop={controller.abort}
            running={running} pending={pending} disabled={disabled} skills={skills} />
        </div>
      </motion.aside>}
    </AnimatePresence>
    <SkillManagerModal open={open && managing} api={api} skills={skills} onClose={() => setManaging(false)}
      onSave={skill => setSkills(items => [...items.filter(item => item.id !== skill.id), skill])}
      onDelete={id => {
        setSkills(items => items.filter(item => item.id !== id))
        setDrafts(previous => new Map(Array.from(previous, ([idKey, item]) =>
          [idKey, item.skillId === id ? { ...item, skillId: undefined } : item])))
      }} />
  </MotionConfig>, document.body)
}
