import { useState } from 'react'
import { motion } from 'motion/react'
import { ArrowUpRight, Check, CircleCheck, ClipboardCheck, FileText, PanelsTopLeft, Table2, Undo2 } from 'lucide-react'
import type { AgentExecutionResult, AgentWriteProposal } from '../../../../shared/contracts/agent'
import { ActionPreview, actionTitle } from './ActionPreview'
import { errorText } from './AgentSessions'
import { ReviewActions } from './PlanApprovalCard'
import type { AgentContextCandidate, OpenCitation, OpenEntity, Review } from './types'
import { Button, useAgentMotion } from './ui'

export function WriteApprovalCard({ proposal, onDecision, disabled }: {
  proposal: AgentWriteProposal; onDecision: Review; disabled?: boolean
}) {
  const { entrance, visible, snappy } = useAgentMotion()
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set())
  const ids = proposal.actions.map(action => action.id)
  const selected = ids.filter(id => !excluded.has(id))
  function toggle(id: string) {
    const next = new Set(excluded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setExcluded(next)
  }
  return <motion.section className="ag-card" aria-label="变更审批" initial={entrance} animate={visible} transition={snappy}>
    <div className="ag-card-head">
      <div className="ag-row">
        <div className="ag-eyebrow"><ClipboardCheck size={15} />待审批 · {ids.length} 项变更</div>
        <Button className="ag-small ag-end" disabled={disabled} onClick={() => setExcluded(new Set())}>全选</Button>
        <Button className="ag-small" disabled={disabled} onClick={() => setExcluded(new Set(selected))}>反选</Button>
      </div>
      <h3>{proposal.summary}</h3>
    </div>
    {proposal.actions.map(action => {
      const checked = !excluded.has(action.id)
      return <div className="ag-action" key={action.id} data-excluded={!checked}>
        <Button role="checkbox" aria-checked={checked} disabled={disabled} className="ag-checkbox" onClick={() => toggle(action.id)}>
          <span className="ag-check">{checked && <Check size={12} strokeWidth={2.5} />}</span>
          {actionTitle(action)}
        </Button>
        <div className="ag-action-body"><ActionPreview action={action} /></div>
      </div>
    })}
    <ReviewActions key={proposal.interruptId} interruptId={proposal.interruptId}
      onDecision={onDecision} selected={selected} disabled={disabled} />
  </motion.section>
}

function actionTitles(proposal: AgentWriteProposal | null | undefined, result: AgentExecutionResult) {
  const titles = new Map<string, string>()
  for (const action of proposal?.actions ?? []) {
    if (!result.approvedActionIds.includes(action.id)) continue
    if (action.kind === 'canvas_nodes' && action.canvasId) titles.set(action.canvasId, action.canvasTitle)
    if (action.kind === 'database_action' && action.databaseId) titles.set(action.databaseId, action.databaseTitle)
    if (action.kind === 'edit_document' || action.kind === 'organize_doc') titles.set(action.docId, action.docTitle)
  }
  return titles
}

export function ExecutionResultBar({ result, proposal, candidates, onOpenCitation, onOpenEntity, onRollback, reverted }: {
  result: AgentExecutionResult
  proposal?: AgentWriteProposal | null
  onOpenCitation: OpenCitation
  candidates: AgentContextCandidate
  onOpenEntity: OpenEntity
  onRollback: (result: AgentExecutionResult) => Promise<void>
  reverted: boolean
}) {
  const { entrance, visible, snappy } = useAgentMotion()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { rollback, appliedCount, failed, rejectedActionIds } = result
  const undone = rollback?.rolledBack || reverted
  const titles = actionTitles(proposal, result)
  async function undo() {
    if (busy || undone) return
    setBusy(true)
    setError('')
    try { await onRollback(result) }
    catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }
  const groups = [
    ['document', result.touchedDocIds, '文档', FileText],
    ['database', result.touchedDatabaseIds, '多维表', Table2],
    ['canvas', result.touchedCanvasIds, '白板', PanelsTopLeft]
  ] as const
  return <motion.section className="ag-result" initial={entrance} animate={visible} transition={snappy}
    data-undone={!!undone} aria-label="执行结果">
    <div className="ag-row ag-wrap">
      <strong className="ag-row" role="status">
        {appliedCount > 0 && <CircleCheck size={15} />}
        {undone ? '已撤回' : '已应用 ' + appliedCount + ' 项变更'}
      </strong>
      {!undone && appliedCount > 0 && rollback &&
        <Button className="ag-undo ag-end" onClick={() => void undo()} disabled={busy}>
          <Undo2 size={13} />{busy ? '撤回中…' : '一键撤回'}
        </Button>}
    </div>
    {!undone && !!rollback?.snapshotIds.length && <p>执行前已自动保存版本快照</p>}
    {!undone && <div className="ag-row ag-wrap">
      {groups.map(([kind, ids, name, Icon]) => ids.map((id, index) => {
        const list = kind === 'database' ? candidates.databases : candidates.documents
        const title = list.find(item => item.id === id)?.title || titles.get(id)
          || rollback?.snapshotIds.find(item => item.docId === id)?.docTitle || name + ' ' + (index + 1)
        return <Button key={kind + id} className="ag-chip" disabled={!onOpenEntity && kind !== 'document'}
          title={'打开' + name + ' · ' + title} onClick={() => {
            if (onOpenEntity) onOpenEntity({ kind, id })
            else if (kind === 'document') onOpenCitation({ docId: id })
          }}>
          <Icon size={12} /><span className="ag-clip">{title}</span><ArrowUpRight size={11} />
        </Button>
      }))}
    </div>}
    {!!rejectedActionIds.length && <p>已跳过 {rejectedActionIds.length} 项</p>}
    {failed.map(item => <p key={item.actionId} className="ag-error">未能应用 · {item.message}</p>)}
    {error && <p className="ag-error" role="alert">{error}</p>}
  </motion.section>
}
