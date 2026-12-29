import type { Ref } from 'react'
import type {
  AgentApi, AgentContextRef, AgentImageAttachment, AgentMode, AgentResumeInput, AgentStreamEvent
} from '../../../../shared/contracts/agent'
import type { AiCloudModelOption, AiCloudQuota, AiReasoningEffort } from '../../../../shared/contracts/ai'

export interface AgentContextCandidate {
  documents: Array<{ id: string; title: string; icon?: string | null; kind?: string }>
  folders: Array<{ id: string; title: string }>
  databases: Array<{ id: string; title: string }>
  tags: Array<{ id: string; name: string }>
  todayDailyKey: string
}

/** Optional bridge for palette actions when the controlled drawer is closed. */
export interface AgentWorkbenchHandle {
  newSession: (mode?: AgentMode) => void
  manageSkills: () => void
  toggleWidth: () => void
}

export interface AgentWorkbenchDrawerProps {
  ref?: Ref<AgentWorkbenchHandle>
  vaultId?: string
  open: boolean
  onOpenChange: (open: boolean) => void
  api: AgentApi
  onStreamEvent: (listener: (event: AgentStreamEvent) => void) => () => void
  aiEnabled: boolean
  providerLabel: string
  quota: AiCloudQuota | null
  selectedModel?: string
  selectedReasoningEffort?: AiReasoningEffort
  onSelectModel?: (modelId: string) => void
  onSelectReasoningEffort?: (effort: AiReasoningEffort) => void
  activeDoc: { id: string; title: string; icon?: string | null } | null
  activeFolder: { id: string; title: string } | null
  candidates: AgentContextCandidate
  pendingHandoff?: { id: string; prompt?: string; context?: AgentContextRef } | null
  onConsumeHandoff?: (id: string) => void
  onOpenCitation: (citation: { docId: string; blockId?: string | null }) => void
  onOpenEntity?: (target: { kind: 'document' | 'database' | 'canvas'; id: string }) => void
  onVaultMutated?: (touched: { docIds: string[]; databaseIds: string[]; canvasIds: string[] }) => void
  onOpenSettings?: () => void
  /** The shell can reuse its existing document creation action without routing through a model. */
  onSaveAsDocument?: (title: string, markdown: string) => void | Promise<void>
}

export interface AgentDraft {
  mode: AgentMode
  prompt: string
  contexts: AgentContextRef[]
  images: AgentImageAttachment[]
  skillId?: string
  model?: string
  reasoningEffort?: AiReasoningEffort
}
export type { AiCloudModelOption, AiReasoningEffort }

export type ApprovalDecision = Omit<AgentResumeInput, 'sessionId' | 'runId'>
export type Review = (decision: ApprovalDecision) => void | Promise<void>
export type OpenCitation = AgentWorkbenchDrawerProps['onOpenCitation']
export type OpenEntity = AgentWorkbenchDrawerProps['onOpenEntity']
export type VaultMutation = Parameters<NonNullable<AgentWorkbenchDrawerProps['onVaultMutated']>>[0]
