import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { canvasAnchorSchema, canvasEdgeStyleSchema, canvasNodeDataSchema, canvasNodeKindSchema,
  canvasViewportSchema } from '../../../shared/contracts/canvas'
import { cellValuesSchema, databaseViewTypeSchema, propertyConfigSchema, propertyTypeSchema,
  viewConfigSchema } from '../../../shared/contracts/database'
import type { AssetRecord } from '../../../shared/contracts/editor'
import type { SyncEntityType, SyncMutation } from '../../../shared/contracts/sync'
import { documentKinds, fontFamilies } from '../../../shared/types'
import { settingsSchema } from '../../../shared/validation'
import type { VaultManager } from '../../vault/vaultManager'
import { AssetService, resolveAssetFilePath } from '../editor/assetService'
import { sha256, type CloudClient } from './cloudClient'
import { entityKey, type SyncMetaStore } from './syncMetaStore'

const id = z.uuidv7()
const text = z.string().refine(value => !value.includes('\0'))
const flag = z.int().min(0).max(1)
const rank = text.min(1)
const json = (schema: z.ZodType) => text.refine(value => {
  try { return schema.safeParse(JSON.parse(value)).success } catch { return false }
})
const lineStyle = canvasEdgeStyleSchema.extend({
  sourceAnchor: canvasAnchorSchema.optional(), targetAnchor: canvasAnchorSchema.optional()
})

// Both directions use this closed projection. Local rowids, filesystem paths
// and columns added by later migrations must never travel implicitly.
export const entities = {
  tag: { table: 'tags', fields: { name: text.min(1), color: text.nullable() } },
  document: { table: 'documents', fields: {
    parent_id: id.nullable(), kind: z.enum(documentKinds), daily_key: z.iso.date().nullable(),
    title: text, icon: text.nullable(), cover: text.nullable(), rank, font_family: z.enum(fontFamilies).nullable(),
    full_width: flag.nullable(), is_favorite: flag, is_pinned: flag, word_count: z.int().nonnegative(),
    plain_text: text, content_json: text, trash_batch: id.nullable()
  } },
  database: { table: 'databases', fields: {
    doc_id: id.nullable(), title: text, icon: text.nullable(), description: text.nullable()
  } },
  database_property: { table: 'database_properties', fields: {
    database_id: id, name: text, type: propertyTypeSchema, config_json: json(propertyConfigSchema), rank
  } },
  database_view: { table: 'database_views', fields: {
    database_id: id, name: text, type: databaseViewTypeSchema, config_json: json(viewConfigSchema), rank
  } },
  database_row: { table: 'database_rows', fields: {
    database_id: id, doc_id: id, rank, values_json: json(cellValuesSchema)
  } },
  canvas: { table: 'canvases', fields: {
    parent_id: id.nullable(), title: text, icon: text.nullable(), viewport_json: json(canvasViewportSchema.partial())
  } },
  canvas_node: { table: 'canvas_nodes', fields: {
    canvas_id: id, kind: canvasNodeKindSchema, x: z.number(), y: z.number(), width: z.number().positive(),
    height: z.number().positive(), z_index: z.int(), ref_doc_id: id.nullable(), ref_block_id: id.nullable(),
    data_json: json(canvasNodeDataSchema)
  } },
  canvas_edge: { table: 'canvas_edges', fields: {
    canvas_id: id, source_node_id: id, target_node_id: id, label: text.nullable(), style_json: json(lineStyle)
  } },
  vault_settings: { table: 'vault_settings', fields: {
    settings_json: json(settingsSchema.partial()), seeded: z.int().nonnegative()
  } }
} satisfies Record<SyncEntityType, { table: string; fields: Record<string, z.ZodType> }>

const order = Object.keys(entities) as SyncEntityType[]
type Entity = Pick<SyncMutation, 'entityType' | 'entityId' | 'payload'>

