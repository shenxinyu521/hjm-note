import type { ZodType } from 'zod'
import {
  desktopArgValidators as args, type DesktopChannel, type DesktopIpcContract
} from '../../../shared/contracts/desktop'
import type { VaultManager } from '../../vault/vaultManager'
import { QuickCaptureService } from './quickCaptureService'
import { ExtensionsService } from './extensionsService'
import { HealthService } from './healthService'
import { UpdateService } from './updateService'

type AsyncDesktopChannel = 'desktop:checkForUpdates' | 'desktop:downloadUpdate'
export type DesktopHandlers = {
  [K in DesktopChannel]: K extends AsyncDesktopChannel
    ? (...args: Parameters<DesktopIpcContract[K]>) => Promise<ReturnType<DesktopIpcContract[K]>>
    : DesktopIpcContract[K]
}

function checked<A extends unknown[], R>(schema: ZodType<A>, handler: (...args: A) => R) {
  return (...values: A): R => {
    const parsed = schema.safeParse(values)
    if (!parsed.success) throw new Error('请求参数无效')
    return handler(...parsed.data)
  }
}

export interface DesktopHandlerOptions {
  updates?: UpdateService
}

export function createDesktopHandlers(manager: VaultManager, options: DesktopHandlerOptions = {}): DesktopHandlers {
  const capture = new QuickCaptureService(manager)
  const extensions = new ExtensionsService(manager)
  const health = new HealthService(manager)
  const updates = options.updates ?? new UpdateService({
    currentVersion: '1.0.0',
    isPackaged: false,
    feedConfigured: false,
    getAutoCheckEnabled: () => extensions.getPreferences().autoCheckUpdates,
    getUpdateSource: () => extensions.getPreferences().updateSource ?? 'cloud'
  })
  return {
    'desktop:quickCapture': checked(args['desktop:quickCapture'], input => capture.submitQuickCapture(input)),
    'desktop:getPreferences': checked(args['desktop:getPreferences'], () => extensions.getPreferences()),
    'desktop:updatePreferences': checked(args['desktop:updatePreferences'], patch => extensions.updatePreferences(patch)),
    'desktop:listSnippets': checked(args['desktop:listSnippets'], () => extensions.listSnippets()),
    'desktop:saveSnippet': checked(args['desktop:saveSnippet'], input => extensions.saveSnippet(input)),
    'desktop:toggleSnippet': checked(args['desktop:toggleSnippet'], input => extensions.toggleSnippet(input)),
    'desktop:deleteSnippet': checked(args['desktop:deleteSnippet'], id => extensions.deleteSnippet(id)),
    'desktop:listPlugins': checked(args['desktop:listPlugins'], () => extensions.listPlugins()),
    'desktop:togglePlugin': checked(args['desktop:togglePlugin'], input => extensions.togglePlugin(input)),
    'desktop:checkVaultHealth': checked(args['desktop:checkVaultHealth'], () => health.checkVaultHealth()),
    'desktop:runVaultMaintenance': checked(args['desktop:runVaultMaintenance'], () => health.runVaultMaintenance()),
    'desktop:getUpdateState': checked(args['desktop:getUpdateState'], () => updates.getState()),
    'desktop:checkForUpdates': checked(args['desktop:checkForUpdates'], () => updates.checkForUpdates()),
    'desktop:downloadUpdate': checked(args['desktop:downloadUpdate'], () => updates.downloadUpdate()),
    'desktop:installUpdate': checked(args['desktop:installUpdate'], () => updates.installUpdate())
  }
}
