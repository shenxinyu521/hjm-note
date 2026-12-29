import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { AgentStreamEvent } from '../../shared/contracts/agent'
import type { AiStreamEvent } from '../../shared/contracts/ai'
import type { DatabaseRowRecord } from '../../shared/contracts/database'
import type { ExportFormat } from '../../shared/contracts/portability'
import type { SyncConnectionState } from '../../shared/contracts/sync'
import type { Args, Channel, Reply, Result, VaultPulledNotice } from '../../shared/ipc'
import { localDateKey } from '../../shared/text'
import { parseArgs } from '../../shared/validation'
import type { DocumentDetail } from '../../shared/types'
import { ProposalExecutor } from '../features/ai/agent/executor'
import { AgentService } from '../features/ai/agent/runtime'
import { createVaultAgentTools } from '../features/ai/agent/tools'
import { AiRuntime } from '../features/ai/providers'
import { VaultAssistantService } from '../features/ai/rag'
import { createCanvasHandlers } from '../features/canvas'
import { CommunityService, createCommunityHandlers } from '../features/community'
import { createDesktopHandlers, type installDesktopRuntime } from '../features/desktop'
import { cleanOrphanedAssets, getStorageBreakdown } from '../features/desktop/healthService'
import {
  createPortabilityHandlers, deleteBackup, getAutoBackupConfig, listBackups, openBackupFolder,
  renderHtmlToPdf, restoreBackup, runBackupNow, setAutoBackupConfig, withAutomaticSnapshots
} from '../features/portability'
import { createDatabaseHandlers } from '../features/database'
import { createEditorHandlers } from '../features/editor'
import { createKnowledgeHandlers, syncDocumentLinks } from '../features/knowledge'
import { createMemoryCipher, createSyncHandlers, SyncEngine } from '../features/sync'
import { createTaskHandlers } from '../features/tasks'
import { createWorkbenchHandlers } from '../features/workbench'
import { getPinnedTagIds, setPinnedTagIds } from '../db/repositories/documentRepo'
import type { VaultManager } from '../vault/vaultManager'

type Handlers = { [C in Channel]: (...args: Args<C>) => Result<C> | Promise<Result<C>> }

interface NativeServices {
  desktop?: ReturnType<typeof installDesktopRuntime>
  appVersion?: string
  saveDialog?: (filename: string, format: ExportFormat) => Promise<string | null>
  openExternal?: (url: string) => Promise<void> | void
  autoStartSync?: boolean
  onSyncStateChange?: (state: SyncConnectionState) => void
  onVaultPulled?: (notice: VaultPulledNotice) => void
  onAiStreamEvent?: (event: AiStreamEvent) => void
  onAgentStreamEvent?: (event: AgentStreamEvent) => void
  registerDisposer?: (dispose: () => void) => void
}

