export { QuickCaptureService, submitQuickCapture } from './quickCaptureService'
export { computePopoverBounds, TrayService, type TrayActions } from './trayService'
export {
  createQuickCaptureWindow, registerQuickCaptureShortcut, toggleQuickCaptureWindow, type QuickCaptureWindowOptions
} from './quickCaptureWindow'
export { ExtensionsService, starterSnippet } from './extensionsService'
export { HealthService, checkVaultHealth, runVaultMaintenance } from './healthService'
export {
  UpdateService, createElectronUpdateDriver, friendlyUpdateError, hasPackagedUpdateConfig, normalizeReleaseNotes,
  DEFAULT_RELEASE_URL, type UpdateDriver, type UpdateInfoLike, type UpdateProgressLike, type UpdateServiceOptions
} from './updateService'

export { createDesktopHandlers, type DesktopHandlerOptions, type DesktopHandlers } from './handlers'
export { installDesktopRuntime, type DesktopRuntimeOptions } from './runtime'
