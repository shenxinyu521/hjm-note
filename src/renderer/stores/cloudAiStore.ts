import { useEffect, type RefObject } from 'react'
import { create } from 'zustand'
import type { AgentContextRef } from '../../shared/contracts/agent'
import {
  defaultAiSettings, type AiCloudQuota, type AiLocalUsageStats, type AiSettings
} from '../../shared/contracts/ai'
import { DEFAULT_CLOUD_SERVER_URL, type SyncConnectionState } from '../../shared/contracts/sync'
import { uuidv7 } from '../../shared/ids'
import type { AgentWorkbenchHandle } from '../features/ai/agent'
import { useWorkspace } from './workspaceStore'

const initialSyncState: SyncConnectionState = {
  status: 'logged_out',
  serverUrl: DEFAULT_CLOUD_SERVER_URL,
  user: null,
  device: null,
  lastSyncedAt: null,
  pendingCount: 0,
  conflictCount: 0,
  lastError: null
}

export interface AgentHandoffPayload {
  id: string
  prompt?: string
  context?: AgentContextRef
}

export const agentWorkbenchRef: RefObject<AgentWorkbenchHandle | null> = { current: null }
export const notificationBellRef: RefObject<HTMLButtonElement | null> = { current: null }

interface CloudAiStore {
  syncState: SyncConnectionState
  aiSettings: AiSettings
  cloudQuota: AiCloudQuota | null
  localUsageStats: AiLocalUsageStats | null
  accountOpen: boolean
  conflictsOpen: boolean
  assistantOpen: boolean
  feedbackOpen: boolean
  feedbackTab: 'submit' | 'history'
  feedbackFocusTicketId: string | null
  notificationsRefreshToken: number
  pendingHandoff: AgentHandoffPayload | null
  hydrate: () => Promise<void>
  refreshQuota: () => Promise<void>
  refreshUsageStats: () => Promise<void>
  setSyncState: (state: SyncConnectionState) => void
  setAiSettings: (settings: AiSettings) => void
  setCloudQuota: (quota: AiCloudQuota | null) => void
  openAccount: () => void
  closeAccount: () => void
  openConflicts: () => void
  closeConflicts: () => void
  openAssistant: () => void
  closeAssistant: () => void
  toggleAssistant: () => void
  openFeedback: (options?: { tab?: 'submit' | 'history'; ticketId?: string | null }) => void
  closeFeedback: () => void
  bumpNotificationsRefresh: () => void
  handoffToAgent: (input: { prompt?: string; context?: AgentContextRef }) => void
  consumeHandoff: (id: string) => void
}

