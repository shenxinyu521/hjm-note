import { contextBridge, ipcRenderer } from 'electron'
import type { AgentStreamEvent } from '../shared/contracts/agent'
import type { AiStreamEvent } from '../shared/contracts/ai'
import type { CommunityIpcContract } from '../shared/contracts/community'
import type { UpdateState } from '../shared/contracts/desktop'
import type { SyncConnectionState } from '../shared/contracts/sync'
import {
  appEvents, type HjmNoteApi, type IpcContract, type MenuCommand, type VaultPulledNotice
} from '../shared/ipc'

type PreloadContract = IpcContract & CommunityIpcContract
type Channel = keyof PreloadContract
type Args<C extends Channel> = Parameters<PreloadContract[C]>
type Result<C extends Channel> = ReturnType<PreloadContract[C]>

async function invoke<C extends Channel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
  const reply: { ok: true; value: Result<C> } | { ok: false; message: string } = await ipcRenderer.invoke(channel, ...args)
  if (!reply.ok) throw new Error(reply.message)
  return reply.value
}

// Keep the renderer allow-list explicit. No arbitrary channel or event passes the bridge.
function method<C extends Channel>(channel: C) {
  return (...args: Args<C>) => invoke(channel, ...args)
}

function listen(channel: typeof appEvents.openUpdates | typeof appEvents.openChangelog | typeof appEvents.openFeedback,
  callback: () => void) {
  const listener = () => callback()
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

const api: HjmNoteApi = {
  tasks: {
    list: method('tasks:list'),
    toggle: method('tasks:toggle'),
    quickAdd: method('tasks:quickAdd'),
    rolloverYesterday: method('tasks:rolloverYesterday')
  },
  organization: {
    duplicateDocument: method('organization:duplicateDocument'),
    listTags: method('organization:listTags'),
    renameTag: method('organization:renameTag'),
    mergeTags: method('organization:mergeTags'),
    setTagColor: method('organization:setTagColor'),
    deleteTag: method('organization:deleteTag'),
    getPinnedTagIds: method('organization:getPinnedTagIds'),
    setPinnedTagIds: method('organization:setPinnedTagIds'),
    getAutoBackupConfig: method('organization:getAutoBackupConfig'),
    setAutoBackupConfig: method('organization:setAutoBackupConfig'),
    runBackupNow: method('organization:runBackupNow'),
    listBackups: method('organization:listBackups'),
    deleteBackup: method('organization:deleteBackup'),
    restoreBackup: method('organization:restoreBackup'),
    openBackupFolder: method('organization:openBackupFolder'),
    getStorageBreakdown: method('organization:getStorageBreakdown'),
    cleanOrphanedAssets: method('organization:cleanOrphanedAssets')
  },
  sync: {
    getState: method('sync:getState'),
    setServerUrl: method('sync:setServerUrl'),
    register: method('sync:register'),
    login: method('sync:login'),
    logout: method('sync:logout'),
    syncNow: method('sync:syncNow'),
    listDevices: method('sync:listDevices'),
    revokeDevice: method('sync:revokeDevice'),
    listConflicts: method('sync:listConflicts'),
    resolveConflict: method('sync:resolveConflict')
  },
  community: {
    listNotifications: method('community:listNotifications'),
    markNotificationRead: method('community:markNotificationRead'),
    markAllNotificationsRead: method('community:markAllNotificationsRead'),
    listMyFeedback: method('community:listMyFeedback'),
    submitFeedback: method('community:submitFeedback'),
    pickFeedbackImages: method('community:pickFeedbackImages'),
    getFeedbackAttachmentDataUrl: method('community:getFeedbackAttachmentDataUrl'),
    getDiagnostics: method('community:getDiagnostics')
  },
  ai: {
    getSettings: method('ai:getSettings'),
    updateSettings: method('ai:updateSettings'),
    setByokApiKey: method('ai:setByokApiKey'),
    testConnection: method('ai:testConnection'),
    getCloudQuota: method('ai:getCloudQuota'),
    startInlineStream: method('ai:startInlineStream'),
    askVaultStream: method('ai:askVaultStream'),
    reviewStream: method('ai:reviewStream'),
    organizeDocument: method('ai:organizeDocument'),
    abortStream: method('ai:abortStream')
  },
  agent: {
    listSessions: method('agent:listSessions'),
    getSession: method('agent:getSession'),
    createSession: method('agent:createSession'),
    renameSession: method('agent:renameSession'),
    deleteSession: method('agent:deleteSession'),
    sendMessage: method('agent:sendMessage'),
    resumeInterrupt: method('agent:resumeInterrupt'),
    abortRun: method('agent:abortRun'),
    rollbackExecution: method('agent:rollbackExecution'),
    listSkills: method('agent:listSkills'),
    saveSkill: method('agent:saveSkill'),
    deleteSkill: method('agent:deleteSkill'),
    listMcpStatus: method('agent:listMcpStatus'),
    testMcpServer: method('agent:testMcpServer'),
    getUsageStats: method('agent:getUsageStats')
  },
  canvases: {
    list: method('canvases:list'),
    get: method('canvases:get'),
    create: method('canvases:create'),
    update: method('canvases:update'),
    delete: method('canvases:delete'),
    saveGraph: method('canvases:saveGraph')
  },
  history: {
    list: method('history:list'),
    get: method('history:get'),
    create: method('history:create'),
    restore: method('history:restore')
  },
  portability: {
    importFolder: method('portability:importFolder'),
    exportVaultMarkdown: method('portability:exportVaultMarkdown'),
    exportDocument: method('portability:exportDocument'),
    openSaveDialog: method('portability:openSaveDialog')
  },
  desktop: {
    quickCapture: method('desktop:quickCapture'),
    getPreferences: method('desktop:getPreferences'),
    updatePreferences: method('desktop:updatePreferences'),
    listSnippets: method('desktop:listSnippets'),
    saveSnippet: method('desktop:saveSnippet'),
    toggleSnippet: method('desktop:toggleSnippet'),
    deleteSnippet: method('desktop:deleteSnippet'),
    listPlugins: method('desktop:listPlugins'),
    togglePlugin: method('desktop:togglePlugin'),
    checkVaultHealth: method('desktop:checkVaultHealth'),
    runVaultMaintenance: method('desktop:runVaultMaintenance'),
    getUpdateState: method('desktop:getUpdateState'),
    checkForUpdates: method('desktop:checkForUpdates'),
    downloadUpdate: method('desktop:downloadUpdate'),
    installUpdate: method('desktop:installUpdate')
  },
  editor: {
    saveRichContent: method('editor:saveRichContent')
  },
  assets: {
    save: method('assets:save'),
    get: method('assets:get'),
    list: method('assets:list')
  },
  workbench: {
    moveDocument: method('workbench:moveDocument'),
    listDailyDates: method('workbench:listDailyDates'),
    openOrCreateDaily: method('workbench:openOrCreateDaily'),
    listTemplates: method('workbench:listTemplates'),
    createFromTemplate: method('workbench:createFromTemplate'),
    saveAsTemplate: method('workbench:saveAsTemplate'),
    emptyTrash: method('workbench:emptyTrash'),
    getPreferences: method('workbench:getPreferences'),
    updatePreferences: method('workbench:updatePreferences')
  },
  knowledge: {
    syncDocumentLinks: method('knowledge:syncDocumentLinks'),
    getBacklinks: method('knowledge:getBacklinks'),
    linkMention: method('knowledge:linkMention'),
    searchBlocks: method('knowledge:searchBlocks'),
    resolveTransclusion: method('knowledge:resolveTransclusion'),
    getGraph: method('knowledge:getGraph')
  },
  databases: {
    list: method('databases:list'),
    get: method('databases:get'),
    create: method('databases:create'),
    update: method('databases:update'),
    delete: method('databases:delete'),
    addProperty: method('databases:addProperty'),
    updateProperty: method('databases:updateProperty'),
    deleteProperty: method('databases:deleteProperty'),
    addView: method('databases:addView'),
    updateView: method('databases:updateView'),
    deleteView: method('databases:deleteView'),
    createRow: method('databases:createRow'),
    updateRow: method('databases:updateRow'),
    moveRow: method('databases:moveRow'),
    deleteRow: method('databases:deleteRow')
  },
  vault: {
    getStatus: () => invoke('vault:getStatus'),
    openDirectoryDialog: () => invoke('vault:openDirectoryDialog'),
    switchVault: path => invoke('vault:switchVault', path),
    createVault: (path, name) => invoke('vault:createVault', path, name)
  },
  documents: {
    listTree: includeTrash => invoke('documents:listTree', includeTrash),
    get: id => invoke('documents:get', id),
    create: input => invoke('documents:create', input),
    update: (id, patch) => invoke('documents:update', id, patch),
    softDelete: id => invoke('documents:softDelete', id),
    restore: id => invoke('documents:restore', id),
    permanentDelete: id => invoke('documents:permanentDelete', id)
  },
  tags: { list: () => invoke('tags:list') },
  search: {
    query: (q, options) => invoke('search:query', q, options),
    queryUnified: method('search:queryUnified')
  },
  settings: {
    get: () => invoke('settings:get'),
    update: patch => invoke('settings:update', patch)
  },
  window: {
    openQuickCapture: method('window:openQuickCapture'),
    hideQuickCapture: method('window:hideQuickCapture'),
    openExternal: method('window:openExternal'),
    getPlatform: () => invoke('window:getPlatform'),
    onCommand(callback) {
      const listener = (_event: Electron.IpcRendererEvent, command: MenuCommand) => callback(command)
      ipcRenderer.on(appEvents.command, listener)
      return () => { ipcRenderer.removeListener(appEvents.command, listener) }
    },
    onRequestClose(callback) {
      const listener = () => callback()
      ipcRenderer.on(appEvents.requestClose, listener)
      return () => { ipcRenderer.removeListener(appEvents.requestClose, listener) }
    },
    confirmClose: saved => ipcRenderer.send(appEvents.confirmClose, saved),
    onUpdateState(callback) {
      const listener = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state)
      ipcRenderer.on(appEvents.updateState, listener)
      return () => { ipcRenderer.removeListener(appEvents.updateState, listener) }
    },
    onOpenUpdates: callback => listen(appEvents.openUpdates, callback),
    onOpenChangelog: callback => listen(appEvents.openChangelog, callback),
    onOpenFeedback: callback => listen(appEvents.openFeedback, callback),
    onSyncState(callback) {
      const listener = (_event: Electron.IpcRendererEvent, state: SyncConnectionState) => callback(state)
      ipcRenderer.on(appEvents.syncState, listener)
      return () => { ipcRenderer.removeListener(appEvents.syncState, listener) }
    },
    onVaultPulled(callback) {
      const listener = (_event: Electron.IpcRendererEvent, notice: VaultPulledNotice) => callback(notice)
      ipcRenderer.on(appEvents.vaultPulled, listener)
      return () => { ipcRenderer.removeListener(appEvents.vaultPulled, listener) }
    },
    onAiStreamEvent(callback) {
      const listener = (_event: Electron.IpcRendererEvent, event: AiStreamEvent) => callback(event)
      ipcRenderer.on(appEvents.aiStreamEvent, listener)
      return () => { ipcRenderer.removeListener(appEvents.aiStreamEvent, listener) }
    },
    onAgentStreamEvent(callback) {
      const listener = (_event: Electron.IpcRendererEvent, event: AgentStreamEvent) => callback(event)
      ipcRenderer.on(appEvents.agentStreamEvent, listener)
      return () => { ipcRenderer.removeListener(appEvents.agentStreamEvent, listener) }
    }
  }
}

// Defense in depth. The main process independently verifies the sender and frame.
const captureApi = {
  tasks: { list: api.tasks.list, toggle: api.tasks.toggle },
  desktop: { getPreferences: api.desktop.getPreferences, quickCapture: api.desktop.quickCapture },
  settings: { get: api.settings.get },
  window: { getPlatform: api.window.getPlatform, hideQuickCapture: api.window.hideQuickCapture }
}
contextBridge.exposeInMainWorld('hjmnote',
  process.argv.includes('--hjm-quick-capture') ? captureApi : api)
