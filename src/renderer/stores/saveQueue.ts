import type { SaveRichDocumentInput } from '../../shared/contracts/editor'
import type { DocumentDetail, UpdateDocumentInput } from '../../shared/types'

type DocumentPatch = UpdateDocumentInput & { rich?: SaveRichDocumentInput }

export type SaveState = 'pending' | 'saving' | 'saved' | 'failed'

interface SaveEvent {
  id: string
  state: SaveState
  document?: DocumentDetail
  error?: unknown
}

/** Coalesce keystrokes, serialize writes per document and retain drafts on failure. */
export class SaveQueue {
  private drafts = new Map<string, DocumentPatch>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private writes = new Map<string, Promise<boolean>>()

  constructor(
    private readonly persist: (id: string, patch: DocumentPatch) => Promise<DocumentDetail>,
    private readonly notify: (event: SaveEvent) => void
  ) {}

  enqueue(id: string, patch: DocumentPatch, immediate = false) {
    this.drafts.set(id, { ...this.drafts.get(id), ...patch })
    this.notify({ id, state: 'pending' })
    clearTimeout(this.timers.get(id))
    if (immediate) void this.flush(id)
    else this.timers.set(id, setTimeout(() => void this.flush(id), 280))
  }

  hasChanges(id: string) {
    return this.drafts.has(id) || this.writes.has(id)
  }

  async flush(id: string): Promise<boolean> {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    const active = this.writes.get(id)
    if (active) {
      if (!await active) return false
      return this.drafts.has(id) ? this.flush(id) : true
    }
    if (!this.drafts.has(id)) return true
    const write = this.drain(id)
    this.writes.set(id, write)
    try {
      return await write
    } finally {
      this.writes.delete(id)
    }
  }

  private async drain(id: string) {
    while (this.drafts.has(id)) {
      const patch = this.drafts.get(id)!
      this.drafts.delete(id)
      this.notify({ id, state: 'saving' })
      try {
        const document = await this.persist(id, patch)
        // A late response must not replace text typed since this request started.
        if (!this.drafts.has(id)) this.notify({ id, state: 'saved', document })
      } catch (error) {
        this.drafts.set(id, { ...patch, ...this.drafts.get(id) })
        this.notify({ id, state: 'failed', error })
        return false
      }
    }
    return true
  }

  async flushAll() {
    const ids = new Set([...this.drafts.keys(), ...this.writes.keys()])
    return (await Promise.all([...ids].map(id => this.flush(id)))).every(Boolean)
  }
}
