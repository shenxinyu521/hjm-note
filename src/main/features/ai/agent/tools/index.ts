import type { StructuredToolInterface } from '@langchain/core/tools'
import type { AgentProposalAction } from '../../../../../shared/contracts/agent'
import type { VaultCitation } from '../../../../../shared/contracts/ai'
import type { VaultManager } from '../../../../vault/vaultManager'
import { createReadTools } from './readTools'
import { createWebFetchTool, type WebFetchDeps } from './webFetchTool'
import { createWriteTools } from './writeTools'

export interface VaultAgentToolDeps extends WebFetchDeps {
  vault: VaultManager
}

export interface VaultAgentToolBundle {
  readTools: StructuredToolInterface[]
  writeTools: StructuredToolInterface[]
  collectCitations(): VaultCitation[]
  drainProposals(): AgentProposalAction[]
  resetTurn(): void
}

export function createVaultAgentTools(deps: VaultAgentToolDeps): VaultAgentToolBundle {
  const citations = new Map<string, VaultCitation>()
  const proposals: AgentProposalAction[] = []
  const readTools = createReadTools(deps.vault, citation => {
    const previous = citations.get(citation.docId)
    if (!previous || (!previous.blockId && citation.blockId)) {
      citations.set(citation.docId, { ...citation, index: previous?.index ?? citations.size + 1 })
    }
    return citations.get(citation.docId)!.index
  })
  readTools.push(createWebFetchTool(deps))
  return {
    readTools,
    writeTools: createWriteTools(deps.vault, action => proposals.push(action)),
    collectCitations: () => Array.from(citations.values(), citation => ({ ...citation })),
    drainProposals: () => proposals.splice(0),
    resetTurn() {
      citations.clear()
      proposals.length = 0
    }
  }
}
