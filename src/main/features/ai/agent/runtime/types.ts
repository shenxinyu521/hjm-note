import type { StructuredToolInterface } from '@langchain/core/tools'
import type {
  AgentExecutionResult, AgentProposalAction, AgentWriteProposal
} from '../../../../../shared/contracts/agent'
import type { VaultCitation } from '../../../../../shared/contracts/ai'

export interface AgentToolBundle {
  readTools: StructuredToolInterface[]
  writeTools: StructuredToolInterface[]
  collectCitations(): VaultCitation[]
  drainProposals(): AgentProposalAction[]
  resetTurn(): void
}

export type InvokeMcpTool = (serverId: string, toolName: string, args: Record<string, unknown>) => Promise<string>

export interface AgentProposalExecutor {
  executeProposal(
    proposal: AgentWriteProposal,
    decision: { approvedActionIds: string[] },
    invokeMcpTool?: InvokeMcpTool
  ): Promise<AgentExecutionResult>
  rollback(executionId: string): Promise<{ ok: true; restoredDocIds: string[]; removedIds: string[] }>
}
