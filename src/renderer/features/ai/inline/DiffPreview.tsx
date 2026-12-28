import { useId, useMemo, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { SPRING_SNAPPY } from '../../../motion'
import { inlineDiff } from './inlineDiff'
import './ai-inline.css'

export interface DiffPreviewProps {
  original: string
  result: string
}

export function DiffPreview({ original, result }: DiffPreviewProps) {
  const id = useId()
  const reduced = useReducedMotion()
  const [clean, setClean] = useState(false)
  const compare = !!original && !clean
  const parts = useMemo(() => compare ? inlineDiff(original, result) : [], [compare, original, result])
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  return <section className="ai-diff" data-testid="ai-diff-preview" aria-label="审阅生成结果">
    <div className="ai-diff-head">
      <span>{original && original === result ? '原文未改动' : '生成结果'}</span>
      {original && <div role="group" aria-label="预览方式" className="ai-diff-tabs">
        {(['对比视图', '纯净预览'] as const).map((label, index) => {
          const selected = clean === !!index
          return <button key={label} type="button" aria-pressed={selected} onClick={() => setClean(!!index)}
            data-testid={index ? 'ai-diff-clean' : 'ai-diff-compare'}>
            {selected && <motion.span layoutId={id} className="ai-diff-indicator" transition={transition} />}
            {label}
          </button>
        })}
      </div>}
    </div>
    <motion.div className="ai-ink" key={compare ? 'diff' : 'text'} tabIndex={0}
      data-testid="ai-preview-text" initial={reduced ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }} transition={transition}>
      {compare ? parts.map(({ kind, text }, index) =>
        kind === 'remove' ? <del key={index}>{text}</del> :
          kind === 'add' ? <ins key={index}>{text}</ins> : text) : result}
    </motion.div>
  </section>
}
