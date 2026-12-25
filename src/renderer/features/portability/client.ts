import type { HistoryApi, PortabilityApi, PortabilityBridge } from '../../../shared/contracts/portability'

type Bridge = Partial<PortabilityBridge>

export function historyApi(injected?: HistoryApi) {
  const api = injected ?? (window.hjmnote as typeof window.hjmnote & Bridge).history
  if (!api) throw new Error('当前窗口尚未连接版本历史')
  return api
}

export function transferApi(injected?: PortabilityApi) {
  const api = injected ?? (window.hjmnote as typeof window.hjmnote & Bridge).portability
  if (!api) throw new Error('当前窗口尚未连接导入与导出服务')
  return api
}

export type Flush = () => Promise<boolean | void>

export async function ensureSaved(flush?: Flush) {
  if (await flush?.() === false) throw new Error('文档尚未保存，请先保存最新更改')
}

export function failureMessage(error: unknown) {
  return error instanceof Error ? error.message : '操作未完成，请重试'
}

export function filename(path: string) {
  return path.split(/[\\/]/).at(-1) || path
}

export function joinPickedDirectory(folder: string, name: string) {
  const separator = folder.includes('\\') && !folder.includes('/') ? '\\' : '/'
  return folder.replace(/[\\/]+$/, '') + separator + name
}

export function suggestedName(title: string) {
  return title.normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .trim().replace(/^\.+|[. ]+$/g, '').replace(/\s+/g, ' ').slice(0, 72).trim() || '未命名文档'
}
