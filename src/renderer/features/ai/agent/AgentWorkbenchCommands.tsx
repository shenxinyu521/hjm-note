import type { RefObject } from 'react'
import type { AgentWorkbenchHandle } from './types'
import { Command } from 'cmdk'
import { Maximize2, Orbit, Plus, Settings2, Zap, type LucideIcon } from 'lucide-react'

export interface AgentWorkbenchCommandsProps {
  onDismiss: () => void
  onOpen: () => void
  /** Pass the same ref as the drawer to unlock actions from a closed workbench. */
  workbenchRef?: RefObject<AgentWorkbenchHandle | null>
  onOpenSettings?: () => void
}

/** Mount inside the shell's existing Command.List. The drawer owns ⌘⇧A. */
export function AgentWorkbenchCommands({ onOpen, onDismiss, workbenchRef, onOpenSettings }: AgentWorkbenchCommandsProps) {
  function command(label: string, Icon: LucideIcon, action?: () => void, shortcut?: string) {
    return action && <Command.Item value={label} keywords={['AI', 'Agent', '知识代理', 'Plan']}
      onSelect={() => { onDismiss(); action() }}>
      <Icon size={16} /><span className="grow">{label}</span>{shortcut && <kbd>{shortcut}</kbd>}
    </Command.Item>
  }
  return <Command.Group heading="HJM·Agent">
    {command('打开 HJM·Agent 工作台', Orbit, onOpen, '⌘⇧A')}
    {workbenchRef && <>
      {command('新建 Agent 会话', Plus, () => workbenchRef.current?.newSession())}
      {command('新建 Plan 规划会话', Plus, () => workbenchRef.current?.newSession('plan'))}
      {command('管理 Agent 技能', Zap, () => workbenchRef.current?.manageSkills())}
      {command('切换 Agent 工作台宽度', Maximize2, () => workbenchRef.current?.toggleWidth())}
    </>}
    {command('打开 AI 设置', Settings2, onOpenSettings)}
  </Command.Group>
}
