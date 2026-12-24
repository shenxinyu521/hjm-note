import type { z } from 'zod'
import { databaseArgValidators as schemas, type DatabaseIpcContract } from '../../../shared/contracts/database'
import type { VaultManager } from '../../vault/vaultManager'
import { DatabaseRepo } from './databaseRepo'

export { DatabaseRepo, ensureShowcaseDatabase } from './databaseRepo'

export function createDatabaseHandlers(manager: VaultManager): DatabaseIpcContract {
  const repo = new DatabaseRepo(manager)
  function checked<Args extends unknown[], Result>(schema: z.ZodType<Args>, run: (...args: Args) => Result) {
    return (...args: Args) => {
      const parsed = schema.safeParse(args)
      if (!parsed.success) throw new Error('请求参数无效')
      return run(...parsed.data)
    }
  }
  return {
    'databases:list': checked(schemas['databases:list'], () => repo.list()),
    'databases:get': checked(schemas['databases:get'], id => repo.get(id)),
    'databases:create': checked(schemas['databases:create'], input => repo.create(input)),
    'databases:update': checked(schemas['databases:update'], (id, patch) => repo.update(id, patch)),
    'databases:delete': checked(schemas['databases:delete'], id => repo.delete(id)),
    'databases:addProperty': checked(schemas['databases:addProperty'], (id, input) => repo.addProperty(id, input)),
    'databases:updateProperty': checked(schemas['databases:updateProperty'], (id, patch) => repo.updateProperty(id, patch)),
    'databases:deleteProperty': checked(schemas['databases:deleteProperty'], id => repo.deleteProperty(id)),
    'databases:addView': checked(schemas['databases:addView'], (id, input) => repo.addView(id, input)),
    'databases:updateView': checked(schemas['databases:updateView'], (id, patch) => repo.updateView(id, patch)),
    'databases:deleteView': checked(schemas['databases:deleteView'], id => repo.deleteView(id)),
    'databases:createRow': checked(schemas['databases:createRow'], (id, input = {}) => repo.createRow(id, input)),
    'databases:updateRow': checked(schemas['databases:updateRow'], (id, patch) => repo.updateRow(id, patch)),
    'databases:moveRow': checked(schemas['databases:moveRow'], (id, input) => repo.moveRow(id, input)),
    'databases:deleteRow': checked(schemas['databases:deleteRow'], id => repo.deleteRow(id))
  }
}
