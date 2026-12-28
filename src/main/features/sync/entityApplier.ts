import { generateNKeysBetween } from 'fractional-indexing'
import { z } from 'zod'
import { extractNodeText, richBlockDocSchema } from '../../../shared/contracts/editor'
import { sha256HexSchema, type ConflictResolutionStrategy, type SyncConflictItem,
  type SyncConflictRecord, type SyncMutation, type SyncRemoteChange } from '../../../shared/contracts/sync'
import { uuidv7 } from '../../../shared/ids'
import { localDateKey, parseLine } from '../../../shared/text'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import { AssetService, resolveAssetFilePath } from '../editor/assetService'
import { pageLookup, syncDocumentLinks } from '../knowledge/linkRepo'
import type { CloudClient } from './cloudClient'
import { entities, EntityCollector, entityHash, mapAssetRefs, topologicalOrder } from './entityCollector'
import { entityKey, type SyncMetaStore } from './syncMetaStore'

type Payload = SyncMutation['payload']
export type PullSummary = { changedDocIds: string[]; changedEntities: number }
const assetInfo = z.object({
  id: z.uuidv7(), sha256: sha256HexSchema, filename: z.string(), mimeType: z.string()
})
const imageExtensions: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/avif': 'avif', 'image/bmp': 'bmp', 'application/pdf': 'pdf'
}

/** Resolve only referenced blobs. No network operation ever holds the vault write lock. */
export async function downloadAssets(vault: VaultManager, meta: SyncMetaStore, client: CloudClient,
  changes: SyncRemoteChange[], checkActive: () => void, repair = false) {
  const repairedDocuments = new Set<string>()
  const refs = new Set<string>()
  const info = new Map<string, z.infer<typeof assetInfo>>()
  for (const { payload } of changes) {
    mapAssetRefs(payload, ref => {
      if (sha256HexSchema.safeParse(ref).success) refs.add(ref)
      return ref
    })
    for (const asset of z.array(assetInfo).parse(payload.assets ?? [])) info.set(asset.sha256, asset)
  }
  if (!refs.size && !repair) return repairedDocuments
  const service = new AssetService(vault)
  const existing = new Map(service.list().map(row => [row.sha256, row]))
  // Startup and explicit Sync Now also repair a missing file even if the
  // referencing document predates our cursor. Leave unreferenced assets alone.
  if (repair && existing.size) {
    const confirmed = meta.confirmedAssets()
    const missing = new Map<string, string>()
    for (const item of existing.values()) {
      if (confirmed.has(item.sha256) && !resolveAssetFilePath(vault, item.id)) missing.set(item.id, item.sha256)
    }
    if (missing.size) {
      const documents = vault.db.all<{ id: string; content_json: string; cover: string | null }>(
        `SELECT id,content_json,cover FROM documents WHERE deleted_at IS NULL
          AND (cover IS NOT NULL OR instr(content_json,'hjm-asset://'))`)
      for (const doc of documents) {
        mapAssetRefs(doc, ref => {
          const hash = missing.get(ref)
          if (hash) {
            refs.add(hash)
            repairedDocuments.add(doc.id)
          }
          return ref
        })
      }
      const nodes = vault.db.all<{ data_json: string }>(
        "SELECT data_json FROM canvas_nodes WHERE kind='image' AND deleted_at IS NULL")
      for (const node of nodes) {
        mapAssetRefs(node, ref => {
          const hash = missing.get(ref)
          if (hash) refs.add(hash)
          return ref
        })
      }
    }
  }
  for (const hash of refs) {
    const current = existing.get(hash)
    if (!current || !resolveAssetFilePath(vault, current.id)) {
      const { data, mimeType } = await client.downloadAsset(hash)
      checkActive()
      const ref = info.get(hash)
      const extension = mimeType && Object.hasOwn(imageExtensions, mimeType) ? imageExtensions[mimeType] : null
      const name = ref?.filename ?? current?.filename ?? hash + '.' + (extension ?? 'bin')
      const mime = ref?.mimeType ?? current?.mimeType ?? (extension && mimeType ? mimeType : 'application/octet-stream')
      // AssetService validates both MIME and filename, rejects symlinks and publishes atomically.
      service.save({ filename: name, mimeType: mime, base64Data: data.toString('base64') })
    }
    meta.confirmAsset(hash)
  }
  return repairedDocuments
}

const idList = z.array(z.uuidv7()).refine(ids => new Set(ids).size === ids.length)
const legacySchema = z.object({
  type: z.literal('doc'),
  content: z.array(z.object({ type: z.enum(['paragraph', 'heading']), text: z.string() }))
})