export function createHandlers(manager: VaultManager, chooseDirectory: () => Promise<string | null>,
  {
    desktop, appVersion, saveDialog, openExternal, autoStartSync = false,
    onSyncStateChange, onVaultPulled, onAiStreamEvent, onAgentStreamEvent, registerDisposer
  }: NativeServices = {}): Handlers {
  const editor = createEditorHandlers(manager)
  const databases = createDatabaseHandlers(manager)
  const workbench = createWorkbenchHandlers(manager)
  const resolvedAppVersion = appVersion ?? (desktop?.updates.getState().currentVersion || '1.5.0')
  const fallbackCipher = process.versions.electron ? undefined : createMemoryCipher()
  const emitAi = (event: AiStreamEvent) => { onAiStreamEvent?.(event) }
  const emitAgent = (event: AgentStreamEvent) => { onAgentStreamEvent?.(event) }

  let services: {
    vaultRoot: string
    sync: SyncEngine
    ai: AiRuntime
    assistant: VaultAssistantService
    agent: AgentService
  } | null = null

  function disposeServices() {
    if (!services) return
    const current = services
    services = null
    void current.agent.dispose()
    current.assistant.dispose()
    current.ai.dispose()
    current.sync.dispose()
  }

  function currentServices() {
    if (services && services.vaultRoot === manager.vaultRoot) return services
    disposeServices()
    const sync = new SyncEngine(manager, {
      cipher: fallbackCipher,
      appVersion: resolvedAppVersion,
      autoStart: autoStartSync,
      onStateChange: state => onSyncStateChange?.(state),
      onVaultPulled: summary => onVaultPulled?.(summary)
    })
    let agentRef: AgentService | null = null
    const ai = new AiRuntime({
      vaultRoot: manager.vaultRoot,
      cipher: fallbackCipher,
      getCloudAuth: sync.getCloudAuth,
      emit: emitAi,
      onUsageRecorded: usage => agentRef?.recordUsage(usage)
    })
    const assistant = new VaultAssistantService(manager.db, ai)
    const executor = new ProposalExecutor({ vault: manager })
    const agent = new AgentService({
      vaultRoot: manager.vaultRoot,
      ai,
      createToolBundle: () => createVaultAgentTools({ vault: manager }),
      executor,
      emit: emitAgent
    })
    agentRef = agent
    services = { vaultRoot: manager.vaultRoot, sync, ai, assistant, agent }
    return services
  }

  registerDisposer?.(disposeServices)

  // A failed link reconciliation must also roll back the body, FTS rows and block IDs.
  function writeDocument<T extends DocumentDetail | DatabaseRowRecord>(write: () => T) {
    return manager.db.transaction(() => {
      const doc = write()
      syncDocumentLinks(manager.db, 'docId' in doc ? doc.docId : doc.id)
      return doc
    })
  }
  const saves = withAutomaticSnapshots(manager, {
    'documents:update': (id, patch) => writeDocument(() => manager.documents.update(id, patch)),
    'editor:saveRichContent': input => writeDocument(() => editor['editor:saveRichContent'](input)),
    'databases:updateRow': (id, input) => input.plainText === undefined ? databases['databases:updateRow'](id, input) :
      writeDocument(() => databases['databases:updateRow'](id, input))
  })
  function activated(status: ReturnType<VaultManager['getStatus']>) {
    disposeServices()
    desktop?.syncVault()
    const next = currentServices()
    onSyncStateChange?.(next.sync.getState())
    return status
  }
  return {
    ...editor,
    ...workbench,
    ...createTaskHandlers(manager),
    ...createKnowledgeHandlers(manager),
    ...databases,
    ...saves,
    ...createCanvasHandlers(manager),
    ...createPortabilityHandlers(manager, { renderPdf: renderHtmlToPdf }),
    ...(desktop?.handlers ?? createDesktopHandlers(manager)),
    ...createSyncHandlers(() => currentServices().sync),
    ...createCommunityHandlers(new CommunityService({
      getCloudAuth: () => currentServices().sync.getCloudAuth(),
      appVersion: resolvedAppVersion
    })),
    'ai:getSettings': () => currentServices().ai.getSettings(),
    'ai:updateSettings': patch => currentServices().ai.updateSettings(patch),
    'ai:setByokApiKey': apiKey => currentServices().ai.setByokApiKey(apiKey),
    'ai:testConnection': () => currentServices().ai.testConnection(),
    'ai:getCloudQuota': () => currentServices().ai.getCloudQuota(),
    'ai:startInlineStream': input => currentServices().ai.startInlineStream(input),
    'ai:askVaultStream': input => currentServices().assistant.askVaultStream(input, emitAi),
    'ai:reviewStream': input => currentServices().assistant.reviewStream(input, emitAi),
    'ai:organizeDocument': input => currentServices().assistant.organizeDocument(input),
    'ai:abortStream': requestId => {
      const active = currentServices()
      active.ai.abortStream(requestId)
      active.assistant.abortStream(requestId)
      return { ok: true } as const
    },
    'agent:listSessions': () => currentServices().agent.listSessions(),
    'agent:getSession': sessionId => currentServices().agent.getSession(sessionId),
    'agent:createSession': input => currentServices().agent.createSession(input),
    'agent:renameSession': (sessionId, title) => currentServices().agent.renameSession(sessionId, title),
    'agent:deleteSession': sessionId => currentServices().agent.deleteSession(sessionId),
    'agent:sendMessage': input => currentServices().agent.sendMessage(input),
    'agent:resumeInterrupt': input => currentServices().agent.resumeInterrupt(input),
    'agent:abortRun': sessionId => currentServices().agent.abortRun(sessionId),
    'agent:rollbackExecution': executionId => currentServices().agent.rollbackExecution(executionId),
    'agent:listSkills': () => currentServices().agent.listSkills(),
    'agent:saveSkill': input => currentServices().agent.saveSkill(input),
    'agent:deleteSkill': skillId => currentServices().agent.deleteSkill(skillId),
    'agent:listMcpStatus': () => currentServices().agent.listMcpStatus(),
    'agent:testMcpServer': config => currentServices().agent.testMcpServer(config),
    'agent:getUsageStats': () => currentServices().agent.getUsageStats(),
    'portability:openSaveDialog': saveDialog ?? (() => null),
    'window:openQuickCapture': () => desktop?.open(),
    'window:hideQuickCapture': () => desktop?.hide(),
    'window:openExternal': async url => {
      if (openExternal) await openExternal(url)
      else await (await import('electron')).shell.openExternal(url)
      return { ok: true } as const
    },
    'organization:duplicateDocument': input => manager.documents.duplicate(input.docId, { recursive: input.recursive }),
    'organization:listTags': () => manager.documents.listTags(true),
    'organization:renameTag': input => manager.documents.renameTag(input.tagId, input.name),
    'organization:mergeTags': input => manager.documents.mergeTags(input.sourceTagId, input.targetTagId),
    'organization:setTagColor': input => manager.documents.setTagColor(input.tagId, input.color),
    'organization:deleteTag': input => manager.documents.deleteTag(input.tagId),
    'organization:getPinnedTagIds': () => getPinnedTagIds(manager),
    'organization:setPinnedTagIds': ids => setPinnedTagIds(manager, ids),
    'organization:getAutoBackupConfig': () => getAutoBackupConfig(manager),
    'organization:setAutoBackupConfig': config => setAutoBackupConfig(manager, config),
    'organization:runBackupNow': () => runBackupNow(manager),
    'organization:listBackups': () => listBackups(manager),
    'organization:deleteBackup': filename => deleteBackup(manager, filename),
    'organization:restoreBackup': filename => restoreBackup(manager, filename),
    'organization:openBackupFolder': () => openBackupFolder(manager),
    'organization:getStorageBreakdown': () => getStorageBreakdown(manager),
    'organization:cleanOrphanedAssets': () => cleanOrphanedAssets(manager),
    'databases:createRow': (id, input) => writeDocument(() => databases['databases:createRow'](id, input)),
    'workbench:createFromTemplate': input => writeDocument(() => workbench['workbench:createFromTemplate'](input)),
    'workbench:saveAsTemplate': input => writeDocument(() => workbench['workbench:saveAsTemplate'](input)),
    'workbench:openOrCreateDaily': date => writeDocument(() => workbench['workbench:openOrCreateDaily'](date)),
    'vault:getStatus': () => manager.getStatus(),
    'vault:openDirectoryDialog': chooseDirectory,
    'vault:switchVault': path => activated(manager.switchVault(path)),
    'vault:createVault': (path, name) => activated(manager.createVault(path, name)),
    'documents:listTree': includeTrash => manager.documents.listTree(includeTrash),
    'documents:get': id => manager.documents.get(id),
    'documents:create': input => writeDocument(() => manager.documents.create(input)),
    'documents:softDelete': id => manager.documents.softDelete(id),
    'documents:restore': id => writeDocument(() => manager.documents.restore(id)),
    'documents:permanentDelete': id => manager.documents.permanentDelete(id),
    'tags:list': () => manager.documents.listTags(),
    'search:query': (q, options) => manager.search.query(q, options),
    'search:queryUnified': (q, options) => manager.search.queryUnified(q, options),
    'settings:get': () => manager.getSettings(),
    'settings:update': patch => manager.updateSettings(patch),
    'window:getPlatform': () => ({ platform: process.platform, isMac: process.platform === 'darwin' })
  }
}

