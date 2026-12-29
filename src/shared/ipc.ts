import type { TasksIpcContract } from './contracts/tasks'
import type { CanvasIpcContract } from './contracts/canvas'
import type { PortabilityIpcContract, ExportFormat } from './contracts/portability'
import type { DesktopIpcContract, DesktopWindowApi, UpdateState } from './contracts/desktop'
import type { EditorIpcContract } from './contracts/editor'
import type { WorkbenchIpcContract } from './contracts/workbench'
import type { KnowledgeIpcContract } from './contracts/knowledge'
import type { DatabaseIpcContract } from './contracts/database'
import type { UnifiedSearchIpcContract } from './contracts/search'
import type { OrganizationIpcContract } from './contracts/organization'
import type { SyncConnectionState, SyncIpcContract } from './contracts/sync'
import type { AiIpcContract, AiStreamEvent } from './contracts/ai'
import type { AgentIpcContract, AgentStreamEvent } from './contracts/agent'
import type { CommunityApi, CommunityIpcContract } from './contracts/community'
import type {
  AppSettings, CreateDocumentInput, DocumentDetail, DocumentSummary, SearchHit, SearchOptions,
  TagWithCount, UpdateDocumentInput, VaultStatus
} from './types'

export type MenuCommand =
  | 'new' | 'child' | 'closeTab' | 'nextTab' | 'previousTab' | 'save' | 'palette' | 'switcher'
  | 'search' | 'sidebar' | 'inspector' | 'focus' | 'vault' | 'daily' | 'favorite' | 'theme' | 'edit'
  | 'splitRight' | 'splitDown' | 'graph' | 'templates' | 'saveTemplate' | 'newDatabase' | 'trashView'
  | 'newFolder' | 'tasks' | 'find' | 'typewriter'
  | 'newCanvas' | 'history' | 'transfer' | 'quickCapture' | 'preferences'
  | 'navigateBack' | 'navigateForward' | 'copyMarkdown' | 'duplicateDoc' | 'manageTags'
  | 'aiAssistant' | 'cloudSync' | 'feedback'

export interface VaultPulledNotice {
  changedDocIds: string[]
  changedEntities: number
}

export interface IpcContract extends EditorIpcContract, WorkbenchIpcContract, KnowledgeIpcContract,
  TasksIpcContract, DatabaseIpcContract, CanvasIpcContract, PortabilityIpcContract, DesktopIpcContract,
  UnifiedSearchIpcContract, OrganizationIpcContract, SyncIpcContract, AiIpcContract, AgentIpcContract,
  CommunityIpcContract {
  'portability:openSaveDialog': (filename: string, format: ExportFormat) => string | null
  'window:openQuickCapture': () => void
  'window:hideQuickCapture': () => void
  'window:openExternal': (url: string) => { ok: true }
  'vault:getStatus': () => VaultStatus
  'vault:openDirectoryDialog': () => string | null
  'vault:switchVault': (vaultPath: string) => VaultStatus
  'vault:createVault': (vaultPath: string, name?: string) => VaultStatus
  'documents:listTree': (includeTrash?: boolean) => DocumentSummary[]
  'documents:get': (id: string) => DocumentDetail | null
  'documents:create': (input: CreateDocumentInput) => DocumentDetail
  'documents:update': (id: string, patch: UpdateDocumentInput) => DocumentDetail
  'documents:softDelete': (id: string) => { ok: true }
  'documents:restore': (id: string) => DocumentDetail
  'documents:permanentDelete': (id: string) => { ok: true }
  'tags:list': () => TagWithCount[]
  'search:query': (q: string, options?: SearchOptions) => SearchHit[]
  'settings:get': () => AppSettings
  'settings:update': (patch: Partial<AppSettings>) => AppSettings
  'window:getPlatform': () => { platform: string; isMac: boolean }
}

export type Channel = keyof IpcContract
export type Args<C extends Channel> = Parameters<IpcContract[C]>
export type Result<C extends Channel> = ReturnType<IpcContract[C]>
export type Reply<C extends Channel> = { ok: true; value: Result<C> } | { ok: false; message: string }

type ApiGroup<G extends string> = {
  [C in Channel as C extends `${G}:${infer Method}` ? Method : never]: (...args: Args<C>) => Promise<Result<C>>
}

export const appEvents = {
  command: 'window:command',
  requestClose: 'window:requestClose',
  confirmClose: 'window:confirmClose',
  updateState: 'window:updateState',
  openUpdates: 'window:openUpdates',
  openChangelog: 'window:openChangelog',
  openFeedback: 'window:openFeedback',
  syncState: 'window:syncState',
  vaultPulled: 'window:vaultPulled',
  aiStreamEvent: 'window:aiStreamEvent',
  agentStreamEvent: 'window:agentStreamEvent'
} as const

export interface HjmNoteApi {
  tasks: ApiGroup<'tasks'>
  organization: ApiGroup<'organization'>
  sync: ApiGroup<'sync'>
  ai: ApiGroup<'ai'>
  agent: ApiGroup<'agent'>
  community?: CommunityApi
  canvases: ApiGroup<'canvases'>
  history: ApiGroup<'history'>
  portability: ApiGroup<'portability'>
  desktop: ApiGroup<'desktop'>
  editor: ApiGroup<'editor'>
  assets: ApiGroup<'assets'>
  workbench: ApiGroup<'workbench'>
  knowledge: ApiGroup<'knowledge'>
  databases: ApiGroup<'databases'>
  vault: ApiGroup<'vault'>
  documents: ApiGroup<'documents'>
  tags: ApiGroup<'tags'>
  search: ApiGroup<'search'>
  settings: ApiGroup<'settings'>
  window: ApiGroup<'window'> & DesktopWindowApi & {
    onCommand: (callback: (command: MenuCommand) => void) => () => void
    onRequestClose: (callback: () => void) => () => void
    confirmClose: (saved: boolean) => void
    onUpdateState: (callback: (state: UpdateState) => void) => () => void
    onOpenUpdates: (callback: () => void) => () => void
    onOpenChangelog: (callback: () => void) => () => void
    onOpenFeedback?: (callback: () => void) => () => void
    onSyncState: (callback: (state: SyncConnectionState) => void) => () => void
    onVaultPulled: (callback: (notice: VaultPulledNotice) => void) => () => void
    onAiStreamEvent: (callback: (event: AiStreamEvent) => void) => () => void
    onAgentStreamEvent: (callback: (event: AgentStreamEvent) => void) => () => void
  }
}
