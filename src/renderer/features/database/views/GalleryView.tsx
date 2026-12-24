import { ArrowUpRight, Plus } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import type { DatabaseRowRecord } from '../../../../shared/contracts/database'
import { SPRING_SNAPPY } from '../../../motion'
import { PreviewFields } from '../Cell'
import { useDatabase } from '../context'
import { Button, Glyph } from '../ui'

// A small repeatable contour print, cut from the record's identity. No remote assets.
function Cover({ row }: { row: DatabaseRowRecord }) {
  const { detail } = useDatabase()
  const tag = detail.properties.find(p => p.type === 'multi_select')
  const values = tag && row.values[tag.id]
  const tone = tag?.config.options?.find(o => Array.isArray(values) && values.includes(o.id))?.color
  const seed = parseInt(row.id.slice(-4), 16) || 1
  const x = 40 + seed % 230
  const peak = 24 + seed % 54
  const ridge = 100 - peak
  const lines = Array.from({ length: 17 }, (_, i) =>
    `M-5 ${peak + i * 2} C${x / 2} ${ridge + i * 5} ${x} ${-12 + i * 3} ${x + 48} ${36 + i * 3}
      S 300 ${peak + i * 4} 340 ${ridge + i * 4}`)
  return <svg className="db-cover db-tint" data-tone={tone ?? 'terracotta'} viewBox="0 0 320 100"
    preserveAspectRatio="xMidYMid slice" aria-hidden>
    <circle cx={x} cy={peak / 2} r="14" fill="currentColor" opacity=".16" />
    <path d={lines[2] + ' V120 H-5 Z'} fill="currentColor" opacity=".05" />
    <path d={lines[9] + ' V120 H-5 Z'} fill="currentColor" opacity=".07" />
    <path d={lines.join(' ')} fill="none" stroke="currentColor" strokeWidth=".7" opacity=".34" />
  </svg>
}

export function GalleryView() {
  const { result, view, peek, create } = useDatabase()
  const reduced = useReducedMotion()
  return <div className="db-gallery" data-size={view.config.cardSize ?? 'md'}>
    {result.rows.map(row =>
      <motion.button key={row.id} className="db-card db-gallery-card" type="button"
        whileHover={reduced ? undefined : { y: -2 }} whileTap={reduced ? undefined : { scale: .99 }}
        transition={SPRING_SNAPPY} onClick={() => peek(row.id)}>
        <Cover row={row} />
        <div className="db-gallery-copy">
          <div className="db-card-head"><Glyph name={row.icon} />
            <span className="db-clip">{row.title || '未命名记录'}</span>
            <ArrowUpRight className="db-reveal" size={14} />
          </div>
          {row.excerpt && <p>{row.excerpt}</p>}
          <PreviewFields row={row} />
        </div>
      </motion.button>)}
    <Button className="db-add-card" onClick={() => create()}><Plus size={16} />新建记录</Button>
  </div>
}
