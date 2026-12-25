import { z } from 'zod'
import { uuidv7 } from '../ids'
import type { DocumentDetail, DocumentSummary } from '../types'

const key = z.string().min(1).max(1024).refine(value => !value.includes('\0'))
const title = z.string().max(1024).refine(value => !value.includes('\0'))
export const paneTabSchema = z.strictObject({
  id: key,
  kind: z.enum(['document', 'database', 'graph', 'canvas', 'trash', 'templates', 'tasks']),
  refId: key,
  title: title.optional(),
  /** A database may display a different view in each pane. */
  viewId: z.uuidv7().optional()
})
export type PaneTab = z.infer<typeof paneTabSchema>
export interface PaneLeaf {
  type: 'leaf'
  id: string
  tabs: PaneTab[]
  activeTabId: string | null
}
export interface PaneSplit {
  type: 'split'
  id: string
  direction: 'horizontal' | 'vertical'
  ratio: number
  first: SplitNode
  second: SplitNode
}
export type SplitNode = PaneLeaf | PaneSplit
export interface WorkbenchLayout { layout: SplitNode; activePaneId: string }

export const splitNodeSchema: z.ZodType<SplitNode> = z.lazy(() => z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('leaf'), id: key, tabs: z.array(paneTabSchema), activeTabId: key.nullable()
  }).refine(({ tabs, activeTabId }) =>
    new Set(tabs.map(tab => tab.id)).size === tabs.length &&
    (tabs.length ? tabs.some(tab => tab.id === activeTabId) : activeTabId === null)),
  z.strictObject({
    type: z.literal('split'), id: key, direction: z.enum(['horizontal', 'vertical']),
    ratio: z.number().min(.15).max(.85), first: splitNodeSchema, second: splitNodeSchema
  })
]))

export const workbenchLayoutSchema = z.strictObject({
  layout: splitNodeSchema, activePaneId: key
}).refine(({ layout, activePaneId }) => {
  const seen = new Set<string>()
  function unique(node: SplitNode): boolean {
    if (seen.has(node.id)) return false
    seen.add(node.id)
    return node.type === 'leaf' || (unique(node.first) && unique(node.second))
  }
  return unique(layout) && !!findLeaf(layout, activePaneId)
})

export function createInitialLayout(initialTab?: PaneTab): PaneLeaf {
  return { type: 'leaf', id: uuidv7(), tabs: initialTab ? [initialTab] : [], activeTabId: initialTab?.id ?? null }
}

export function findLeaf(root: SplitNode, paneId: string): PaneLeaf | null {
  if (root.type === 'leaf') return root.id === paneId ? root : null
  return findLeaf(root.first, paneId) ?? findLeaf(root.second, paneId)
}

export function listLeaves(root: SplitNode): PaneLeaf[] {
  const leaves: PaneLeaf[] = []
  function visit(node: SplitNode) {
    if (node.type === 'leaf') leaves.push(node)
    else { visit(node.first); visit(node.second) }
  }
  visit(root)
  return leaves
}

// Preserve the identity of unaffected branches, including on stale UI events.
function edit(root: SplitNode, id: string, change: (node: SplitNode) => SplitNode): SplitNode {
  if (root.id === id) return change(root)
  if (root.type === 'leaf') return root
  const first = edit(root.first, id, change)
  if (first !== root.first) return { ...root, first }
  const second = edit(root.second, id, change)
  return second === root.second ? root : { ...root, second }
}

export function openTabInPane(root: SplitNode, paneId: string, tab: PaneTab, replace = false): SplitNode {
  return edit(root, paneId, pane => {
    if (pane.type !== 'leaf') return pane
    const existing = pane.tabs.findIndex(item => item.id === tab.id)
    const index = existing >= 0 ? existing : replace ? pane.tabs.findIndex(item => item.id === pane.activeTabId) : -1
    if (pane.activeTabId === tab.id && pane.tabs[index] === tab) return pane
    const tabs = pane.tabs.slice()
    tabs[index < 0 ? tabs.length : index] = tab
    return { ...pane, tabs, activeTabId: tab.id }
  })
}

export function splitPane(root: SplitNode, paneId: string, direction: PaneSplit['direction'], initialTab?: PaneTab) {
  const second = createInitialLayout(initialTab)
  const layout = edit(root, paneId, first => first.type !== 'leaf' ? first : {
    type: 'split', id: uuidv7(), direction, ratio: .5, first, second
  })
  return { root: layout, newPaneId: layout === root ? listLeaves(root)[0]!.id : second.id }
}

export function closePane(root: SplitNode, paneId: string): { root: SplitNode; nextActivePaneId: string } {
  let neighbor: string | undefined
  function remove(node: SplitNode): SplitNode | null {
    if (node.type === 'leaf') return node.id === paneId ? null : node
    const first = remove(node.first)
    if (!first) {
      neighbor = listLeaves(node.second)[0]!.id
      return node.second
    }
    if (first !== node.first) return { ...node, first }
    const second = remove(node.second)
    if (!second) {
      neighbor = listLeaves(node.first).at(-1)!.id
      return node.first
    }
    return second === node.second ? node : { ...node, second }
  }
  const next = remove(root) ?? { type: 'leaf' as const, id: root.id, tabs: [], activeTabId: null }
  return { root: next, nextActivePaneId: neighbor ?? listLeaves(next)[0]!.id }
}

