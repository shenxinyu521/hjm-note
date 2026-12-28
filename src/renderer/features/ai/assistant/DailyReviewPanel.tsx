import { useId } from 'react'
import { CalendarDays, CalendarRange, FilePlus2, NotebookPen, RotateCcw, Square } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { AiReviewPeriod } from '../../../../shared/contracts/ai'
import { localDateKey } from '../../../../shared/text'
import { SPRING_SNAPPY } from '../../../motion'
import {
  AssistantButton, CitationRenderer, SaveAction, citationMarkdown, type OpenCitation, type SaveDocument, type VaultAnswer
} from './CitationRenderer'

export interface DailyReviewPanelProps {
  period: AiReviewPeriod
  onPeriodChange: (period: AiReviewPeriod) => void
  review?: VaultAnswer & { dailyKey: string }
  onGenerate: () => void
  onStop: () => void
  onOpenCitation: OpenCitation
  onAppendToDaily: (markdown: string) => void | Promise<void>
  onSaveAsDocument: SaveDocument
}

export function Segments<T extends string>({ label, items, value, onChange, disabled }: {
  label: string
  items: ReadonlyArray<{ id: T; label: string; hint?: string; disabled?: boolean }>
  value: T
  onChange: (next: T) => void
  disabled?: boolean
}) {
  const id = useId()
  const reduced = useReducedMotion()
  return <div className="va-segments" role="group" aria-label={label}>
    {items.map(item => <AssistantButton key={item.id} title={item.hint} disabled={item.disabled || disabled}
      aria-pressed={value === item.id} onClick={() => onChange(item.id)}>
      {value === item.id && <motion.span className="va-segment-bg" layoutId={reduced ? undefined : id}
        transition={SPRING_SNAPPY} />}
      <span>{item.label}</span>
    </AssistantButton>)}
  </div>
}

export function DailyReviewPanel({ period, onPeriodChange, review, onGenerate, onStop,
  onOpenCitation, onAppendToDaily, onSaveAsDocument }: DailyReviewPanelProps) {
  const today = period === 'today'
  const Icon = today ? CalendarDays : CalendarRange
  const generating = review?.status === 'streaming'
  const label = today ? '今日复盘' : '近 7 天周报'
  const day = review?.dailyKey ?? localDateKey()
  const start = new Date(day + 'T12:00:00')
  start.setDate(start.getDate() - 6)
  const range = today ? day : localDateKey(start) + ' – ' + day
  const markdown = () => citationMarkdown(review?.text ?? '', review?.citations ?? [])
  return <section className="va-review" aria-label="周期复盘">
    <Segments label="复盘周期" value={period} onChange={onPeriodChange} disabled={generating}
      items={[{ id: 'today', label: '今日复盘' }, { id: 'week', label: '近 7 天周报' }]} />
    <div className="va-intro">
      <div className="va-row va-muted"><Icon size={15} />{range}</div>
      {!review && <>
        <h3>{today ? '今天，有哪些进展？' : '回看过去七天'}</h3>
        <p>{today ? '结合日记时间轴、当天编辑的笔记和待办进度，梳理灵感与明日优先事项。'
          : '从近期日记和活跃文档中归纳关键产出、反复出现的主题与下周行动。'}</p>
      </>}
      {generating
        ? <AssistantButton className="va-button" onClick={onStop}><Square size={12} />停止生成 <kbd>Esc</kbd></AssistantButton>
        : <AssistantButton className={review ? 'va-button' : 'va-button va-primary'} onClick={onGenerate}>
          {review ? <RotateCcw size={14} /> : <Icon size={15} />}{review ? '重新生成' : '生成' + label}
        </AssistantButton>}
    </div>
    {review && <div key={review.requestId} className="va-result">
      <CitationRenderer text={review.text} citations={review.citations}
        onOpenCitation={onOpenCitation} streaming={generating} />
      {review.status === 'aborted' && <p className="va-muted" role="status">已停止生成</p>}
      {review.error && <p role="alert" className="va-error">{review.error}</p>}
      {review.status === 'done' && review.text.trim() && <div className="va-actions">
        <SaveAction label="追加到今日日记" success="已追加到日记" icon={NotebookPen}
          save={() => onAppendToDaily('## ' + label + '\n\n' + markdown())} />
        <SaveAction label="另存为复盘文档" success="已另存为文档" icon={FilePlus2}
          save={() => onSaveAsDocument(label + ' · ' + range, markdown())} />
      </div>}
    </div>}
  </section>
}
