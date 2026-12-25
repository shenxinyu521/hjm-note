import type { ZodType } from 'zod'
import { canvasArgValidators as schemas, type CanvasIpcContract } from '../../../shared/contracts/canvas'
import type { VaultManager } from '../../vault/vaultManager'
import { CanvasRepo } from './canvasRepo'

export { CanvasRepo, ensureShowcaseCanvas } from './canvasRepo'

export function createCanvasHandlers(manager: VaultManager): CanvasIpcContract {
  const repo = new CanvasRepo(manager)
  function checked<A extends unknown[], R>(schema: ZodType<A>, run: (...args: A) => R) {
    return (...args: A) => {
      const parsed = schema.safeParse(args)
      if (!parsed.success) throw new Error('请求参数无效')
      return run(...parsed.data)
    }
  }
  return {
    'canvases:list': checked(schemas['canvases:list'], () => repo.list()),
    'canvases:get': checked(schemas['canvases:get'], id => repo.get(id)),
    'canvases:create': checked(schemas['canvases:create'], input => repo.create(input)),
    'canvases:update': checked(schemas['canvases:update'], (id, patch) => repo.update(id, patch)),
    'canvases:delete': checked(schemas['canvases:delete'], id => repo.delete(id)),
    'canvases:saveGraph': checked(schemas['canvases:saveGraph'], input => repo.saveGraph(input))
  }
}