function rebuildBlocks(db: Connection, docId: string, payload: Payload, now: number) {
  const content: unknown = JSON.parse(z.string().parse(payload.content_json))
  const lines = z.string().parse(payload.plain_text).split('\n')
  const ids = idList.parse(payload.blockIds ?? [])
  const legacy = legacySchema.safeParse(content)
  const nodes = legacy.success ? legacy.data.content.map((node, index) => {
    const text = lines[index] ?? node.text
    return { id: ids[index] ?? uuidv7(), text, node: parseLine(text) }
  }) : (richBlockDocSchema.parse(content).content ?? []).map(node => ({
    id: z.uuidv7().parse(node.attrs?.blockId), text: extractNodeText(node), node
  }))
  const ranks = generateNKeysBetween(null, null, nodes.length)
  db.run(`UPDATE blocks SET deleted_at=?, updated_at=?, revision=revision+1
    WHERE doc_id=? AND deleted_at IS NULL AND id NOT IN (SELECT value FROM json_each(?))`,
  now, now, docId, JSON.stringify(nodes.map(node => node.id)))
  const write = db.prepare(`INSERT INTO blocks(id, doc_id, type, rank, content_json, plain_text, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
    parent_block_id=NULL, type=excluded.type, rank=excluded.rank, content_json=excluded.content_json,
    plain_text=excluded.plain_text, updated_at=excluded.updated_at, deleted_at=NULL, revision=blocks.revision+1
    WHERE blocks.doc_id=excluded.doc_id`)
  for (const [index, { id, node, text }] of nodes.entries()) {
    const result = write.run(id, docId, node.type, ranks[index]!, JSON.stringify(node), text, now, now)
    if (!result.changes) throw new Error('云端内容块已被其他文档占用')
  }
}

function indexDocument(db: Connection, change: SyncRemoteChange, payload: Payload) {
  const { entityId: id, updatedAt, deletedAt } = change
  const cycle = db.get(`WITH RECURSIVE parents(id) AS (
    SELECT parent_id FROM documents WHERE id=? UNION
    SELECT parent_id FROM documents JOIN parents ON documents.id=parents.id
  ) SELECT 1 FROM parents WHERE id=?`, id, id)
  if (cycle) throw new Error('文档不能移动到自身或其子页面')
  db.run('DELETE FROM document_tags WHERE doc_id=?', id)
  const tags = idList.parse(payload.tagIds ?? [])
  db.run('INSERT INTO document_tags(doc_id,tag_id) SELECT ?,value FROM json_each(?)', id, JSON.stringify(tags))
  rebuildBlocks(db, id, payload, updatedAt)
  for (const table of ['documents_fts_trigram', 'documents_fts_unicode']) {
    if (deletedAt === null) {
      db.run(`INSERT OR REPLACE INTO ${table}(rowid,doc_id,title,plain_text)
        SELECT search_rowid,id,title,plain_text FROM documents WHERE id=?`, id)
    } else db.run(`DELETE FROM ${table} WHERE rowid=(SELECT search_rowid FROM documents WHERE id=?)`, id)
  }
}

