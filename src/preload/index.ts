import { contextBridge, ipcRenderer } from 'electron'
import { appEvents, type Args, type Channel, type HjmNoteApi, type MenuCommand, type Reply, type Result } from '../shared/ipc'

async function invoke<C extends Channel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
  const reply: Reply<C> = await ipcRenderer.invoke(channel, ...args)
  if (!reply.ok) throw new Error(reply.message)
  return reply.value
}

const api: HjmNoteApi = {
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
  search: { query: (q, options) => invoke('search:query', q, options) },
  settings: {
    get: () => invoke('settings:get'),
    update: patch => invoke('settings:update', patch)
  },
  window: {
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
    confirmClose: saved => ipcRenderer.send(appEvents.confirmClose, saved)
  }
}

contextBridge.exposeInMainWorld('hjmnote', api)
