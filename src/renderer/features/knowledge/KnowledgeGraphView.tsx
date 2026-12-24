import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, CircleDot, Hash, Minus, Network, RotateCcw, Search, SlidersHorizontal, X } from 'lucide-react'
import type { GraphNode, GraphQueryOptions } from '../../../shared/contracts/knowledge'
import { SPRING_SNAPPY } from '../../motion'
import { getClient, useKnowledgeQuery, type KnowledgeNavigation } from './client'
import { GraphCanvas } from './GraphCanvas'
import { defaultForces, type Forces } from './layout'
import { Action, Retry, usePop } from './ui'

export interface KnowledgeGraphViewProps extends KnowledgeNavigation {
  activeDocId?: string
  initialOptions?: Omit<GraphQueryOptions, 'centerDocId' | 'depth'>
  onSelectTag?: (tagId: string) => void
}

function Switch({ label, value, onClick }: { label: string; value: boolean; onClick: () => void }) {
  const reduced = useReducedMotion()
  return <Action className="kn-toggle" role="switch" label={label} aria-checked={value} onClick={onClick}>
    {label}
    <span aria-hidden><motion.span initial={false} animate={{ x: value ? 13 : 0 }}
      transition={reduced ? { duration: 0 } : SPRING_SNAPPY}>{value && <Check size={9} />}</motion.span></span>
  </Action>
}

const sliders = [
  { key: 'charge', label: '斥力', min: 40, max: 1000, step: 10 },
  { key: 'distance', label: '连线距离', min: 40, max: 220, step: 2 },
  { key: 'gravity', label: '中心引力', min: 1, max: 24, step: 1 }
] as const

export function KnowledgeGraphView({ client, onOpenDocument, activeDocId, initialOptions, onSelectTag }: KnowledgeGraphViewProps) {
  const [input, setInput] = useState(initialOptions?.search ?? '')
  const [search, setSearch] = useState(input)
  const [composing, setComposing] = useState(false)
  const [tags, setTags] = useState(initialOptions?.includeTags ?? false)
  const [orphans, setOrphans] = useState(initialOptions?.includeOrphans ?? true)
  const [tag, setTag] = useState<{ id: string; label: string } | undefined>(
    initialOptions?.tagId ? { id: initialOptions.tagId, label: '指定标签' } : undefined)
  const [forces, setForces] = useState<Forces>(defaultForces)
  const [settings, setSettings] = useState(false)
  const controls = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const pop = usePop()
  const panelId = useId()
  useEffect(() => {
    if (composing) return
    const timer = window.setTimeout(() => setSearch(input.trim()), 130)
    return () => window.clearTimeout(timer)
  }, [input, composing])
  useEffect(() => {
    if (!settings) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !controls.current?.contains(event.target)) setSettings(false)
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [settings])
  const load = useCallback(() => getClient(client).knowledge.getGraph({
    search, includeOrphans: orphans, includeTags: tags, tagId: tag?.id
  }), [client, orphans, search, tag, tags])
  const { data, error, refresh } = useKnowledgeQuery(load, client)
  function open(node: GraphNode) {
    if (node.kind === 'document') onOpenDocument(node.id)
    else {
      setTag(node)
      onSelectTag?.(node.id)
    }
  }
  function clearFilters() {
    setInput('')
    setSearch('')
    setTag(undefined)
    setOrphans(true)
  }

  return <section className="kn-global" aria-label="知识图谱" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && settings) {
      setSettings(false)
      controls.current?.querySelector('button')?.focus()
      event.stopPropagation()
    }
    if (event.key === '/' && event.target !== searchInput.current) {
      event.preventDefault()
      searchInput.current?.focus()
    }
  }}>
    <GraphCanvas data={data} activeId={activeDocId} forces={forces} onOpen={open} />
    <div className="kn-graph-search kn-glass">
      <Search size={15} />
      <input ref={searchInput} type="text" aria-label="搜索图谱" placeholder="搜索图谱" maxLength={512} value={input}
        onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
        onChange={event => setInput(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') { setInput(''); searchInput.current?.blur() }
          if (event.key === 'Enter' && input.trim() === search && data?.nodes[0]) open(data.nodes[0])
        }} />
      {input ? <Action label="清空搜索" onClick={() => { setInput(''); searchInput.current?.focus() }}>
        <X size={14} /></Action> : <kbd>/</kbd>}
    </div>
    {tag && <Action className="kn-tag-filter kn-glass" label="取消标签筛选" onClick={() => setTag(undefined)}>
      <Hash size={13} /><span className="kn-ellipsis">{tag.label}</span><X size={12} />
    </Action>}
    <div ref={controls} className="kn-controls" onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setSettings(false)
    }}>
      <Action className="kn-settings-trigger kn-glass" label="图谱设置" aria-expanded={settings}
        aria-controls={panelId} onClick={() => setSettings(open => !open)}><SlidersHorizontal size={16} /></Action>
      <AnimatePresence>
        {settings && <motion.div id={panelId} className="kn-settings kn-glass" {...pop}>
          <h3>显示</h3>
          <Switch label="标签节点" value={tags} onClick={() => setTags(!tags)} />
          <Switch label="孤立节点" value={orphans} onClick={() => setOrphans(!orphans)} />
          <div className="kn-force-title"><h3>布局</h3>
            <Action label="重置布局参数" onClick={() => setForces(defaultForces)}><RotateCcw size={13} /></Action>
          </div>
          {sliders.map(({ key, label, min, max, step }) => <label key={key} className="kn-force">
            <span>{label}<output>{forces[key]}</output></span>
            <input type="range" aria-label={label} min={min} max={max} step={step} value={forces[key]}
              style={{ '--kn-progress': (forces[key] - min) * 100 / (max - min) + '%' } as CSSProperties}
              onChange={event => setForces({ ...forces, [key]: event.currentTarget.valueAsNumber })} />
          </label>)}
        </motion.div>}
      </AnimatePresence>
    </div>
    {data && <div className="kn-stats" aria-live="polite">
      <span><CircleDot size={13} />{data.nodes.length} 节点</span><span><Minus size={13} />{data.edges.length} 连线</span>
    </div>}
    {(error || data?.nodes.length === 0) && <motion.div className="kn-graph-message" {...pop}>
      <Network size={24} strokeWidth={1.4} />
      <p>{error || (search || tag || !orphans ? '没有符合条件的节点' : '写下第一篇笔记，开始连接想法')}</p>
      {error ? <Retry retry={refresh} /> : (search || tag || !orphans) &&
        <Action label="清除筛选" onClick={clearFilters}>清除筛选</Action>}
    </motion.div>}
  </section>
}
