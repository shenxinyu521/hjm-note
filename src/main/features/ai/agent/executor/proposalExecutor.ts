import type {
  AgentExecutionResult, AgentProposalAction, AgentWriteProposal
} from '../../../../../shared/contracts/agent'
import { uuidv7 } from '../../../../../shared/ids'
import type { VaultManager } from '../../../../vault/vaultManager'
import { message } from '../tools/vaultAccess'
import { type Changes, checkpoint, emptyChanges, protect, reconcileBatchLinks, save } from './changes'
import { applyCanvas, applyDatabase } from './collections'
import { cleanup, createDocument, manageTasks, organize } from './documents'
import { applyEdit } from './markdownToRich'
import { affectedDocs, recordHistory, rollbackHistory, withHistory } from './rollback'

type InvokeMcpTool = (serverId: string, toolName: string, args: Record<string, unknown>) => Promise<string>
type LocalAction = Exclude<AgentProposalAction, { kind: 'mcp_tool_call' }>

function apply(vault: VaultManager, changes: Changes, action: LocalAction) {
  switch (action.kind) {
    case 'create_document': return createDocument(vault, changes, action)
    case 'edit_document': {
      const doc = protect(vault, changes, action.docId)
      return save(vault, doc.id, applyEdit(doc, action))
    }
    case 'organize_doc': return organize(vault, changes, action)
    case 'cleanup_inbox': return cleanup(vault, changes, action)
    case 'manage_tasks': return manageTasks(vault, changes, action)
    case 'database_action': return applyDatabase(vault, changes, action)
    case 'canvas_nodes': return applyCanvas(vault, changes, action)
    default: throw new Error('无法执行未知的变更类型')
  }
}

export class ProposalExecutor {
  constructor(private readonly deps: { vault: VaultManager; rollbackDbPath?: string }) {}

  async executeProposal(proposal: AgentWriteProposal, decision: { approvedActionIds: string[] },
    invokeMcpTool?: InvokeMcpTool): Promise<AgentExecutionResult> {
    const { vault, rollbackDbPath } = this.deps
    const requested = new Set(decision.approvedActionIds)
    const ids = proposal.actions.map(action => action.id)
    if (new Set(ids).size !== ids.length) throw new Error('提案动作 ID 重复，无法确认审批范围')
    const approved = proposal.actions.filter(action => requested.has(action.id))
    const local = approved.filter(action => action.kind !== 'mcp_tool_call')
    const failed: AgentExecutionResult['failed'] = []
    const executionId = uuidv7()
    const executedAt = Date.now()
    const changes = emptyChanges()
    if (local.length) {
      withHistory(vault, rollbackDbPath, table => {
        const tags = () => vault.db.all<{ id: string }>('SELECT id FROM tags WHERE deleted_at IS NULL').map(t => t.id)
        const priorTags = new Set(tags())
        for (const action of local) {
          const discard = checkpoint(changes)
          try {
            vault.db.transaction(() => apply(vault, changes, action))
          } catch (error) {
            discard()
            failed.push({ actionId: action.id, message: message(error) })
          }
        }
        if (failed.length < local.length) {
          reconcileBatchLinks(vault, changes)
          changes.addedTags = tags().filter(id => !priorTags.has(id))
          recordHistory(vault, table, executionId, executedAt, changes)
        }
      })
    }
    const hasLocalChanges = local.length > failed.length
    // An external effect cannot participate in a SQLite savepoint. Never hold the
    // vault write lock over an await, or offer a local undo for an MCP-only execution.
    for (const action of approved) {
      if (action.kind !== 'mcp_tool_call') continue
      try {
        if (!invokeMcpTool) throw new Error('MCP 工具不可用')
        await invokeMcpTool(action.serverId, action.toolName, action.args)
      } catch (error) {
        failed.push({ actionId: action.id, message: message(error) })
      }
    }
    return {
      executionId, approvedActionIds: approved.map(a => a.id), rejectedActionIds: ids.filter(id => !requested.has(id)),
      appliedCount: approved.length - failed.length, failed, touchedDocIds: affectedDocs(changes),
      touchedDatabaseIds: [...new Set(changes.touchedDatabaseIds)], touchedCanvasIds: [...new Set(changes.touchedCanvasIds)],
      rollback: hasLocalChanges ? {
        executionId, executedAt, summary: proposal.summary,
        snapshotIds: changes.snapshots.map(({ docId, docTitle, snapshotId }) => ({ docId, docTitle, snapshotId })),
        createdDocIds: changes.createdDocIds, createdDatabaseIds: changes.createdDatabaseIds,
        createdCanvasIds: changes.createdCanvasIds, rolledBack: false
      } : null
    }
  }

  async rollback(executionId: string) {
    const { vault, rollbackDbPath } = this.deps
    return withHistory(vault, rollbackDbPath, table => rollbackHistory(vault, table, executionId))
  }
}
