import { useEffect } from 'react'
import { create } from 'zustand'
import { defaultAiSettings, type AiSettings } from '../../shared/contracts/ai'
import { DEFAULT_CLOUD_SERVER_URL, type SyncConnectionState } from '../../shared/contracts/sync'
import type { VaultAssistantTab } from '../features/ai/assistant'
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

interface CloudAiStore {
  syncState: SyncConnectionState
  aiSettings: AiSettings
  accountOpen: boolean
  conflictsOpen: boolean
  assistantOpen: boolean
  assistantTab: VaultAssistantTab
  hydrate: () => Promise<void>
  setSyncState: (state: SyncConnectionState) => void
  setAiSettings: (settings: AiSettings) => void
  openAccount: () => void
  closeAccount: () => void
  openConflicts: () => void
  closeConflicts: () => void
  openAssistant: (tab?: VaultAssistantTab) => void
  closeAssistant: () => void
  toggleAssistant: () => void
}

export const useCloudAiStore = create<CloudAiStore>((set, get) => ({
  syncState: initialSyncState,
  aiSettings: defaultAiSettings,
  accountOpen: false,
  conflictsOpen: false,
  assistantOpen: false,
  assistantTab: 'ask',
  async hydrate() {
    if (typeof window === 'undefined' || !window.hjmnote) return
    const [syncState, aiSettings] = await Promise.all([
      window.hjmnote.sync?.getState?.().catch(() => initialSyncState),
      window.hjmnote.ai?.getSettings?.().catch(() => defaultAiSettings)
    ])
    set(current => ({
      syncState: syncState ?? current.syncState,
      aiSettings: aiSettings ?? current.aiSettings,
      assistantOpen: (aiSettings ?? current.aiSettings).enabled ? current.assistantOpen : false
    }))
  },
  setSyncState: syncState => set({ syncState }),
  setAiSettings: aiSettings => set(current => ({
    aiSettings,
    assistantOpen: aiSettings.enabled ? current.assistantOpen : false
  })),
  openAccount: () => set({ accountOpen: true, conflictsOpen: false }),
  closeAccount: () => set({ accountOpen: false }),
  openConflicts: () => set({ conflictsOpen: true, accountOpen: false }),
  closeConflicts: () => set({ conflictsOpen: false }),
  openAssistant: (tab = 'ask') => {
    if (!get().aiSettings.enabled) return
    set({ assistantOpen: true, assistantTab: tab })
  },
  closeAssistant: () => set({ assistantOpen: false }),
  toggleAssistant: () => {
    const { aiSettings, assistantOpen } = get()
    if (!aiSettings.enabled) return
    set({ assistantOpen: !assistantOpen })
  }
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
      if (active && notice.changedEntities > 0) {
        void useWorkspace.getState().applyPulledSync(notice.changedDocIds).catch(() => undefined)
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
    }
  }, [vaultId])
}
