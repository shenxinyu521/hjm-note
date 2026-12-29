import { Maximize, Minimize, PanelLeft, PanelRight, Sparkles } from 'lucide-react'
import { NotificationBell } from '../features/community'
import { useDesktop } from '../features/desktop'
import { SyncStatusPill } from '../features/sync'
import { notificationBellRef, useCloudAiStore } from '../stores/cloudAiStore'
import { useWorkspace } from '../stores/workspaceStore'
import { IconButton } from './common'

export function SidebarToggle() {
  const run = useWorkspace(state => state.run)
  return <IconButton label="展开侧边栏" hotkey="sidebar" onClick={() => run('sidebar')}>
    <PanelLeft size={16} />
  </IconButton>
}

export function Titlebar({ showInspector }: { showInspector: boolean }) {
  const { openSettings } = useDesktop()
  const focus = useWorkspace(state => state.focus)
  const run = useWorkspace(state => state.run)
  const syncState = useCloudAiStore(state => state.syncState)
  const aiEnabled = useCloudAiStore(state => state.aiSettings.enabled)
  const assistantOpen = useCloudAiStore(state => state.assistantOpen)
  const notificationsRefreshToken = useCloudAiStore(state => state.notificationsRefreshToken)
  const { setSyncState, openAccount, openConflicts, toggleAssistant, openFeedback } = useCloudAiStore.getState()
  return <div className="window-actions no-drag">
    {window.hjmnote?.sync && <SyncStatusPill api={window.hjmnote.sync} state={syncState}
      onStateChange={setSyncState} onOpenAccount={openAccount} onOpenConflicts={openConflicts} />}
    <NotificationBell
      ref={notificationBellRef}
      api={window.hjmnote?.community}
      signedIn={Boolean(syncState.user)}
      refreshToken={notificationsRefreshToken}
      onAction={({ type, payload }) => {
        if (type === 'open_update') openSettings('updates')
        else if (type === 'open_feedback') openFeedback({ tab: 'history', ticketId: payload })
        else if (type === 'open_ai_settings') openSettings('ai')
        else if (type === 'open_url' && payload) void window.hjmnote?.window?.openExternal?.(payload).catch(() => undefined)
      }}
    />
    {aiEnabled && <IconButton label="HJM·Agent 知识代理" hotkey="aiAssistant" active={assistantOpen}
      aria-pressed={assistantOpen} onClick={toggleAssistant}><Sparkles size={15} /></IconButton>}
    <IconButton label={focus ? '退出专注模式' : '专注模式'} hotkey="focus" active={focus}
      onClick={() => run('focus')}>{focus ? <Minimize size={16} /> : <Maximize size={15} />}</IconButton>
    <IconButton label={showInspector ? '收起检查器' : '展开检查器'} hotkey="inspector"
      aria-pressed={showInspector} onClick={() => run('inspector')}><PanelRight size={17} /></IconButton>
  </div>
}
