import type { DesktopApi } from '../../../shared/contracts/desktop'

export function desktopApi(): DesktopApi | undefined {
  return window.hjmnote?.desktop
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试'
}
