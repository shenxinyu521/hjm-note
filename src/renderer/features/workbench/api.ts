import type { WorkbenchApi } from '../../../shared/contracts/workbench'

export function workbenchApi(): WorkbenchApi {
  return window.hjmnote.workbench
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试'
}
