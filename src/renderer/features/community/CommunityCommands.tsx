import type { RefObject } from 'react'
import { Command } from 'cmdk'
import { Bell, CloudDownload, History, MessageSquarePlus } from 'lucide-react'

export interface CommunityCommandsProps {
  signedIn: boolean
  onDismiss: () => void
  onOpenFeedback: (tab: 'submit' | 'history') => void
  bellRef?: RefObject<HTMLButtonElement | null>
  onOpenUpdates?: () => void
}

/** Mount inside the shell's Command.List with the same ref as NotificationBell. */
export function CommunityCommands({ signedIn, onDismiss, onOpenFeedback, bellRef, onOpenUpdates }: CommunityCommandsProps) {
  function select(action: () => void) {
    onDismiss()
    requestAnimationFrame(action)
  }
  return <Command.Group heading="反馈与更新">
    <Command.Item value="提交反馈" keywords={['feedback', '问题', '建议']} onSelect={() => select(() => onOpenFeedback('submit'))}>
      <MessageSquarePlus size={16} />提交反馈
    </Command.Item>
    {signedIn && <Command.Item value="我的反馈" keywords={['工单', '回复']} onSelect={() => select(() => onOpenFeedback('history'))}>
      <History size={16} />我的反馈
    </Command.Item>}
    {signedIn && bellRef && <Command.Item value="消息通知" keywords={['inbox', '收件箱', '公告']}
      onSelect={() => select(() => bellRef.current?.click())}><Bell size={16} />消息通知</Command.Item>}
    {onOpenUpdates && <Command.Item value="选择软件更新源" keywords={['update', 'GitHub', '加速']}
      onSelect={() => select(onOpenUpdates)}><CloudDownload size={16} />选择软件更新源</Command.Item>}
  </Command.Group>
}
