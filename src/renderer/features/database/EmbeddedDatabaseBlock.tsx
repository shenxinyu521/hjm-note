import type { DatabaseApi } from '../../../shared/contracts/database'
import { useWorkspace } from '../../stores/workspaceStore'
import { DatabaseWorkspace, type DatabaseWorkspaceProps } from './DatabaseWorkspace'

export interface EmbeddedDatabaseBlockProps {
  databaseId: string
  viewId?: string | null
  onOpenFull?: (databaseId: string, viewId: string) => void
  onOpenDocument?: (docId: string) => void | Promise<void>
  api?: DatabaseApi
  registerSession?: DatabaseWorkspaceProps['registerSession']
  onViewChange?: DatabaseWorkspaceProps['onViewChange']
}

function openFull(databaseId: string, viewId: string) {
  const workspace = useWorkspace.getState()
  workspace.openDatabase(databaseId)
  workspace.selectDatabaseView(databaseId, viewId)
}

/** Each embed has its own active tab, sharing committed rows with full-size sessions. */
export function EmbeddedDatabaseBlock({ databaseId, viewId, onOpenFull = openFull, onOpenDocument,
  registerSession, onViewChange, api }: EmbeddedDatabaseBlockProps) {
  return <div className="db-embedded" contentEditable={false} data-database-id={databaseId}
    onKeyDown={event => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey)) event.stopPropagation()
    }}>
    <DatabaseWorkspace registerSession={registerSession} onViewChange={onViewChange}
      mode="inline" databaseId={databaseId} initialViewId={viewId ?? undefined}
      onOpenFull={onOpenFull} onOpenDocument={onOpenDocument} api={api} />
  </div>
}