export function closeTabInPane(root: SplitNode, paneId: string, tabId: string) {
  const pane = findLeaf(root, paneId)
  const index = pane?.tabs.findIndex(tab => tab.id === tabId) ?? -1
  if (!pane || index < 0) return { root, nextActivePaneId: pane?.id ?? listLeaves(root)[0]!.id }
  if (pane.tabs.length === 1) return closePane(root, paneId)
  const tabs = pane.tabs.filter(tab => tab.id !== tabId)
  const activeTabId = pane.activeTabId === tabId ? (tabs[index] ?? tabs[index - 1])!.id : pane.activeTabId
  return { root: edit(root, paneId, () => ({ ...pane, tabs, activeTabId })), nextActivePaneId: paneId }
}

/** targetIndex is the final index, after removing the source tab. */
export function moveTabBetweenPanes(root: SplitNode, fromPaneId: string, toPaneId: string, tabId: string,
  targetIndex?: number): SplitNode {
  const from = findLeaf(root, fromPaneId)
  const to = findLeaf(root, toPaneId)
  const tab = from?.tabs.find(item => item.id === tabId)
  if (!tab || !to) return root
  const other = to.tabs.find(item => item.id === tabId)
  if (other && (other.kind !== tab.kind || other.refId !== tab.refId)) return root
  const tabs = to.tabs.filter(item => item.id !== tabId)
  const index = targetIndex === undefined || !Number.isFinite(targetIndex)
    ? tabs.length : Math.max(0, Math.min(tabs.length, Math.trunc(targetIndex)))
  tabs.splice(index, 0, tab)
  const next = fromPaneId === toPaneId ? root : closeTabInPane(root, fromPaneId, tabId).root
  return edit(next, toPaneId, () => ({ ...to, tabs, activeTabId: tab.id }))
}

export function updateSplitRatio(root: SplitNode, splitId: string, ratio: number): SplitNode {
  if (Number.isNaN(ratio)) return root
  const clamped = Math.max(.15, Math.min(.85, ratio))
  return edit(root, splitId, node =>
    node.type !== 'split' || node.ratio === clamped ? node : { ...node, ratio: clamped })
}

// beforeId and afterId are the immediate predecessor and successor, respectively.
const id = z.uuidv7()
export const moveDocumentSchema = z.strictObject({
  id, parentId: id.nullable(), beforeId: id.nullable().optional(), afterId: id.nullable().optional()
})
export const yearMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)
export const dailyKeySchema = z.iso.date()
export const createFromTemplateSchema = z.strictObject({
  templateId: id, parentId: id.nullable().optional(), title: title.optional()
})
export const saveAsTemplateSchema = z.strictObject({ docId: id, title: title.optional() })
export type MoveDocumentInput = z.infer<typeof moveDocumentSchema>
export type CreateFromTemplateInput = z.infer<typeof createFromTemplateSchema>
export type SaveAsTemplateInput = z.infer<typeof saveAsTemplateSchema>
export interface DailyDate { dailyKey: string; docId: string; wordCount: number }

export interface WorkbenchPreferences {
  vaultId: string
  layout: WorkbenchLayout | null
  dailyTemplateId: string | null
}
const preferencesPatch = z.strictObject({
  vaultId: id, layout: workbenchLayoutSchema.nullable().optional(), dailyTemplateId: id.nullable().optional()
}).refine(patch => patch.layout !== undefined || patch.dailyTemplateId !== undefined)
export type WorkbenchPreferencesPatch = z.infer<typeof preferencesPatch>

export interface WorkbenchIpcContract {
  'workbench:moveDocument': (input: MoveDocumentInput) => DocumentSummary[]
  'workbench:listDailyDates': (yearMonth: string) => DailyDate[]
  'workbench:openOrCreateDaily': (dailyKey: string) => DocumentDetail
  'workbench:listTemplates': () => DocumentSummary[]
  'workbench:createFromTemplate': (input: CreateFromTemplateInput) => DocumentDetail
  'workbench:saveAsTemplate': (input: SaveAsTemplateInput) => DocumentDetail
  'workbench:emptyTrash': () => { deletedCount: number }
  'workbench:getPreferences': (vaultId: string) => WorkbenchPreferences
  'workbench:updatePreferences': (patch: WorkbenchPreferencesPatch) => WorkbenchPreferences
}

type Channel = keyof WorkbenchIpcContract
export type WorkbenchApi = {
  [C in Channel as C extends `workbench:${infer Method}` ? Method : never]:
    (...args: Parameters<WorkbenchIpcContract[C]>) => Promise<ReturnType<WorkbenchIpcContract[C]>>
}
export const workbenchArgValidators = {
  'workbench:moveDocument': z.tuple([moveDocumentSchema]),
  'workbench:listDailyDates': z.tuple([yearMonthSchema]),
  'workbench:openOrCreateDaily': z.tuple([dailyKeySchema]),
  'workbench:listTemplates': z.tuple([]),
  'workbench:createFromTemplate': z.tuple([createFromTemplateSchema]),
  'workbench:saveAsTemplate': z.tuple([saveAsTemplateSchema]),
  'workbench:emptyTrash': z.tuple([]),
  'workbench:getPreferences': z.tuple([id]),
  'workbench:updatePreferences': z.tuple([preferencesPatch])
} satisfies { [C in Channel]: z.ZodType<Parameters<WorkbenchIpcContract[C]>> }