// Two independent creations have different IDs, so the server cannot see a
// collision on the local UNIQUE indexes. Keep both identities. Prefer the
// lower UUID on both peers, but never rename a dirty local owner.
function reserveUniqueKey(db: Connection, meta: SyncMetaStore, collector: EntityCollector,
  change: SyncRemoteChange, changedDocs: Set<string>) {
  const { entityType: type, entityId: id, payload } = change
  if (change.deletedAt !== null) return change
  let owner: { id: string } | undefined
  if (type === 'tag' && typeof payload.name === 'string') {
    owner = db.get('SELECT id FROM tags WHERE name=? AND id<>?', payload.name, id)
  } else if (type === 'document' && typeof payload.daily_key === 'string') {
    owner = db.get('SELECT id FROM documents WHERE daily_key=? AND deleted_at IS NULL AND id<>?', payload.daily_key, id)
  }
  if (!owner) return change
  const snapshot = meta.state(type, owner.id)
  const local = collector.read(type, owner.id)
  const moveOwner = owner.id > id && snapshot && local && entityHash(local.payload) === snapshot.syncedHash
  if (type === 'tag') {
    const stem = String(payload.name)
    let label: string
    let n = 2
    do {
      const suffix = '（' + n++ + '）'
      label = stem.slice(0, 100 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
    } while (db.get('SELECT 1 FROM tags WHERE name=?', label))
    if (!moveOwner) return { ...change, payload: { ...payload, name: label } }
    db.run('UPDATE tags SET name=? WHERE id=?', label, owner.id)
  } else {
    // Same rule as DocumentRepo.restore when the day has a replacement.
    if (!moveOwner) return { ...change, payload: { ...payload, kind: 'page', daily_key: null } }
    db.run("UPDATE documents SET kind='page', daily_key=NULL WHERE id=?", owner.id)
    changedDocs.add(owner.id)
  }
  // This is a local projection, not a user mutation to echo back.
  meta.acknowledge(type, owner.id, snapshot.syncedRevision, entityHash(collector.read(type, owner.id)!.payload))
  return change
}

function writeEntity(db: Connection, change: SyncRemoteChange, assets: Map<string, string>, localVaultId?: string) {
  const { entityId, entityType, updatedAt, deletedAt, revision } = change
  const id = z.uuidv7().parse(entityId)
  const { table, fields } = entities[entityType]
  const payload = mapAssetRefs(change.payload, ref => assets.get(ref) ?? ref)
  if (payload.id !== undefined && payload.id !== id) throw new Error('云端实体标识不匹配')
  const storedId = entityType === 'vault_settings' && localVaultId ? localVaultId : id
  const createdAt = z.int().nonnegative().parse(payload.created_at ?? updatedAt)
  const columns = Object.keys(fields)
  const values = Object.values(fields).map((field, index) => field.parse(payload[columns[index]!]))
  const names = ['id', 'created_at', 'updated_at', 'deleted_at', 'revision', ...columns]
  const args = [storedId, createdAt, updatedAt, deletedAt, revision, ...values]
  const placeholders = args.map(() => '?')
  const updates = names.slice(1).map(column => column + '=excluded.' + column)
  if (entityType === 'document') {
    names.push('search_rowid')
    placeholders.push('(SELECT coalesce(max(search_rowid),0)+1 FROM documents)')
  }
  db.run(`INSERT INTO ${table}(${names.join(',')}) VALUES(${placeholders.join(',')})
    ON CONFLICT(id) DO UPDATE SET ${updates.join(',')}`, ...args)
  if (entityType === 'document') indexDocument(db, change, payload)
}

const fieldNames: Record<string, string> = {
  title: '标题', name: '名称', type: '类型', description: '说明', color: '颜色', label: '连线文字',
  settings_json: '偏好', config_json: '配置', values_json: '单元格', viewport_json: '视口',
  data_json: '内容', style_json: '样式', icon: '图标', width: '宽度', height: '高度',
  x: '横坐标', y: '纵坐标', kind: '类型', z_index: '图层', rank: '顺序', text: '文字', options: '选项',
  fontFamily: '字体', fontSize: '字号', lineHeight: '行距', fullWidth: '全宽', theme: '主题',
  sidebarOpen: '侧栏', inspectorOpen: '检查器', sidebarWidth: '侧栏宽度', parent_id: '上级页面',
  source_node_id: '起点', target_node_id: '终点', ref_doc_id: '引用文档', ref_block_id: '引用块'
}

function describe(lines: string[], label: string, value: unknown) {
  if (value && typeof value === 'object') {
    for (const [field, item] of Object.entries(value)) {
      const name = Array.isArray(value) ? String(Number(field) + 1) : fieldNames[field] ?? field
      describe(lines, label + ' · ' + name, item)
    }
  } else {
    const text = value === true ? '是' : value === false ? '否' : value ?? '无'
    lines.push(label + '　' + String(text))
  }
}

function preview(payload: Payload, other?: Payload, db?: Connection) {
  const lines: string[] = []
  if (payload.deleted_at != null) lines.push('已移入回收站')
  if (typeof payload.plain_text === 'string') {
    lines.push(String(payload.title || '未命名文档'), payload.plain_text)
    if (other) {
      const property = (key: string, label: string, value: unknown) => {
        if (JSON.stringify(payload[key]) !== JSON.stringify(other[key])) describe(lines, label, value)
      }
      const tags = idList.safeParse(payload.tagIds).data ?? []
      const names = tags.map(id => db?.get<{ name: string }>('SELECT name FROM tags WHERE id=?', id)?.name ?? id)
      const attachments = z.array(assetInfo).safeParse(payload.assets).data ?? []
      property('tagIds', '标签', names.join('、') || '无')
      property('cover', '封面', attachments.find(asset => String(payload.cover).includes(asset.sha256))?.filename ?? payload.cover)
      property('font_family', '字体', payload.font_family ?? '默认')
      property('full_width', '全宽', payload.full_width == null ? '默认' : !!payload.full_width)
      property('is_pinned', '置顶', !!payload.is_pinned)
      property('is_favorite', '收藏', !!payload.is_favorite)
      property('parent_id', '上级页面', typeof payload.parent_id === 'string'
        ? db?.get<{ title: string }>('SELECT title FROM documents WHERE id=?', payload.parent_id)?.title ?? payload.parent_id
        : '根目录')
      if (attachments.length) lines.push('附件　' + attachments.map(asset => asset.filename).join('、'))
    }
  } else {
    for (const [field, label] of Object.entries(fieldNames)) {
      const value = payload[field]
      if (value == null) continue
      if (field.endsWith('_json') && typeof value === 'string') {
        const data: unknown = JSON.parse(value)
        if (field === 'values_json' && db && data && typeof data === 'object') {
          for (const [id, item] of Object.entries(data)) {
            const column = db.get<{ name: string }>('SELECT name FROM database_properties WHERE id=?', id)
            describe(lines, column?.name ?? label, item)
          }
        } else describe(lines, label, data)
      } else describe(lines, label, value)
    }
  }
  return lines.join('\n')
}

export function saveConflict(db: Connection, meta: SyncMetaStore, item: SyncConflictItem, now: number) {
  const { entityType, entityId, remoteRevision, remotePayload, localPayload } = item
  if (entityHash(remotePayload) === entityHash(localPayload)) {
    meta.acknowledge(entityType, entityId, remoteRevision, entityHash(localPayload))
    meta.removeConflict(entityType, entityId)
    return
  }
  meta.saveConflict({
    ...item, id: uuidv7(), detectedAt: now, localPreviewText: preview(localPayload, remotePayload, db),
    remotePreviewText: preview(remotePayload, localPayload, db)
  })
}

export function remoteOf(record: SyncConflictRecord): SyncRemoteChange {
  return {
    entityType: record.entityType, entityId: record.entityId, syncSeq: 0, revision: record.remoteRevision,
    updatedAt: record.remoteUpdatedAt, deletedAt: z.int().nonnegative().nullable().parse(record.remotePayload.deleted_at ?? null),
    payload: record.remotePayload
  }
}

function cloneLocal(vault: VaultManager, local: SyncMutation, now: number) {
  const { documents, db } = vault
  const stamp = new Date(now)
  const suffix = '（冲突副本 ' + localDateKey(stamp) + ' ' + stamp.toTimeString().slice(0, 5) + '）'
  const name = String(local.payload.title || local.payload.name || '未命名文档')
  const title = name.slice(0, 1024 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix
  if (local.entityType !== 'document') {
    // Preserve structured records as a standalone document, never duplicate
    // unique keys like database_rows.doc_id or vault_settings.id.
    return documents.create({ title, plainText: preview(local.payload) + '\n\n' + JSON.stringify(local.payload) }).id
  }
  // Duplicate rekeys nested blocks, retains formatting/tags and clears daily
  // uniqueness. A trashed source is made readable only inside this transaction.
  if (local.deletedAt !== null) db.run('UPDATE documents SET deleted_at=NULL,daily_key=NULL WHERE id=?', local.entityId)
  const copy = documents.duplicate(local.entityId, { recursive: false })
  return documents.update(copy.id, { title }).id
}

export class EntityApplier {
  private readonly cloudVaultId: string

  constructor(private readonly vault: VaultManager, private readonly meta: SyncMetaStore, cloudVaultId?: string) {
    this.cloudVaultId = cloudVaultId ?? vault.vaultId
  }

  apply(changes: SyncRemoteChange[], options: { cursor?: number; now?: number; force?: boolean } = {}): PullSummary {
    const { db } = this.vault
    const { cursor, force = false, now = Date.now() } = options
    if (!changes.length) {
      if (cursor !== undefined) this.meta.completePull(cursor, now)
      return { changedDocIds: [], changedEntities: 0 }
    }
    const latest = new Map<string, SyncRemoteChange>()
    for (const change of changes) {
      const key = entityKey(change.entityType, change.entityId)
      if ((latest.get(key)?.syncSeq ?? -1) <= change.syncSeq) latest.set(key, change)
    }
    const ordered = topologicalOrder([...latest.values()])
    const assets = new Map(new AssetService(this.vault).list().map(asset => [asset.sha256, asset.id]))
    const collector = new EntityCollector(this.vault, this.meta, this.cloudVaultId)
    // Commit vault.db first. A failed vault transaction rolls back the sidecar
    // too. A crash before the outer commit leaves a replayable old cursor.
    return this.meta.transaction(() => db.transaction(() => {
      const changedDocIds = new Set<string>()
      let changedEntities = 0
      for (const change of ordered) {
        const { entityType: type, entityId: id, revision, payload } = change
        if (type === 'vault_settings' && id !== this.cloudVaultId && id !== this.vault.vaultId) {
          throw new Error('知识库配置标识不匹配')
        }
        const synced = this.meta.state(type, id)
        if (!force && synced && revision <= synced.syncedRevision) continue
        const local = collector.read(type, id)
        // Re-read after the last network await. A write made while pull was
        // in flight must be protected, even for a join-table-only change.
        const freshDefaultSettings = type === 'vault_settings' && !synced && local && local.clientRevision === 1
        if (!force && !freshDefaultSettings && local && entityHash(local.payload) !== synced?.syncedHash) {
          if (entityHash(payload) === synced?.syncedHash) {
            this.meta.acknowledge(type, id, revision, synced.syncedHash)
          } else {
            saveConflict(db, this.meta, {
              entityType: type, entityId: id, title: String(local.payload.title || local.payload.name || '未命名内容'),
              baseRevision: local.baseRevision, localRevision: local.clientRevision, remoteRevision: revision,
              localUpdatedAt: local.updatedAt, remoteUpdatedAt: change.updatedAt,
              localPayload: local.payload, remotePayload: payload
            }, now)
          }
          continue
        }
        const projected = reserveUniqueKey(db, this.meta, collector, change, changedDocIds)
        writeEntity(db, projected, assets, this.vault.vaultId)
        if (type === 'document') changedDocIds.add(id)
        changedEntities++
        this.meta.removeConflict(type, id)
        this.meta.acknowledge(type, id, revision, entityHash(collector.read(type, id)!.payload))
      }
      if (changedDocIds.size) {
        // Resolve links only after all targets and block owners exist, including
        // references from earlier pulls which did not have a target then.
        const lookup = pageLookup(db.all<{ id: string; title: string }>(
          'SELECT id,title FROM documents WHERE deleted_at IS NULL ORDER BY id'))
        // Include legacy snake_case and mixed-case atoms accepted by richTextRuns.
        const sources = db.all<{ id: string }>(`SELECT id FROM documents WHERE deleted_at IS NULL AND (
          instr(plain_text,'[[') OR instr(plain_text,'((') OR content_json LIKE '%"wiki%' OR
          content_json LIKE '%"blockRef%' OR content_json LIKE '%"block_ref%' OR
          content_json LIKE '%"transclusion%' OR content_json LIKE '%embed%')`)
        const ids = new Set(changedDocIds)
        for (const row of sources) ids.add(row.id)
        for (const id of ids) syncDocumentLinks(db, id, lookup)
      }
      if (cursor !== undefined) this.meta.completePull(cursor, now)
      return { changedDocIds: [...changedDocIds], changedEntities }
    }))
  }

  resolve(record: SyncConflictRecord, strategy: ConflictResolutionStrategy, now = Date.now()): PullSummary {
    const { db } = this.vault
    const { entityId: id, entityType: type, remoteRevision, remotePayload } = record
    const storedId = type === 'vault_settings' ? this.vault.vaultId : id
    return this.meta.transaction(() => db.transaction(() => {
      const current = new EntityCollector(this.vault, this.meta, this.cloudVaultId).read(type, id)
      if (!current) throw new Error('本机记录已不存在，请重新同步')
      if (strategy === 'keep_local') {
        db.run(`UPDATE ${entities[type].table} SET revision=max(revision,?)+1,updated_at=? WHERE id=?`,
          remoteRevision, now, storedId)
        this.meta.acknowledge(type, id, remoteRevision, entityHash(remotePayload))
        this.meta.removeConflict(type, id)
        return { changedDocIds: type === 'document' ? [id] : [], changedEntities: 1 }
      }
      if (strategy === 'use_remote' && entityHash(current.payload) !== entityHash(record.localPayload)) {
        throw new Error('本机内容刚刚发生变化，请重新比对后再采用云端版本')
      }
      const copyId = strategy === 'keep_both' ? cloneLocal(this.vault, current, now) : null
      const result = this.apply([remoteOf(record)], { force: true, now })
      if (copyId) {
        result.changedDocIds.push(copyId)
        result.changedEntities++
      }
      return result
    }))
  }
}