export function topologicalOrder<T extends Entity>(items: T[]): T[] {
  const result: T[] = []
  for (const type of order) {
    const group = items.filter(item => item.entityType === type)
    // Release unique names / daily keys before inserting their replacements.
    if (type === 'tag' || type === 'document') {
      group.sort((a, b) => Number(b.payload.deleted_at != null) - Number(a.payload.deleted_at != null))
    }
    if (type !== 'document') {
      for (const item of group) result.push(item)
      continue
    }
    const pending = new Map(group.map(item => [item.entityId, item]))
    for (const doc of group) {
      let next = pending.get(doc.entityId)
      const chain: T[] = []
      const seen = new Set<string>()
      while (next) {
        if (seen.has(next.entityId)) throw new Error('同步文档目录存在循环引用')
        seen.add(next.entityId)
        chain.push(next)
        const parent: unknown = next.payload.parent_id
        next = typeof parent === 'string' ? pending.get(parent) : undefined
      }
      for (const item of chain.reverse()) {
        pending.delete(item.entityId)
        result.push(item)
      }
    }
  }
  return result
}

// The editor addresses a local asset by UUID. Only its digest identifies it
// across devices (including when two users imported the same bytes separately).
const assetRef = /(hjm-asset:\/\/|asset:|"assetId"\s*:\s*")([a-f0-9]{64}|[a-f0-9-]{36})(?![a-f0-9-])/gi
export function mapAssetRefs(payload: SyncMutation['payload'], map: (key: string) => string) {
  const copy = { ...payload }
  for (const key of ['content_json', 'plain_text', 'cover', 'data_json', 'values_json']) {
    const value = payload[key]
    if (typeof value === 'string') {
      copy[key] = value.replace(assetRef, (_match, prefix: string, ref: string) => prefix + map(ref.toLowerCase()))
    }
  }
  return copy
}

export function entityHash(payload: SyncMutation['payload']) {
  // A server can assign a smaller version than a fast local editor. Neither
  // that counter nor a device's asset metadata is a content edit.
  const keys = Object.keys(payload).filter(key => !['assets', 'created_at', 'updated_at', 'revision'].includes(key))
  return sha256(JSON.stringify(keys.sort().map(key => [
    key, key === 'deleted_at' ? payload[key] != null : payload[key]
  ])))
}

// DocumentRepo removes tags on merge/delete. Represent a previously synced
// missing ID as a tombstone, freeing its UNIQUE name on the receiving device.
// The hash includes deletion status, not the time a scan noticed the removal.
function removedTag(id: string, baseRevision: number): SyncMutation {
  const now = Date.now()
  return {
    entityType: 'tag', entityId: id, baseRevision, clientRevision: baseRevision + 1,
    updatedAt: now, deletedAt: now,
    payload: { id, name: '已移除标签（' + id + '）', color: null, created_at: now, deleted_at: now }
  }
}

type Row = {
  id: string; revision: number; updated_at: number; deleted_at: number | null
  tags?: string; blocks?: string
} & Record<string, unknown>

function select(type: SyncEntityType) {
  const { fields, table } = entities[type]
  const extras = type === 'document' ? `,
    (SELECT json_group_array(tag_id ORDER BY tag_id) FROM document_tags WHERE doc_id=documents.id) AS tags,
    (SELECT json_group_array(id ORDER BY rank,id) FROM blocks WHERE doc_id=documents.id
      AND deleted_at IS NULL AND parent_block_id IS NULL) AS blocks` : ''
  return `SELECT id,revision,created_at,updated_at,deleted_at,${Object.keys(fields).join(',')}${extras} FROM ${table}`
}

export class EntityCollector {
  private readonly assets: Map<string, AssetRecord>
  private readonly cloudVaultId: string

  constructor(private readonly vault: VaultManager, private readonly meta: SyncMetaStore, cloudVaultId?: string) {
    this.assets = new Map(new AssetService(vault).list().map(asset => [asset.id, asset]))
    this.cloudVaultId = cloudVaultId ?? vault.vaultId
  }

  private localId(type: SyncEntityType, entityId: string) {
    return type === 'vault_settings' && entityId === this.cloudVaultId ? this.vault.vaultId : entityId
  }

  private remoteId(type: SyncEntityType, localId: string) {
    return type === 'vault_settings' && localId === this.vault.vaultId ? this.cloudVaultId : localId
  }

  private mutation(type: SyncEntityType, row: Row, baseRevision: number): SyncMutation {
    const { revision, updated_at, tags, blocks, ...fields } = row
    const entityId = this.remoteId(type, row.id)
    fields.id = entityId
    if (type === 'document') {
      fields.tagIds = JSON.parse(tags!)
      fields.blockIds = JSON.parse(blocks!)
    }
    const refs = new Map<string, Pick<AssetRecord, 'id' | 'sha256' | 'filename' | 'mimeType'>>()
    const payload = mapAssetRefs(fields, ref => {
      const asset = this.assets.get(ref)
      if (!asset) return ref
      const { id, sha256, filename, mimeType } = asset
      refs.set(sha256, { id, sha256, filename, mimeType })
      return sha256
    })
    if (refs.size) payload.assets = [...refs.values()]
    return {
      entityType: type, entityId, baseRevision, clientRevision: revision,
      updatedAt: updated_at, deletedAt: row.deleted_at, payload
    }
  }

  read(type: SyncEntityType, id: string) {
    const row = this.vault.db.get<Row>(select(type) + ' WHERE id=?', this.localId(type, id))
    const state = this.meta.state(type, id)
    if (row) return this.mutation(type, row, state?.syncedRevision ?? 0)
    return type === 'tag' && state ? removedTag(id, state.syncedRevision) : undefined
  }

  collect() {
    const states = this.meta.states()
    const blocked = this.meta.conflictKeys()
    const mutations: SyncMutation[] = []
    for (const type of order) {
      for (const row of this.vault.db.all<Row>(select(type))) {
        const entityId = this.remoteId(type, row.id)
        const key = entityKey(type, entityId)
        const state = states.get(key)
        states.delete(key)
        if (blocked.has(key)) continue
        const mutation = this.mutation(type, row, state?.syncedRevision ?? 0)
        // Tag merges can change the join table without touching documents.revision.
        if (state && state.syncedHash === entityHash(mutation.payload)) continue
        mutation.clientRevision = Math.max(mutation.clientRevision, mutation.baseRevision + 1)
        mutations.push(mutation)
      }
    }
    for (const [key, state] of states) {
      if (state.type !== 'tag' || blocked.has(key)) continue
      const removal = removedTag(state.id, state.syncedRevision)
      if (entityHash(removal.payload) !== state.syncedHash) mutations.push(removal)
    }
    const confirmed = this.meta.confirmedAssets()
    return {
      mutations: topologicalOrder(mutations),
      assets: [...this.assets.values()].filter(asset => !confirmed.has(asset.sha256))
    }
  }
}

export async function uploadAssets(vault: VaultManager, meta: SyncMetaStore, client: CloudClient,
  assets: AssetRecord[], checkActive: () => void) {
  for (let offset = 0; offset < assets.length; offset += 200) {
    const batch = new Map(assets.slice(offset, offset + 200).map(asset => [asset.sha256, asset]))
    const { missing, existing } = await client.checkAssets([...batch.keys()])
    checkActive()
    meta.transaction(() => existing.forEach(hash => meta.confirmAsset(hash)))
    for (const hash of missing) {
      const asset = batch.get(hash)!
      const file = resolveAssetFilePath(vault, asset.id)
      if (!file) throw new Error('找不到待上传的本地附件')
      const bytes = await readFile(file.filePath)
      checkActive()
      await client.uploadAsset(hash, bytes, asset.filename, asset.mimeType)
      checkActive()
      meta.confirmAsset(hash)
    }
  }
}
