import { useCallback, useId, useState } from 'react'
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { SPRING_PANEL, SPRING_SNAPPY } from '../../motion'
import { getClient, useKnowledgeQuery, type KnowledgeNavigation } from './client'
import { GraphCanvas } from './GraphCanvas'
import { Action, Retry } from './ui'

export interface LocalGraphWidgetProps extends KnowledgeNavigation {
  docId: string
  onOpenGlobalGraph: () => void
  defaultExpanded?: boolean
}

export function LocalGraphWidget({ client, docId, onOpenDocument, onOpenGlobalGraph, defaultExpanded = true }: LocalGraphWidgetProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [depth, setDepth] = useState<1 | 2>(1)
  const load = useCallback(() => getClient(client).knowledge.getGraph({ centerDocId: docId, depth }),
    [client, docId, depth])
  const { data, error, refresh } = useKnowledgeQuery(expanded ? load : null, client)
  const id = useId()
  const reduced = useReducedMotion()
  const snappy = reduced ? { duration: 0 } : SPRING_SNAPPY
  return <section className="kn-local">
    <header>
      <Action className="kn-section-title" label="局部图谱" aria-controls={id}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <motion.span animate={{ rotate: expanded ? 90 : 0 }} transition={snappy}>
          <ChevronRight size={13} />
        </motion.span>局部图谱
      </Action>
      <span className="kn-spacer" />
      {expanded && <LayoutGroup id={id}><div className="kn-segment" role="group" aria-label="图谱深度">
        {([1, 2] as const).map(value => <motion.button type="button" key={value} aria-pressed={depth === value}
          onClick={() => setDepth(value)} whileTap={reduced ? undefined : { scale: .97 }}>
          {depth === value && <motion.span layoutId="kn-hops" className="kn-indicator" transition={snappy} />}
          {value} 跳
        </motion.button>)}
      </div></LayoutGroup>}
      <Action label="在主视图打开全局图谱" onClick={onOpenGlobalGraph}><ArrowUpRight size={15} /></Action>
    </header>
    <AnimatePresence initial={false}>
      {expanded && <motion.div id={id} className="kn-collapse" initial={{ opacity: 0, height: 0 }}
        animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}
        transition={reduced ? { duration: 0 } : SPRING_PANEL}>
        <div className="kn-mini">
          <GraphCanvas local data={data} activeId={docId} onOpen={node => onOpenDocument(node.id)} />
          {error ? <div className="kn-graph-message"><Retry retry={refresh} /></div>
            : data && data.nodes.length < 2 && <p className="kn-no-neighbors">暂无相邻页面</p>}
        </div>
      </motion.div>}
    </AnimatePresence>
  </section>
}
