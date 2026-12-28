import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { RunnableConfig } from '@langchain/core/runnables'
import {
  BaseCheckpointSaver, WRITES_IDX_MAP, compareWritesSortKeys, copyCheckpoint, getCheckpointId, writesSortKey,
  type ChannelVersions, type Checkpoint, type CheckpointListOptions, type CheckpointMetadata,
  type CheckpointPendingWrite, type CheckpointTuple, type PendingWrite, type SerializerProtocol
} from '@langchain/langgraph-checkpoint'
import { uuidv7 } from '../../../../../shared/ids'
import { entityColumns, openAgentDatabase, transaction } from './database'

// LangGraph can submit pending writes before put() finishes. They deliberately
// have no immediate FK to checkpoints. The two tables are purged atomically.
const schema = `
  CREATE TABLE IF NOT EXISTS lg_checkpoints (
    ${entityColumns},
    thread_id TEXT NOT NULL, namespace TEXT NOT NULL, checkpoint_id TEXT NOT NULL, parent_id TEXT,
    checkpoint_type TEXT NOT NULL, checkpoint BLOB NOT NULL,
    metadata_type TEXT NOT NULL, metadata BLOB NOT NULL,
    UNIQUE (thread_id, namespace, checkpoint_id)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS lg_writes (
    ${entityColumns},
    thread_id TEXT NOT NULL, namespace TEXT NOT NULL, checkpoint_id TEXT NOT NULL,
    task_id TEXT NOT NULL, task_path TEXT NOT NULL, idx INTEGER NOT NULL, channel TEXT NOT NULL,
    value_type TEXT NOT NULL, value BLOB NOT NULL,
    UNIQUE (thread_id, namespace, checkpoint_id, task_id, idx)
  ) STRICT;`

function configFor(thread_id: string, checkpoint_ns: string, checkpoint_id: string): RunnableConfig {
  return { configurable: { thread_id, checkpoint_ns, checkpoint_id } }
}

function location(config: RunnableConfig) {
  const thread: unknown = config.configurable?.thread_id
  const ns: unknown = config.configurable?.checkpoint_ns ?? ''
  if (typeof thread !== 'string' || !thread || typeof ns !== 'string') throw new Error('缺少有效的 thread_id 或 checkpoint_ns')
  return { thread, ns, id: getCheckpointId(config) }
}

export class SqliteCheckpointSaver extends BaseCheckpointSaver {
  private readonly db: DatabaseSync
  private readonly ownsDatabase: boolean

  constructor(source: DatabaseSync | string, serde?: SerializerProtocol) {
    super(serde)
    this.ownsDatabase = typeof source === 'string'
    this.db = typeof source === 'string' ? openAgentDatabase(source) : source
    try { transaction(this.db, () => this.db.exec(schema)) }
    catch (error) { this.close(); throw error }
  }

  close() {
    if (this.ownsDatabase && this.db.isOpen) this.db.close()
  }

