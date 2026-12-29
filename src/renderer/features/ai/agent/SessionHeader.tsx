import { useEffect, useId, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  Brain, Check, ChevronDown, ChevronRight, Cpu, Gauge, Maximize2, Minimize2, Orbit, Pencil, Plus, Search, Settings2, Trash2, X
} from 'lucide-react'
import type { AgentSessionSummary } from '../../../../shared/contracts/agent'
import type { AiCloudModelOption, AiCloudQuota, AiReasoningEffort } from '../../../../shared/contracts/ai'
import { errorText } from './AgentSessions'
import { Button, compactCount, composing, IconButton, useAgentMotion } from './ui'

interface HeaderProps {
  sessions: AgentSessionSummary[]
  current: AgentSessionSummary | null
  wide: boolean
  providerLabel: string
  quota: AiCloudQuota | null
  selectedModel?: string
  selectedReasoningEffort?: AiReasoningEffort
  onSelectModel?: (modelId: string) => void
  onSelectReasoningEffort?: (effort: AiReasoningEffort) => void
  onOpenSettings?: () => void
  onResize: () => void
  onClose: () => void
  onSelect: (id: string) => void
  onCreate: () => void
  onRename: (id: string, title: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
  loading: boolean
}

const effortMeta: Record<AiReasoningEffort, { label: string; hint: string }> = {
  none: { label: '关闭', hint: '直接回复，不展开深度思考' },
  low: { label: '低', hint: '轻量思考，响应快、开销省' },
  medium: { label: '中', hint: '速度与推理质量均衡' },
  high: { label: '高', hint: '深度多步推理，适合复杂分析' },
  max: { label: '极致', hint: '最大思考预算，适合长链路规划' }
}

const defaultEffortLevels: AiReasoningEffort[] = ['none', 'low', 'medium', 'high']

function formatMoney(value: number, currency?: 'CNY' | 'USD') {
  const symbol = currency === 'USD' ? '$' : '¥'
  if (!Number.isFinite(value) || value <= 0) return symbol + '0.00'
  if (value < 0.0001) return '<' + symbol + '0.0001'
  const digits = value < 0.01 ? 4 : 2
  return symbol + value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function priceHint(model: AiCloudModelOption, currency?: 'CNY' | 'USD') {
  const sym = currency === 'USD' ? '$' : '¥'
  return `${sym}${model.inputPricePerMillion}/M · 缓存 ${sym}${model.cacheHitPricePerMillion}/M · 输出 ${sym}${model.outputPricePerMillion}/M`
}

function Quota({ quota }: { quota: AiCloudQuota | null }) {
  if (!quota) return null
  const { creditBalance, creditSpentToday, cachedInputTokensToday, currency, dailyTokenLimit, usedTokensToday, bonusTokens = 0, unlimited } = quota
  if (creditBalance !== undefined) {
    const spent = creditSpentToday ?? quota.estimatedCostCnyToday ?? 0
    const cacheText = cachedInputTokensToday ? ' · 缓存命中 ' + compactCount(cachedInputTokensToday) : ''
    const detail = unlimited
      ? '不限云端 AI 用量 · 今日消费 ' + formatMoney(spent, currency) + cacheText
      : '余额 ' + formatMoney(creditBalance, currency) + ' · 今日消费 ' + formatMoney(spent, currency) + cacheText
    return <span className="ag-meta ag-row ag-end" title={detail}>
      <Gauge size={12} />{unlimited ? '不限量' : '余 ' + formatMoney(creditBalance, currency)}
    </span>
  }
  if (!unlimited && (dailyTokenLimit === undefined || usedTokensToday === undefined)) return null
  const remaining = Math.max(0, (dailyTokenLimit ?? 0) - (usedTokensToday ?? 0)) + bonusTokens
  const detail = unlimited ? '不限 Token 用量' :
    '今日已用 ' + usedTokensToday + ' / ' + dailyTokenLimit + ' · 加油包余额 ' + bonusTokens
  return <span className="ag-meta ag-row ag-end" title={detail}>
    <Gauge size={12} />{unlimited ? '不限量' : '余 ' + compactCount(remaining) + ' tokens'}
  </span>
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
})

function History({ sessions, current, onSelect, onCreate, onRename, onDelete, loading, close, id }: HeaderProps & {
  close: () => void; id: string
}) {
  const { entrance, visible, snappy } = useAgentMotion()
  const [query, setQuery] = useState('')
  const [edit, setEdit] = useState<{ id: string; title: string; remove: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const filtered = sessions.filter(item => item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  function cancel() {
    setEdit(null)
    setError('')
    search.current?.focus()
  }
  async function submit() {
    if (!edit || busy || (!edit.remove && !edit.title.trim())) return
    setBusy(true)
    setError('')
    try {
      if (edit.remove) await onDelete(edit.id)
      else await onRename(edit.id, edit.title.trim())
      cancel()
    } catch (reason) { setError(errorText(reason)) }
    finally { setBusy(false) }
  }
  return <motion.div className="ag-pop ag-history" role="dialog" aria-label="会话列表" id={id}
    initial={entrance} animate={visible} exit={{ opacity: 0 }} transition={snappy}
    onKeyDown={event => {
      if (composing(event.nativeEvent)) { event.stopPropagation(); return }
      if (event.key === 'Escape') {
        event.stopPropagation()
        if (edit) cancel()
        else close()
      }
      if (edit || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
      const rows = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('.ag-session-select') ?? [])
      const index = rows.findIndex(row => row === document.activeElement)
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? rows[index + 1] : rows[index < 0 ? rows.length - 1 : index - 1]
      const target = next ?? search.current
      target?.focus()
    }}>
    <div className="ag-row ag-history-search">
      <Search size={14} />
      <input ref={search} autoFocus className="ag-grow" placeholder="搜索会话" aria-label="搜索会话" value={query}
        disabled={busy} onChange={event => { setQuery(event.target.value); cancel() }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !composing(event.nativeEvent) && filtered[0]) {
            onSelect(filtered[0].id)
            close()
          }
        }} />
      <Button disabled={loading || busy} onClick={() => { onCreate(); close() }}><Plus size={14} />新会话</Button>
    </div>
    <div ref={list} className="ag-session-list">
      {!filtered.length && <p className="ag-empty-note">{query ? '未找到匹配的会话' : '还没有历史会话'}</p>}
      {filtered.map(item => <div className="ag-session" key={item.id} data-current={item.id === current?.id}>
        {edit?.id === item.id ? <>
          {edit.remove ? <span className="ag-clip ag-grow" title={item.title}>删除「{item.title}」？</span>
            : <input autoFocus className="ag-grow" aria-label="会话名称" value={edit.title} maxLength={160}
              onFocus={event => event.target.select()} disabled={busy}
              onChange={event => setEdit({ ...edit, title: event.target.value })}
              onKeyDown={event => {
                if (event.key === 'Enter' && !composing(event.nativeEvent)) void submit()
              }} />}
          <Button disabled={busy} onClick={cancel}>取消</Button>
          {edit.remove ? <Button disabled={busy} className="ag-destructive" onClick={() => void submit()}>确认删除</Button>
            : <IconButton label="保存名称" disabled={busy || !edit.title.trim()} onClick={() => void submit()}><Check size={14} /></IconButton>}
        </> : <>
          <Button className="ag-session-select" aria-current={item.id === current?.id} disabled={busy}
            onClick={() => { onSelect(item.id); close() }}>
            <span className="ag-row">
              {item.hasPendingInterrupt && <span className="ag-dot" role="img" aria-label="待审批" />}
              <strong className="ag-clip">{item.title || '新会话'}</strong>
            </span>
            <span className="ag-meta">{item.messageCount} 条 · {compactCount(item.totalTokens)} tokens · {dateFormat.format(item.updatedAt)}</span>
          </Button>
          <div className="ag-row ag-row-actions">
            <IconButton label={'重命名 ' + item.title} disabled={busy} onClick={() => {
              setError(''); setEdit({ id: item.id, title: item.title, remove: false })
            }}><Pencil size={13} /></IconButton>
            <IconButton label={'删除 ' + item.title} disabled={busy || item.status === 'running'} onClick={() => {
              setError(''); setEdit({ id: item.id, title: item.title, remove: true })
            }}><Trash2 size={13} /></IconButton>
          </div>
        </>}
      </div>)}
    </div>
    {error && <p role="alert" className="ag-error">{error}</p>}
  </motion.div>
}

export function SessionHeader(props: HeaderProps) {
  const {
    wide, current, onCreate, onClose, onResize, onOpenSettings, providerLabel, quota,
    selectedModel, selectedReasoningEffort, onSelectModel, onSelectReasoningEffort
  } = props
  const { entrance, visible, snappy } = useAgentMotion()
  const [openMenu, setOpenMenu] = useState<'history' | 'model' | 'effort' | null>(null)
  const id = useId()
  const headerRef = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  const models = quota?.models ?? []
  const activeModel = models.find(m => m.id === selectedModel)
    ?? models.find(m => m.isDefault)
    ?? models[0]
  const canPickModel = models.length > 0 && Boolean(onSelectModel)
  const supportsReasoning = activeModel ? activeModel.supportsReasoning !== false : Boolean(onSelectReasoningEffort)
  const effortLevels = activeModel?.reasoningLevels?.length ? activeModel.reasoningLevels : defaultEffortLevels
  const activeEffort: AiReasoningEffort = selectedReasoningEffort && effortLevels.includes(selectedReasoningEffort)
    ? selectedReasoningEffort
    : (activeModel?.defaultReasoningEffort && effortLevels.includes(activeModel.defaultReasoningEffort)
      ? activeModel.defaultReasoningEffort
      : effortLevels[0] ?? 'low')

  useEffect(() => {
    if (!openMenu) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && !headerRef.current?.contains(event.target)) setOpenMenu(null)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [openMenu])

  return <header className="ag-header" ref={headerRef}>
    <div className="ag-row">
      <h2 className="ag-row"><Orbit size={17} />HJM·Agent</h2>
      <div className="ag-grow">
        <Button ref={trigger} className="ag-history-trigger" aria-label="切换会话" aria-haspopup="dialog"
          aria-expanded={openMenu === 'history'} aria-controls={openMenu === 'history' ? id : undefined}
          onClick={() => setOpenMenu(openMenu === 'history' ? null : 'history')}>
          {current?.hasPendingInterrupt && <span className="ag-dot" />}
          <span className="ag-clip">{current?.title || '新会话'}</span><ChevronDown size={13} />
        </Button>
        <AnimatePresence>
          {openMenu === 'history' && <History {...props} id={id} close={() => { setOpenMenu(null); trigger.current?.focus() }} />}
        </AnimatePresence>
      </div>
      <IconButton label="新建会话" onClick={onCreate} disabled={props.loading}><Plus size={17} /></IconButton>
      <IconButton label={wide ? '切换为标准抽屉' : '切换为宽屏工作台'} aria-pressed={wide} onClick={onResize}>
        {wide ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </IconButton>
      <IconButton label="关闭工作台" title="关闭工作台 (Esc)" onClick={onClose}><X size={16} /></IconButton>
    </div>

    <div className="ag-row ag-provider">
      {canPickModel ? <div className="ag-picker-wrap">
        <Button className="ag-model" data-testid="agent-model-trigger" aria-haspopup="listbox"
          aria-expanded={openMenu === 'model'}
          aria-label={'选择模型 · ' + (activeModel?.label ?? providerLabel)}
          title={activeModel ? `${activeModel.label} (${activeModel.id}) · ${priceHint(activeModel, quota?.currency)}` : providerLabel}
          onClick={() => setOpenMenu(openMenu === 'model' ? null : 'model')}>
          <Cpu size={12} /><span className="ag-clip">{activeModel?.label ?? providerLabel}</span>
          <ChevronDown size={11} />
        </Button>
        <AnimatePresence>
          {openMenu === 'model' && <motion.div className="ag-pop ag-model-menu" role="listbox" aria-label="选择云端模型"
            initial={entrance} animate={visible} exit={{ opacity: 0 }} transition={snappy}
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpenMenu(null) } }}>
            {models.map(item => {
              const selected = item.id === activeModel?.id
              return <button key={item.id} type="button" role="option" aria-selected={selected}
                className="ag-menu-item"
                onClick={() => {
                  onSelectModel?.(item.id)
                  setOpenMenu(null)
                }}>
                <span className="ag-menu-item-head">
                  <strong>{item.label}</strong>
                  {item.offPeakDiscount && <span className="ag-tag ag-mini-tag">空闲5折</span>}
                  {selected && <Check size={13} className="ag-end ag-selected-check" />}
                </span>
                {item.description && <span className="ag-meta ag-clip">{item.description}</span>}
                <span className="ag-meta ag-price-line">{priceHint(item, quota?.currency)}</span>
              </button>
            })}
            {onOpenSettings && <button type="button" className="ag-menu-footer"
              onClick={() => { setOpenMenu(null); onOpenSettings() }}>
              <Settings2 size={12} />AI 偏好设置…
            </button>}
          </motion.div>}
        </AnimatePresence>
      </div> : <Button className="ag-model" title={providerLabel} aria-label={'AI 设置 · ' + providerLabel}
        disabled={!onOpenSettings} onClick={onOpenSettings}>
        <Cpu size={12} /><span className="ag-clip">{providerLabel}</span>
        {onOpenSettings && <ChevronRight size={11} />}
      </Button>}

      {supportsReasoning && onSelectReasoningEffort && <div className="ag-picker-wrap">
        <Button className="ag-model ag-effort-btn" data-testid="agent-effort-trigger" aria-haspopup="listbox"
          aria-expanded={openMenu === 'effort'}
          aria-label={'推理等级 · ' + effortMeta[activeEffort].label}
          title={`当前推理等级：${effortMeta[activeEffort].label}（${effortMeta[activeEffort].hint}）`}
          onClick={() => setOpenMenu(openMenu === 'effort' ? null : 'effort')}>
          <Brain size={12} /><span>推理 · {effortMeta[activeEffort].label}</span>
          <ChevronDown size={11} />
        </Button>
        <AnimatePresence>
          {openMenu === 'effort' && <motion.div className="ag-pop ag-effort-menu" role="listbox" aria-label="选择推理等级"
            initial={entrance} animate={visible} exit={{ opacity: 0 }} transition={snappy}
            onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpenMenu(null) } }}>
            {effortLevels.map(level => {
              const selected = level === activeEffort
              return <button key={level} type="button" role="option" aria-selected={selected}
                className="ag-menu-item"
                onClick={() => {
                  onSelectReasoningEffort(level)
                  setOpenMenu(null)
                }}>
                <span className="ag-menu-item-head">
                  <strong>{effortMeta[level].label}</strong>
                  {selected && <Check size={13} className="ag-end ag-selected-check" />}
                </span>
                <span className="ag-meta">{effortMeta[level].hint}</span>
              </button>
            })}
          </motion.div>}
        </AnimatePresence>
      </div>}

      <Quota quota={quota} />
    </div>
  </header>
}