export const useCloudAiStore = create<CloudAiStore>((set, get) => ({
  syncState: initialSyncState,
  aiSettings: defaultAiSettings,
  cloudQuota: null,
  localUsageStats: null,
  accountOpen: false,
  conflictsOpen: false,
  assistantOpen: false,
  feedbackOpen: false,
  feedbackTab: 'submit',
  feedbackFocusTicketId: null,
  notificationsRefreshToken: 0,
  pendingHandoff: null,
  async hydrate() {
    if (typeof window === 'undefined' || !window.hjmnote) return
    const [syncState, aiSettings, localUsageStats] = await Promise.all([
      window.hjmnote.sync?.getState?.().catch(() => initialSyncState),
      window.hjmnote.ai?.getSettings?.().catch(() => defaultAiSettings),
      window.hjmnote.agent?.getUsageStats?.().catch(() => null)
    ])
    const resolvedSync = syncState ?? get().syncState
    const resolvedAi = aiSettings ?? get().aiSettings
    set(current => ({
      syncState: resolvedSync,
      aiSettings: resolvedAi,
      localUsageStats: localUsageStats ?? current.localUsageStats,
      assistantOpen: resolvedAi.enabled ? current.assistantOpen : false
    }))
    if (resolvedAi.enabled && resolvedSync.user && resolvedAi.provider === 'cloud') {
      void get().refreshQuota()
    } else if (!resolvedSync.user) {
      set({ cloudQuota: null })
    }
  },
  async refreshQuota() {
    if (typeof window === 'undefined' || !window.hjmnote?.ai?.getCloudQuota) return
    const { aiSettings, syncState } = get()
    if (!aiSettings.enabled || !syncState.user) {
      set({ cloudQuota: null })
      return
    }
    const quota = await window.hjmnote.ai.getCloudQuota().catch(() => null)
    if (quota) set({ cloudQuota: quota })
  },
  async refreshUsageStats() {
    if (typeof window === 'undefined' || !window.hjmnote?.agent?.getUsageStats) return
    const stats = await window.hjmnote.agent.getUsageStats().catch(() => null)
    if (stats) set({ localUsageStats: stats })
  },
  setSyncState: syncState => {
    const previous = get().syncState
    const userChanged = syncState.user?.id !== previous.user?.id
    const syncFinished = Boolean(syncState.user) && syncState.lastSyncedAt !== previous.lastSyncedAt
    set(current => ({
      syncState,
      ...(!syncState.user ? { cloudQuota: null } : {}),
      ...(userChanged || syncFinished ? { notificationsRefreshToken: current.notificationsRefreshToken + 1 } : {})
    }))
    if (syncState.user && userChanged) {
      void get().refreshQuota()
    }
  },
  setAiSettings: aiSettings => {
    set(current => ({
      aiSettings,
      assistantOpen: aiSettings.enabled ? current.assistantOpen : false
    }))
    if (aiSettings.enabled && aiSettings.provider === 'cloud' && get().syncState.user) {
      void get().refreshQuota()
    }
  },
  setCloudQuota: cloudQuota => set({ cloudQuota }),
  openAccount: () => set({ accountOpen: true, conflictsOpen: false }),
  closeAccount: () => set({ accountOpen: false }),
  openConflicts: () => set({ conflictsOpen: true, accountOpen: false }),
  closeConflicts: () => set({ conflictsOpen: false }),
  openAssistant: () => {
    if (!get().aiSettings.enabled) return
    set({ assistantOpen: true })
  },
  closeAssistant: () => set({ assistantOpen: false }),
  toggleAssistant: () => {
    const { aiSettings, assistantOpen } = get()
    if (!aiSettings.enabled) return
    set({ assistantOpen: !assistantOpen })
  },
  openFeedback: options => set({
    feedbackOpen: true,
    feedbackTab: options?.ticketId ? 'history' : (options?.tab ?? 'submit'),
    feedbackFocusTicketId: options?.ticketId ?? null
  }),
  closeFeedback: () => set({ feedbackOpen: false }),
  bumpNotificationsRefresh: () => set(current => ({ notificationsRefreshToken: current.notificationsRefreshToken + 1 })),
  handoffToAgent: input => {
    if (!get().aiSettings.enabled) return
    set({
      assistantOpen: true,
      pendingHandoff: { id: uuidv7(), prompt: input.prompt, context: input.context }
    })
  },
  consumeHandoff: id => set(current => (
    current.pendingHandoff?.id === id ? { pendingHandoff: null } : current
  ))
}))

export function useCloudAiBridge(vaultId: string | undefined) {
  useEffect(() => {
    if (!vaultId || typeof window === 'undefined' || !window.hjmnote) return
    let active = true
    let lastFocusSync = 0
    void useCloudAiStore.getState().hydrate()
    const offSync = window.hjmnote.window?.onSyncState?.(next => {
      if (active) useCloudAiStore.getState().setSyncState(next)
    })
    const offPull = window.hjmnote.window?.onVaultPulled?.(notice => {
      if (!active) return
      useCloudAiStore.getState().bumpNotificationsRefresh()
      if (notice.changedEntities > 0) {
        void useWorkspace.getState().applyPulledSync(notice.changedDocIds).catch(() => undefined)
      }
    })
    const offFeedback = window.hjmnote.window?.onOpenFeedback?.(() => {
      if (active) useCloudAiStore.getState().openFeedback({ tab: 'submit' })
    })
    const offAi = window.hjmnote.window?.onAiStreamEvent?.(event => {
      if (!active || event.type !== 'done') return
      if (event.quota) useCloudAiStore.getState().setCloudQuota(event.quota)
      if (event.usage) void useCloudAiStore.getState().refreshUsageStats()
    })
    const offAgent = window.hjmnote.window?.onAgentStreamEvent?.(event => {
      if (!active) return
      if ((event.type === 'usage' || event.type === 'done') && event.quota) {
        useCloudAiStore.getState().setCloudQuota(event.quota)
      }
      if (event.type === 'usage' || event.type === 'done') {
        void useCloudAiStore.getState().refreshUsageStats()
      }
    })
    const onFocus = () => {
      const { syncState } = useCloudAiStore.getState()
      const now = Date.now()
      if (!syncState.user || syncState.status === 'syncing' || now - lastFocusSync < 2000) return
      lastFocusSync = now
      void window.hjmnote.sync?.syncNow?.().catch(() => undefined)
    }
    window.addEventListener('focus', onFocus)
    return () => {
      active = false
      window.removeEventListener('focus', onFocus)
      offSync?.()
      offPull?.()
      offFeedback?.()
      offAi?.()
      offAgent?.()
    }
  }, [vaultId])
}
