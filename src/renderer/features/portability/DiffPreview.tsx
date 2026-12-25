import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowDown, ArrowRight, ArrowUp, Columns2, Rows2 } from 'lucide-react'
import { computeLineDiff, richDocToMarkdown, type DiffLine, type DiffResult, type SnapshotDetail } from '../../../shared/contracts/portability'
import { displayTitle } from '../../../shared/text'
import type { DocumentDetail } from '../../../shared/types'
import { SPRING_SNAPPY } from '../../motion'
import { diffRows } from './diffRows'
import { Button, Segments, useEntrance } from './ui'

export type HistoryDocument = Pick<DocumentDetail, 'id' | 'title' | 'wordCount' | 'plainText' | 'content' | 'revision'>

function Line({ line, side, digits }: { line?: DiffLine; side: 'left' | 'right' | 'both'; digits: number }) {
  if (!line) return <div className="pt-line pt-spacer" role="cell" />
  const { kind, oldLine, newLine } = line
  return <div className="pt-line" role="cell" data-kind={kind}>
    {side !== 'right' && <span style={{ width: digits + 'ch' }}>{oldLine}</span>}
    {side !== 'left' && <span style={{ width: digits + 'ch' }}>{newLine}</span>}
    <b aria-label={kind === 'remove' ? '删除' : kind === 'add' ? '新增' : undefined}>
      {kind === 'add' ? '+' : kind === 'remove' ? '−' : ''}
    </b>
    <code>{line.text || '\u00a0'}</code>
  </div>
}

function Lines({ diff, split }: { diff: DiffResult; split: boolean }) {
  const scroller = useRef<HTMLDivElement>(null)
  const { rows, changes } = useMemo(() => diffRows(diff.lines, split), [diff, split])
  const [index, setIndex] = useState(0)
  const digits = Math.max(2, String(diff.lines.length).length)
  const virtual = useVirtualizer({
    count: rows.length, estimateSize: () => 28, overscan: 10, getScrollElement: () => scroller.current
  })
  const current = Math.min(index, changes.length - 1)
  const active = changes[current]
  useEffect(() => { virtual.measure() }, [split, virtual])
  useEffect(() => {
    if (active !== undefined) virtual.scrollToIndex(active, { align: 'center' })
  }, [active, split, virtual])
  function navigate(direction: number) {
    if (!changes.length) return
    const next = (current + direction + changes.length) % changes.length
    if (next === current) virtual.scrollToIndex(changes[next]!, { align: 'center' })
    else setIndex(next)
  }
  return <>
    <div className="pt-counts">
      {changes.length ? <>
        <span className="pt-tag" data-tone="plus" aria-label={'新增 ' + diff.addedCount + ' 行'}>+{diff.addedCount}</span>
        <span className="pt-tag" data-tone="minus" aria-label={'删除 ' + diff.removedCount + ' 行'}>−{diff.removedCount}</span>
        <span className="pt-change" aria-live="polite">第 {current + 1} / {changes.length} 处改动</span>
        <Button className="pt-icon" title="上一处改动" aria-label="上一处改动" onClick={() => navigate(-1)}><ArrowUp size={14} /></Button>
        <Button className="pt-icon" title="下一处改动" aria-label="下一处改动" onClick={() => navigate(1)}><ArrowDown size={14} /></Button>
      </> : <span>快照与当前版本的文字一致</span>}
    </div>
    <div className="pt-code" role="table" aria-label="版本差异" aria-rowcount={rows.length} tabIndex={0}
      data-split={split} ref={scroller}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map(item => {
          const row = rows[item.index]!
          return <div role="row" key={item.key} className="pt-code-row" data-index={item.index}
            data-current={item.index === active} aria-rowindex={item.index + 1} ref={virtual.measureElement}
            style={{ transform: 'translateY(' + item.start + 'px)' }}>
            <Line digits={digits} line={row.left} side={split ? 'left' : 'both'} />
            {split && <Line digits={digits} line={row.right} side="right" />}
          </div>
        })}
      </div>
    </div>
  </>
}

const views = [
  { value: 'unified', label: '合并', icon: Rows2 },
  { value: 'split', label: '并排', icon: Columns2 }
] as const

export function DiffPreview({ snapshot, document: doc }: { snapshot?: SnapshotDetail; document: HistoryDocument }) {
  const [compare, setCompare] = useState(true)
  const [view, setView] = useState<'unified' | 'split'>('unified')
  const reduced = useReducedMotion()
  const spring = useEntrance()
  const title = snapshot?.documentTitle ?? snapshot?.title ?? ''
  const before = useMemo(() => snapshot ? richDocToMarkdown(snapshot.content, snapshot.plainText) : '', [snapshot])
  const after = useMemo(() => compare ? richDocToMarkdown(doc.content, doc.plainText) : '', [compare, doc.content, doc.plainText])
  const diff = useMemo(() => {
    if (!snapshot || !compare) return null
    if (title === doc.title) return computeLineDiff(before, after)
    return computeLineDiff('# ' + title + '\n' + before, '# ' + doc.title + '\n' + after)
  }, [snapshot, compare, title, doc.title, before, after])
  // Stay mounted during detail requests to keep the reader's layout choice,
  // without ever showing the previously selected version under a new date.
  if (!snapshot) return null
  return <>
    <div className="pt-diff-tools">
      <Button role="switch" className="pt-switch" aria-checked={compare} onClick={() => setCompare(!compare)}>
        <span><motion.span initial={false} animate={{ x: compare ? 12 : 0 }}
          transition={reduced ? { duration: 0 } : SPRING_SNAPPY} /></span>对比当前版本
      </Button>
      {compare && <Segments<'unified' | 'split'> label="差异视图" items={views} value={view} onChange={setView} />}
    </div>
    {diff ? <motion.div key={snapshot.id} className="pt-diff" {...spring}>
      <div className="pt-compare-labels" data-split={view === 'split'}>
        <span title={snapshot.title}>快照 · {displayTitle(snapshot.title)}</span>
        {view === 'unified' && <ArrowRight size={13} aria-hidden />}
        <span>当前版本</span>
      </div>
      <Lines diff={diff} split={view === 'split'} />
    </motion.div> : <motion.article className="pt-snapshot-text" tabIndex={0} key={snapshot.id} {...spring}>
      <h3>{displayTitle(title)}</h3>{before || '此版本暂无正文'}
    </motion.article>}
  </>
}
