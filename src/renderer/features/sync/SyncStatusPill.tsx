import { useEffect, useState } from 'react'
import { autoUpdate, flip, FloatingPortal, offset, shift, useDismiss, useFloating, useFocus, useHover,
  useInteractions, useRole } from '@floating-ui/react'
import { Command } from 'cmdk'
import { Cloud, CloudAlert, CloudCheck, CloudOff, GitCompareArrows, RefreshCw } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import type { SyncApi, SyncConnectionState } from '../../../shared/contracts/sync'
import { SPRING_SNAPPY } from '../../motion'
import { SyncAccountModal, timeLabel } from './SyncAccountModal'
import { ConflictResolverModal } from './ConflictResolverModal'
import './sync.css'

export interface SyncStatusPillProps {
  api: SyncApi
  state: SyncConnectionState
  onStateChange?: (state: SyncConnectionState) => void
  onOpenAccount?: () => void
  onOpenConflicts?: () => void
}

function statusInfo({ status, conflictCount, pendingCount, lastSyncedAt }: SyncConnectionState) {
  switch (status) {
    case 'logged_out': return { Icon: Cloud, label: '未登录' }
    case 'idle': return pendingCount || !lastSyncedAt
      ? { Icon: Cloud, label: '待同步' } : { Icon: CloudCheck, label: '已同步' }
    case 'offline': return { Icon: CloudOff, label: '离线' }
    case 'syncing': return { Icon: RefreshCw, label: '同步中' }
    case 'error': return { Icon: CloudAlert, label: '同步错误' }
    case 'conflict': return { Icon: GitCompareArrows, label: `发现 ${conflictCount} 处冲突` }
  }
}

function detail(state: SyncConnectionState) {
  if (!state.user) return '登录 HJM·Cloud，在设备间同步'
  const parts: string[] = []
  if (state.lastError) parts.push(state.lastError)
  if (state.conflictCount) parts.push(`点击比对 ${state.conflictCount} 处内容差异`)
  if (state.pendingCount) parts.push(`${state.pendingCount} 项待同步`)
  if (state.lastSyncedAt) {
    parts.push('上次同步 · ' + (Date.now() - state.lastSyncedAt < 60_000 ? '刚刚' : timeLabel(state.lastSyncedAt)))
  }
  return parts.join('\n') || '点击管理账号与设备'
}

/** Standalone by default. A shell with its own modal router can supply both open callbacks. */
export function SyncStatusPill({ api, state: supplied, onStateChange, onOpenAccount, onOpenConflicts }: SyncStatusPillProps) {
  const [state, setState] = useState(supplied)
  const [modal, setModal] = useState<'account' | 'conflict' | null>(null)
  const [tip, showTip] = useState(false)
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  const { refs, floatingStyles, context } = useFloating({
    open: tip, onOpenChange: showTip, placement: 'bottom', whileElementsMounted: autoUpdate,
    middleware: [offset(8), flip(), shift({ padding: 8 })]
  })
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useHover(context, { delay: { open: 380 }, move: false }), useFocus(context), useDismiss(context), useRole(context, { role: 'tooltip' })
  ])
  useEffect(() => { setState(supplied) }, [supplied])
  const { Icon, label } = statusInfo(state)
  const openConflicts = () => {
    showTip(false)
    if (onOpenConflicts) { setModal(null); onOpenConflicts() }
    else setModal('conflict')
  }
  const open = () => {
    showTip(false)
    if (state.conflictCount) openConflicts()
    else if (onOpenAccount) onOpenAccount()
    else setModal('account')
  }
  const dialog = {
    api, state, onClose: () => setModal(null),
    onStateChange: (next: SyncConnectionState) => { setState(next); onStateChange?.(next) }
  }
  return <>
    <motion.button type="button" ref={refs.setReference} className="sync-pill" data-status={state.status}
      layout={reduced ? false : 'size'} transition={transition} whileTap={reduced ? undefined : { scale: .97 }}
      aria-label={'HJM·Cloud · ' + label} aria-haspopup="dialog" {...getReferenceProps({ onClick: open })}>
      <Icon size={14} aria-hidden className={state.status === 'syncing' ? 'sync-spin' : undefined} />
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span key={label} initial={reduced ? false : { opacity: 0, y: 2 }}
          animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={transition}>{label}</motion.span>
      </AnimatePresence>
    </motion.button>
    <AnimatePresence>
      {tip && !modal && <FloatingPortal>
        <div className="sync-tip" ref={refs.setFloating} style={floatingStyles} {...getFloatingProps()}>
          <motion.div initial={reduced ? false : { scale: .97, y: 4, opacity: 0 }}
            animate={{ scale: 1, y: 0, opacity: 1 }} exit={{ opacity: 0 }} transition={transition}>
            {detail(state)}
          </motion.div>
        </div>
      </FloatingPortal>}
    </AnimatePresence>
    <SyncAccountModal {...dialog} open={modal === 'account'} onOpenConflicts={openConflicts} />
    <ConflictResolverModal {...dialog} open={modal === 'conflict'} />
  </>
}

export interface SyncCommandsProps extends Required<Pick<SyncStatusPillProps, 'api' | 'state' | 'onOpenAccount' | 'onOpenConflicts'>> {
  onDismiss: () => void
  onStateChange?: SyncStatusPillProps['onStateChange']
  onError: (error: unknown) => void
}

/** Mount alongside the other feature groups in the host command palette. */
export function SyncCommands({ api, state, onOpenAccount, onOpenConflicts, onStateChange, onDismiss, onError }: SyncCommandsProps) {
  function choose(run: () => void) { onDismiss(); requestAnimationFrame(run) }
  return <Command.Group heading="HJM·Cloud">
    <Command.Item value="云端账号与设备" keywords={['cloud', 'login', '登录', '注册']} onSelect={() => choose(onOpenAccount)}>
      <Cloud size={16} />云端账号与设备
    </Command.Item>
    {state.user && <Command.Item value="立即同步" keywords={['sync']} disabled={state.status === 'syncing'}
      onSelect={() => choose(() => { void api.syncNow().then(onStateChange).catch(onError) })}>
      <RefreshCw size={16} />立即同步
    </Command.Item>}
    {state.conflictCount > 0 && <Command.Item value="解决同步冲突" keywords={['diff', 'conflict']}
      onSelect={() => choose(onOpenConflicts)}><GitCompareArrows size={16} />解决同步冲突</Command.Item>}
  </Command.Group>
}
