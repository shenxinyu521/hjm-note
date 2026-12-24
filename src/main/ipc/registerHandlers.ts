import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import type { Args, Channel, Reply, Result } from '../../shared/ipc'
import { parseArgs } from '../../shared/validation'
import type { VaultManager } from '../vault/vaultManager'

type Handlers = { [C in Channel]: (...args: Args<C>) => Result<C> | Promise<Result<C>> }

export function createHandlers(manager: VaultManager, chooseDirectory: () => Promise<string | null>): Handlers {
  return {
    'vault:getStatus': () => manager.getStatus(),
    'vault:openDirectoryDialog': chooseDirectory,
    'vault:switchVault': path => manager.switchVault(path),
    'vault:createVault': (path, name) => manager.createVault(path, name),
    'documents:listTree': includeTrash => manager.documents.listTree(includeTrash),
    'documents:get': id => manager.documents.get(id),
    'documents:create': input => manager.documents.create(input),
    'documents:update': (id, patch) => manager.documents.update(id, patch),
    'documents:softDelete': id => manager.documents.softDelete(id),
    'documents:restore': id => manager.documents.restore(id),
    'documents:permanentDelete': id => manager.documents.permanentDelete(id),
    'tags:list': () => manager.documents.listTags(),
    'search:query': (q, options) => manager.search.query(q, options),
    'settings:get': () => manager.getSettings(),
    'settings:update': patch => manager.updateSettings(patch),
    'window:getPlatform': () => ({ platform: process.platform, isMac: process.platform === 'darwin' })
  }
}

export function registerHandlers(ipc: IpcMain, activeContents: () => WebContents | undefined, handlers: Handlers) {
  function register<C extends Channel>(channel: C) {
    const handler: Handlers[C] = handlers[channel]
    ipc.handle(channel, async (event: IpcMainInvokeEvent, ...payload: unknown[]): Promise<Reply<C>> => {
      if (event.sender !== activeContents() || event.senderFrame !== event.sender.mainFrame) {
        return { ok: false, message: '无权访问此知识库' }
      }
      try {
        const value = await handler(...parseArgs(channel, payload))
        return { ok: true, value }
      } catch (error) {
        // Send the user-facing reason, never an Electron stack trace or a raw exception object.
        return { ok: false, message: error instanceof Error ? error.message : '操作失败，请重试' }
      }
    })
  }
  for (const channel of Object.keys(handlers) as Channel[]) register(channel)
}
