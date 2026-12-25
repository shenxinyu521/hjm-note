import type { DesktopApi } from '../../../shared/contracts/desktop'

/** The parallel shell will add the group to HjmNoteApi during integration. */
export function desktopApi(): DesktopApi | undefined {
  const bridge: typeof window.hjmnote & { desktop?: DesktopApi } = window.hjmnote
  return bridge?.desktop
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失败，请重试'
}
