import { useEffect, useState } from 'react'
import { BookOpen, ChevronRight, Globe, PencilLine, Plug, Route } from 'lucide-react'
import type { AgentToolStep } from '../../../../shared/contracts/agent'
import { Button, Reveal } from './ui'

const categories = { read: BookOpen, write: PencilLine, web: Globe, mcp: Plug }
const statuses = { running: '运行中', done: '完成', error: '失败', awaiting_approval: '待审批', rejected: '已拒绝' }

function duration(step: AgentToolStep, now: number) {
  const ms = Math.max(0, (step.finishedAt ?? now) - step.startedAt)
  if (!step.finishedAt && step.status !== 'running') return ''
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s'
}

function Steps({ steps, live }: { steps: AgentToolStep[]; live: boolean }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [live])
  return <ol>
    {steps.map(step => {
      const Icon = categories[step.category]
      return <li key={step.id} data-status={step.status}>
        <span className="ag-step-glyph"><Icon size={13} /></span>
        <div className="ag-grow">
          <div className="ag-row">
            <strong className="ag-grow">{step.label}</strong>
            <span className="ag-step-state">{statuses[step.status]}</span>
            <span className="ag-meta">{duration(step, now)}</span>
          </div>
          <code>{step.toolName}{step.argsPreview && ' · ' + step.argsPreview}</code>
          {step.summary && <p>{step.summary}</p>}
          {step.error && <p className="ag-error">{step.error}</p>}
        </div>
      </li>
    })}
  </ol>
}

export function ToolStepsTrail({ steps, running }: { steps: AgentToolStep[]; running?: boolean }) {
  const live = running ?? steps.some(step => step.status === 'running')
  const [open, setOpen] = useState(live)
  useEffect(() => setOpen(live), [live])
  if (!steps.length) return null
  const labels = new Map<string, number>()
  for (const step of steps) labels.set(step.label, (labels.get(step.label) ?? 0) + 1)
  const summary = Array.from(labels, ([label, n]) => label + (n > 1 ? ' ×' + n : '')).join('、')
  return <div className="ag-steps">
    <Button aria-expanded={open} onClick={() => setOpen(!open)} title={summary}>
      <Route size={14} />{live ? '正在执行' : '已执行'} {steps.length} 步
      <span className="ag-clip ag-grow">· {live ? steps.at(-1)?.label : summary}</span>
      <ChevronRight size={14} />
    </Button>
    <Reveal open={open}><Steps steps={steps} live={live} /></Reveal>
  </div>
}
