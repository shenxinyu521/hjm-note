import type { z } from 'zod'
import { workbenchArgValidators as args, type WorkbenchIpcContract } from '../../../shared/contracts/workbench'
import type { VaultManager } from '../../vault/vaultManager'
import * as TreeService from './treeService'
import * as DailyTemplateService from './dailyTemplateService'
import { getPreferences, updatePreferences } from './preferences'

export { TreeService, DailyTemplateService, getPreferences, updatePreferences }

function validated<A extends unknown[], T>(schema: z.ZodType<A>, run: (...args: A) => T) {
  return (...input: A): T => {
    const result = schema.safeParse(input)
    if (!result.success) throw new Error('请求参数无效')
    return run(...result.data)
  }
}

// Resolve the current session at invocation time, including after a vault switch.
export function createWorkbenchHandlers(manager: VaultManager): WorkbenchIpcContract {
  return {
    'workbench:moveDocument': validated(args['workbench:moveDocument'],
      input => TreeService.moveDocument(manager, input)),
    'workbench:listDailyDates': validated(args['workbench:listDailyDates'],
      month => DailyTemplateService.listDailyDates(manager.db, month)),
    'workbench:openOrCreateDaily': validated(args['workbench:openOrCreateDaily'],
      key => DailyTemplateService.openOrCreateDaily(manager, key)),
    'workbench:listTemplates': validated(args['workbench:listTemplates'],
      () => DailyTemplateService.listTemplates(manager)),
    'workbench:createFromTemplate': validated(args['workbench:createFromTemplate'],
      input => DailyTemplateService.createFromTemplate(manager, input)),
    'workbench:saveAsTemplate': validated(args['workbench:saveAsTemplate'],
      input => DailyTemplateService.saveAsTemplate(manager, input)),
    'workbench:emptyTrash': validated(args['workbench:emptyTrash'],
      () => DailyTemplateService.emptyTrash(manager)),
    'workbench:getPreferences': validated(args['workbench:getPreferences'],
      vaultId => getPreferences(manager, vaultId)),
    'workbench:updatePreferences': validated(args['workbench:updatePreferences'],
      patch => updatePreferences(manager, patch))
  }
}