  override async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    if (config.configurable?.thread_id === undefined) return undefined
    const { thread, ns, id } = location(config)
    for await (const tuple of this.list(configFor(thread, ns, id), { limit: 1 })) return tuple
    return undefined
  }

  private async pending(thread: string, ns: string, id: string): Promise<CheckpointPendingWrite[]> {
    const rows = this.db.prepare(`SELECT task_id, task_path, idx, channel, value_type, value
      FROM lg_writes WHERE thread_id = ? AND namespace = ? AND checkpoint_id = ?`).all(thread, ns, id)
    const writes = rows.map(row => ({
      key: writesSortKey(String(row.task_path), String(row.task_id), Number(row.idx)), row
    })).sort((a, b) => compareWritesSortKeys(a.key, b.key))
    return Promise.all(writes.map(async ({ row }): Promise<CheckpointPendingWrite> => [
      String(row.task_id), String(row.channel), await this.serde.loadsTyped(String(row.value_type), row.value as Uint8Array)
    ]))
  }

  override async *list(config: RunnableConfig = {}, options: CheckpointListOptions = {}): AsyncGenerator<CheckpointTuple> {
    let remaining = options.limit ?? Infinity
    if (remaining <= 0) return
    const filters: string[] = []
    const params: string[] = []
    const where = (condition: string, value: unknown) => {
      if (value !== undefined) {
        if (typeof value !== 'string') throw new Error('检查点筛选参数无效')
        filters.push(condition)
        params.push(value)
      }
    }
    where('thread_id = ?', config.configurable?.thread_id)
    where('namespace = ?', config.configurable?.checkpoint_ns)
    where('checkpoint_id = ?', getCheckpointId(config) || undefined)
    if (options.before) where('checkpoint_id < ?', getCheckpointId(options.before) || undefined)
    const sql = 'SELECT * FROM lg_checkpoints' + (filters.length ? ' WHERE ' + filters.join(' AND ') : '') +
      ' ORDER BY checkpoint_id DESC'
    for (const row of this.db.prepare(sql).iterate(...params)) {
      const metadata: CheckpointMetadata & Record<string, unknown> =
        await this.serde.loadsTyped(String(row.metadata_type), row.metadata as Uint8Array)
      if (options.filter && !Object.entries(options.filter).every(([key, value]) =>
        Object.hasOwn(metadata, key) && isDeepStrictEqual(metadata[key], value))) continue
      const thread = String(row.thread_id)
      const ns = String(row.namespace)
      const id = String(row.checkpoint_id)
      yield {
        config: configFor(thread, ns, id),
        ...(row.parent_id ? { parentConfig: configFor(thread, ns, String(row.parent_id)) } : {}),
        metadata,
        checkpoint: await this.serde.loadsTyped(String(row.checkpoint_type), row.checkpoint as Uint8Array),
        pendingWrites: await this.pending(thread, ns, id)
      }
      if (--remaining <= 0) break
    }
  }

  override async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata,
    _newVersions: ChannelVersions): Promise<RunnableConfig> {
    const { thread, ns, id } = location(config)
    const [[type, bytes], [metaType, metaBytes]] = await Promise.all([
      this.serde.dumpsTyped(copyCheckpoint(checkpoint)), this.serde.dumpsTyped(metadata)
    ])
    const now = Date.now()
    this.db.prepare(`INSERT INTO lg_checkpoints
      (id, created_at, updated_at, thread_id, namespace, checkpoint_id, parent_id,
       checkpoint_type, checkpoint, metadata_type, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id, namespace, checkpoint_id) DO UPDATE SET
        updated_at = excluded.updated_at, revision = revision + 1,
        checkpoint_type = excluded.checkpoint_type, checkpoint = excluded.checkpoint,
        metadata_type = excluded.metadata_type, metadata = excluded.metadata`)
      .run(uuidv7(), now, now, thread, ns, checkpoint.id, id || null, type, bytes, metaType, metaBytes)
    return configFor(thread, ns, checkpoint.id)
  }

  override async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string, taskPath = '') {
    const { thread, ns, id } = location(config)
    if (!id) throw new Error('缺少 checkpoint_id')
    const records = await Promise.all(writes.map(async ([channel, value], index) => {
      const idx = Object.hasOwn(WRITES_IDX_MAP, channel) ? WRITES_IDX_MAP[channel]! : index
      const [type, bytes] = await this.serde.dumpsTyped(value)
      return { channel, idx, type, bytes }
    }))
    // Negative slots (interrupt/resume/error) are replaceable. Normal task
    // outputs are write-once, even when the same task is replayed.
    const statement = this.db.prepare(`INSERT INTO lg_writes
      (id, created_at, updated_at, thread_id, namespace, checkpoint_id, task_id, task_path, idx, channel, value_type, value)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id, namespace, checkpoint_id, task_id, idx) DO UPDATE SET
        updated_at = excluded.updated_at, revision = revision + 1, task_path = excluded.task_path,
        channel = excluded.channel, value_type = excluded.value_type, value = excluded.value WHERE excluded.idx < 0`)
    const now = Date.now()
    transaction(this.db, () => {
      for (const { channel, idx, type, bytes } of records) {
        statement.run(uuidv7(), now, now, thread, ns, id, taskId, taskPath, idx, channel, type, bytes)
      }
    })
  }

  clearThread(threadId: string) {
    this.db.prepare('DELETE FROM lg_writes WHERE thread_id = ?').run(threadId)
    this.db.prepare('DELETE FROM lg_checkpoints WHERE thread_id = ?').run(threadId)
  }

  override async deleteThread(threadId: string) {
    transaction(this.db, () => this.clearThread(threadId))
  }
}
