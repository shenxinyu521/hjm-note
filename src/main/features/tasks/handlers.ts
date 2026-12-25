import type { ZodType } from 'zod'
import { taskArgValidators as args, type TasksIpcContract } from '../../../shared/contracts/tasks'
import type { VaultManager } from '../../vault/vaultManager'
import { TasksService } from './tasksService'

function checked<A extends unknown[], R>(schema: ZodType<A>, run: (...args: A) => R) {
  return (...values: A) => {
    const parsed = schema.safeParse(values)
    if (!parsed.success) throw new Error('请求参数无效')
    return run(...parsed.data)
  }
}

export function createTaskHandlers(manager: VaultManager): TasksIpcContract {
  const service = new TasksService(manager)
  return {
    'tasks:list': checked(args['tasks:list'], () => service.list()),
    'tasks:toggle': checked(args['tasks:toggle'], input => service.toggle(input)),
    'tasks:quickAdd': checked(args['tasks:quickAdd'], input => service.quickAdd(input)),
    'tasks:rolloverYesterday': checked(args['tasks:rolloverYesterday'], () => service.rolloverYesterday())
  }
}
