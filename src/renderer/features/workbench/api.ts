import type { WorkbenchApi } from '../../../shared/contracts/workbench'
import type { HjmNoteApi } from '../../../shared/ipc'

// The shell can expose the feature alongside its existing contextBridge groups.
export function workbenchApi(): WorkbenchApi {
  const api: HjmNoteApi & { workbench?: WorkbenchApi } = window.hjmnote
  if (!api.workbench) throw new Error('工作台服务尚未连接')
  return api.workbench
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试'
}
