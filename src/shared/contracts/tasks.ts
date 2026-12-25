import { z } from 'zod'
import { documentKinds } from '../types'

const id = z.uuidv7()
const text = z.string().refine(value => !value.includes('\0'), '文本不能包含空字符')
const count = z.int().nonnegative()
const location = { docId: id, blockId: id, taskIndex: count }

// Only these document kinds own editable bodies. Navigation containers do not.
export const taskSourceKindSchema = z.enum(documentKinds).extract(['page', 'daily', 'database_row'])

/** taskIndex is the depth-first offset within the owning top-level block. */
export const taskItemRecordSchema = z.strictObject({
  key: text.min(1), ...location, docTitle: text, docKind: taskSourceKindSchema,
  dailyKey: z.iso.date().nullable(), text, checked: z.boolean(), tags: z.array(text.min(1)), updatedAt: z.int()
})
export type TaskItemRecord = z.infer<typeof taskItemRecordSchema>

export const tasksOverviewSchema = z.strictObject({
  items: z.array(taskItemRecordSchema), todayCount: count, todayCompleted: count,
  totalOpen: count, totalCompleted: count, yesterdayRolloverCount: count
})
export type TasksOverview = z.infer<typeof tasksOverviewSchema>

export const toggleTaskSchema = z.strictObject({ ...location, checked: z.boolean() })
export const quickAddTaskSchema = z.strictObject({ text: text.trim().min(1).max(10_000), docId: id.optional() })
export const rolloverResultSchema = z.strictObject({ rolledOverCount: count, dailyDocId: id })
export type ToggleTaskInput = z.infer<typeof toggleTaskSchema>
export type QuickAddTaskInput = z.infer<typeof quickAddTaskSchema>
export type RolloverResult = z.infer<typeof rolloverResultSchema>

export interface TasksIpcContract {
  'tasks:list': () => TasksOverview
  'tasks:toggle': (input: ToggleTaskInput) => TaskItemRecord
  'tasks:quickAdd': (input: QuickAddTaskInput) => TaskItemRecord
  'tasks:rolloverYesterday': () => RolloverResult
}

export type TaskChannel = keyof TasksIpcContract
export type TasksApi = {
  [C in TaskChannel as C extends `tasks:${infer Method}` ? Method : never]:
    (...args: Parameters<TasksIpcContract[C]>) => Promise<ReturnType<TasksIpcContract[C]>>
}

export const taskArgValidators = {
  'tasks:list': z.tuple([]),
  'tasks:toggle': z.tuple([toggleTaskSchema]),
  'tasks:quickAdd': z.tuple([quickAddTaskSchema]),
  'tasks:rolloverYesterday': z.tuple([])
} satisfies { [C in TaskChannel]: z.ZodType<Parameters<TasksIpcContract[C]>> }

/** Accept either the preload's unwrapped invoke or ipcRenderer's reply envelope. */
export function createTasksApi(invoke: <C extends TaskChannel>(
  channel: C, ...args: Parameters<TasksIpcContract[C]>
) => Promise<unknown>): TasksApi {
  async function call<C extends TaskChannel, T>(channel: C, schema: z.ZodType<T>, ...args: Parameters<TasksIpcContract[C]>) {
    const reply = await invoke(channel, ...args)
    if (reply && typeof reply === 'object' && 'ok' in reply) {
      if (reply.ok === true && 'value' in reply) return schema.parse(reply.value)
      throw new Error('message' in reply && typeof reply.message === 'string' ? reply.message : '待办服务暂不可用')
    }
    return schema.parse(reply)
  }
  return {
    list: () => call('tasks:list', tasksOverviewSchema),
    toggle: input => call('tasks:toggle', taskItemRecordSchema, input),
    quickAdd: input => call('tasks:quickAdd', taskItemRecordSchema, input),
    rolloverYesterday: () => call('tasks:rolloverYesterday', rolloverResultSchema)
  }
}
