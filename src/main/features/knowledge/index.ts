import type { ZodType } from 'zod'
import { knowledgeArgValidators, titleKey, type KnowledgeIpcContract } from '../../../shared/contracts/knowledge'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { getGraph } from './graphService'
import { getBacklinks, linkMention, pageLookup, resolveTransclusion, searchBlocks, syncDocumentLinks } from './linkRepo'

export { LinkRepo, syncDocumentLinks } from './linkRepo'
export { GraphService } from './graphService'

interface Version { id: string; title: string; revision: number }
interface IndexedPage extends Version { references: Set<string> }

// Incrementally catch up after imports, M0 writes and title changes. Remember
// unresolved titles too, so creating a page immediately activates earlier links.
function createIndexRefresh() {
  let previous: Connection | undefined
  let versions = new Map<string, IndexedPage>()
  let lastChanges = ''
  const changes = (db: Connection) => db.get<{ value: string }>(
    "SELECT total_changes() || '/' || data_version AS value FROM pragma_data_version")!.value

  return (db: Connection) => {
    if (previous === db && lastChanges === changes(db)) return
    const pages = db.all<Version>('SELECT id, title, revision FROM documents WHERE deleted_at IS NULL ORDER BY id')
    const lookup = pageLookup(pages)
    const before = previous === db ? versions : new Map<string, IndexedPage>()
    const next = new Map<string, IndexedPage>()
    const changed = new Set<string>()
    const changedOwners: string[] = []
    for (const page of pages) {
      const old = before.get(page.id)
      if (old?.revision !== page.revision) changedOwners.push(page.id)
      if (old?.title !== page.title) {
        if (old) changed.add(titleKey(old.title))
        changed.add(titleKey(page.title))
        changed.add(page.id)
      }
      next.set(page.id, { ...page, references: old?.references ?? new Set() })
    }
    for (const page of before.values()) {
      if (!next.has(page.id)) {
        changedOwners.push(page.id)
        changed.add(page.id)
        changed.add(titleKey(page.title))
      }
    }
    // A referenced block may arrive after its source, or return from the trash.
    // Include tombstones to retire obsolete incoming rows in the same pass.
    if (before.size && changedOwners.length) {
      const blocks = db.all<{ id: string }>('SELECT id FROM blocks WHERE doc_id IN (SELECT value FROM json_each(?))',
        JSON.stringify(changedOwners))
      for (const block of blocks) changed.add(block.id)
    }
    const dirty = Array.from(next.values()).filter(page => page.revision !== before.get(page.id)?.revision ||
      (changed.size > 0 && Array.from(page.references).some(key => changed.has(key))))
    if (dirty.length) db.transaction(() => {
      for (const page of dirty) {
        page.references = new Set()
        syncDocumentLinks(db, page.id, lookup, page.references)
      }
    })
    versions = next
    previous = db
    lastChanges = changes(db)
  }
}

export function createKnowledgeHandlers(manager: VaultManager): KnowledgeIpcContract {
  const refresh = createIndexRefresh()
  const indexed = () => {
    const db = manager.db
    refresh(db)
    return db
  }
  function checked<A extends unknown[], R>(schema: ZodType<A>, handler: (...values: A) => R) {
    return (...args: A) => {
      const parsed = schema.safeParse(args)
      if (!parsed.success) throw new Error('请求参数无效')
      return handler(...parsed.data)
    }
  }
  const v = knowledgeArgValidators
  return {
    'knowledge:syncDocumentLinks': checked(v['knowledge:syncDocumentLinks'], id => syncDocumentLinks(manager.db, id)),
    'knowledge:getBacklinks': checked(v['knowledge:getBacklinks'], id => getBacklinks(indexed(), id)),
    'knowledge:linkMention': checked(v['knowledge:linkMention'], input => linkMention(manager, input)),
    'knowledge:searchBlocks': checked(v['knowledge:searchBlocks'], (query, limit = 20) => searchBlocks(manager.db, query, limit)),
    'knowledge:resolveTransclusion': checked(v['knowledge:resolveTransclusion'], input => resolveTransclusion(indexed(), input)),
    'knowledge:getGraph': checked(v['knowledge:getGraph'], (options = {}) => getGraph(indexed(), options))
  }
}
