import type { ZodType } from 'zod'
import { portabilityArgValidators as args, type PortabilityIpcContract } from '../../../shared/contracts/portability'
import type { IpcContract } from '../../../shared/ipc'
import type { VaultManager } from '../../vault/vaultManager'
import { ImportExportService } from './importExportService'
import { SnapshotService, captureSnapshot } from './snapshotService'
import type { RenderPdf } from './pdf'

export * from './autoBackupService'
export { SnapshotService, captureSnapshot, getSnapshot, listSnapshots, restoreSnapshot } from './snapshotService'
export { ImportExportService, exportDocument, exportVaultMarkdown, importFolder } from './importExportService'
export { renderHtmlToPdf, type RenderPdf } from './pdf'

function checked<A extends unknown[], R>(schema: ZodType<A>, handler: (...values: A) => R) {
  return (...values: A) => {
    const result = schema.safeParse(values)
    if (!result.success) throw new Error('请求参数无效')
    return handler(...result.data)
  }
}

type PortabilityHandlers = {
  [K in keyof PortabilityIpcContract]: (...input: Parameters<PortabilityIpcContract[K]>) =>
    K extends 'portability:exportDocument' ? Promise<ReturnType<PortabilityIpcContract[K]>> : ReturnType<PortabilityIpcContract[K]>
}

export function createPortabilityHandlers(manager: VaultManager, deps: { renderPdf?: RenderPdf } = {}): PortabilityHandlers {
  const history = new SnapshotService(manager)
  const transfer = new ImportExportService(manager, deps.renderPdf)
  return {
    'history:list': checked(args['history:list'], id => history.list(id)),
    'history:get': checked(args['history:get'], id => history.get(id)),
    'history:create': checked(args['history:create'], input => history.create(input)),
    'history:restore': checked(args['history:restore'], id => history.restore(id)),
    'portability:importFolder': checked(args['portability:importFolder'], input => transfer.importFolder(input)),
    'portability:exportVaultMarkdown': checked(args['portability:exportVaultMarkdown'], input => transfer.exportVaultMarkdown(input)),
    'portability:exportDocument': checked(args['portability:exportDocument'], input => transfer.exportDocument(input))
  }
}

type SaveHandlers = Pick<IpcContract, 'documents:update' | 'editor:saveRichContent' | 'databases:updateRow'>

// createHandlers allows async replies at the IPC boundary. Its writes must
// still complete synchronously to keep both changes inside one transaction.
type ShellSaves = { [K in keyof SaveHandlers]: (...args: Parameters<SaveHandlers[K]>) =>
  ReturnType<SaveHandlers[K]> | Promise<ReturnType<SaveHandlers[K]>> }

/** Compose around the shell's synchronous save handlers (including link sync).
 * Capture persisted edits even while the history inspector is closed. */
export function withAutomaticSnapshots(manager: VaultManager, saves: ShellSaves): SaveHandlers {
  function save<T extends { id: string; docId?: string }>(write: () => T | Promise<T>, track = true) {
    return manager.db.transaction(() => {
      const result = write()
      if (result instanceof Promise) throw new TypeError('保存正文与快照必须在同步事务中完成')
      if (track) captureSnapshot(manager, { docId: result.docId ?? result.id, reason: 'auto' })
      return result
    })
  }
  return {
    'editor:saveRichContent': input => save(() => saves['editor:saveRichContent'](input)),
    'documents:update': (id, patch) => save(() => saves['documents:update'](id, patch),
      patch.plainText !== undefined || patch.title !== undefined),
    'databases:updateRow': (id, patch) => save(() => saves['databases:updateRow'](id, patch),
      patch.plainText !== undefined || patch.title !== undefined || patch.values !== undefined)
  }
}