// The capture renderer shares the preload but only needs this subset of the vault API.
const captureChannels = new Set<Channel>([
  'tasks:list', 'tasks:toggle',
  'desktop:getPreferences', 'desktop:quickCapture', 'window:hideQuickCapture', 'window:getPlatform', 'settings:get'
])

export function registerHandlers(ipc: IpcMain, mainContents: () => WebContents | undefined, handlers: Handlers,
  captureContents: () => WebContents | undefined = () => undefined) {
  // Never hand the floating panel other pages' task text or let a forged
  // location toggle a task outside today's journal.
  const pulse: Partial<Handlers> = {
    'tasks:list': async () => {
      const { items } = await handlers['tasks:list']()
      const today = localDateKey()
      const tasks = items.filter(item => item.docKind === 'daily' && item.dailyKey === today)
      const done = tasks.filter(item => item.checked).length
      return { items: tasks, todayCount: tasks.length, todayCompleted: done,
        totalOpen: tasks.length - done, totalCompleted: done, yesterdayRolloverCount: 0 }
    },
    'tasks:toggle': async input => {
      const doc = await handlers['documents:get'](input.docId)
      if (doc?.kind !== 'daily' || doc.dailyKey !== localDateKey() || doc.deletedAt !== null) {
        throw new Error('仅可勾选今日日记中的待办')
      }
      return handlers['tasks:toggle'](input)
    }
  }
  function register<C extends Channel>(channel: C) {
    ipc.handle(channel, async (event: IpcMainInvokeEvent, ...payload: unknown[]): Promise<Reply<C>> => {
      const capture = event.sender === captureContents()
      const trusted = event.sender === mainContents() || (capture && captureChannels.has(channel))
      if (!trusted || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
        return { ok: false, message: '无权访问此知识库' }
      }
      try {
        const handler: Handlers[C] = (capture && pulse[channel]) || handlers[channel]
        const value = await handler(...parseArgs(channel, payload))
        return { ok: true, value }
      } catch (error) {
        // Send the user-facing reason, never an Electron stack trace or a raw exception object.
        return { ok: false, message: error instanceof Error ? error.message : '操作失败，请重试' }
      }
    })
  }
  const channels = Object.keys(handlers) as Channel[]
  for (const channel of channels) register(channel)
  let registered = true
  return () => {
    if (!registered) return
    registered = false
    for (const channel of channels) ipc.removeHandler(channel)
  }
}
