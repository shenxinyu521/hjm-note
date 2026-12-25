import {
  cellValuesSchema, createDatabaseSchema, createPropertySchema, createRowSchema, createViewSchema, moveRowSchema,
  updateDatabaseSchema, updatePropertySchema, updateRowSchema, updateViewSchema,
  type CreateDatabaseInput, type CreatePropertyInput, type CreateRowInput, type CreateViewInput,
  type DatabaseProperty, type MoveRowInput, type UpdateDatabaseInput, type UpdatePropertyInput,
  type UpdateRowInput, type UpdateViewInput
} from '../../../shared/contracts/database'
import { isChoice, parseFormula, propertyReferences, renamePropertyReferences } from '../../../shared/formula'
import { rankForMove, retainedOptions, withoutProperty } from '../../../shared/formula/mutations'
import { uuidv7 } from '../../../shared/ids'
import type { Connection } from '../../db/connection'
import type { VaultManager } from '../../vault/vaultManager'
import {
  listDatabases, nextRank, properties, readDetail, requireDatabase, requireProperty, requireRow, requireView, views
} from './queries'
import { seedShowcase } from './showcase'
import { createRowDocument, validateTemplate } from './rowTemplate'
import { normalizeValues, validateProperty, validateView } from './validation'

const ok = { ok: true } as const

type DatabaseSession = Pick<VaultManager, 'db' | 'documents'>

function checkParent(db: Connection, docId?: string | null) {
  if (docId != null && !db.get(`SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL
    AND kind IN ('page','daily','folder')`, docId)) {
    throw new Error('上级目录不存在或已移入回收站')
  }
}

export class DatabaseRepo {
  constructor(private readonly manager: DatabaseSession) {}

  // Resolve on every operation: IPC handlers outlive a vault switch.
  private get db() { return this.manager.db }

  list() { return listDatabases(this.db) }
  get(id: string) { return readDetail(this.db, id) }

  create(input: CreateDatabaseInput) {
    return this.db.transaction(() => {
      const { id = uuidv7(), title, icon, description, docId } = createDatabaseSchema.parse(input)
      checkParent(this.db, docId)
      const now = Date.now()
      this.db.run(`INSERT INTO databases(id, title, icon, description, doc_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, id, title, icon ?? null, description ?? null, docId ?? null, now, now)
      this.addProperty(id, { type: 'title', name: '标题' })
      this.addView(id, { type: 'table', name: '表格' })
      return this.get(id)!
    })
  }

  update(id: string, input: UpdateDatabaseInput) {
    return this.db.transaction(() => {
      const current = requireDatabase(this.db, id)
      const patch = updateDatabaseSchema.parse(input)
      if (patch.docId !== undefined) checkParent(this.db, patch.docId)
      this.db.run(`UPDATE databases SET title=?, icon=?, description=?, doc_id=?, updated_at=?,
        revision=revision+1 WHERE id=?`, patch.title ?? current.title,
        patch.icon === undefined ? current.icon : patch.icon,
        patch.description === undefined ? current.description : patch.description,
        patch.docId === undefined ? current.docId : patch.docId, Date.now(), id)
      return this.get(id)!
    })
  }

  delete(id: string) {
    return this.db.transaction(() => {
      requireDatabase(this.db, id)
      const rows = this.db.all<{ docId: string }>(`SELECT r.doc_id AS docId FROM database_rows r
        JOIN documents d ON d.id=r.doc_id WHERE r.database_id=? AND r.deleted_at IS NULL
        AND d.deleted_at IS NULL`, id)
      for (const row of rows) {
        // A nested document may already have been trashed with its parent in this batch.
        if (this.db.get('SELECT 1 FROM documents WHERE id=? AND deleted_at IS NULL', row.docId)) {
          this.manager.documents.softDelete(row.docId)
        }
      }
      const now = Date.now()
      for (const table of ['database_views', 'database_properties', 'database_rows']) {
        this.db.run(`UPDATE ${table} SET deleted_at=?, updated_at=?, revision=revision+1
          WHERE database_id=? AND deleted_at IS NULL`, now, now, id)
      }
      this.db.run('UPDATE databases SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=?', now, now, id)
      return ok
    })
  }

  addProperty(databaseId: string, input: CreatePropertyInput) {
    return this.db.transaction(() => {
      requireDatabase(this.db, databaseId)
      const { id = uuidv7(), type, name, config = {} } = createPropertySchema.parse(input)
      const all = properties(this.db, databaseId)
      if (type === 'title' && all.some(p => p.type === 'title')) throw new Error('每个数据库只能有一个标题')
      if (all.some(p => p.name === name)) throw new Error('属性名称已存在')
      validateProperty(this.db, databaseId, type, config)
      const now = Date.now()
      this.db.run(`INSERT INTO database_properties(id, database_id, name, type, config_json, rank, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, databaseId, name, type, JSON.stringify(config),
        nextRank(this.db, 'database_properties', databaseId), now, now)
      return requireProperty(this.db, id)
    })
  }

  private checkDependencies(field: DatabaseProperty) {
    const rollup = this.db.get<{ name: string }>(`SELECT name FROM database_properties
      WHERE type='rollup' AND deleted_at IS NULL AND id<>? AND
      (json_extract(config_json,'$.relationPropertyId')=? OR json_extract(config_json,'$.targetPropertyId')=?)`,
      field.id, field.id, field.id)
    if (rollup) throw new Error(`请先修改引用此属性的汇总“${rollup.name}”`)
    for (const other of properties(this.db, field.databaseId)) {
      if (other.id === field.id || other.type !== 'formula') continue
      if (propertyReferences(parseFormula(other.config.expression!)).some(ref => ref.name === field.name)) {
        throw new Error(`请先修改引用此属性的公式“${other.name}”`)
      }
    }
  }

  private removeFromViews(field: DatabaseProperty) {
    for (const view of views(this.db, field.databaseId)) {
      const config = withoutProperty(view.config, field.id)
      if (JSON.stringify(config) !== JSON.stringify(view.config)) this.updateView(view.id, { config })
    }
  }

  updateProperty(id: string, input: UpdatePropertyInput) {
    return this.db.transaction(() => {
      const field = requireProperty(this.db, id)
      const { databaseId } = field
      const { name = field.name, type = field.type, config = type === field.type ? field.config : {} } =
        updatePropertySchema.parse(input)
      const all = properties(this.db, databaseId)
      if (all.some(p => p.name === name && p.id !== id)) throw new Error('属性名称已存在')
      if (type !== field.type || (type === 'relation' && field.config.targetDatabaseId !== config.targetDatabaseId)) {
        if (type === 'title' || field.type === 'title') throw new Error('不能更改标题类型')
        this.checkDependencies(field)
        if (this.db.get(`SELECT 1 FROM database_rows WHERE database_id=? AND deleted_at IS NULL
          AND json_extract(values_json, ?) IS NOT NULL AND json_extract(values_json, ?) NOT IN ('', '[]')`,
          databaseId, `$."${id}"`, `$."${id}"`)) throw new Error('请先清空该列，再更改类型或关联数据库')
        this.removeFromViews(field)
      }
      validateProperty(this.db, databaseId, type, config)
      const now = Date.now()
      if (name !== field.name) {
        for (const other of all) {
          if (other.type !== 'formula' || other.id === id) continue
          const expression = renamePropertyReferences(other.config.expression!, field.name, name)
          if (expression === other.config.expression) continue
          const updated = updatePropertySchema.parse({ config: { ...other.config, expression } })
          this.db.run(`UPDATE database_properties SET config_json=?, updated_at=?, revision=revision+1
            WHERE id=?`, JSON.stringify(updated.config), now, other.id)
        }
      }
      if (isChoice(field) && field.config.options?.some(old => !config.options?.some(o => o.id === old.id))) {
        const rows = this.db.all<{ id: string; json: string }>(`SELECT id, values_json AS json FROM database_rows
          WHERE database_id=? AND deleted_at IS NULL AND json_extract(values_json, ?) IS NOT NULL`,
          databaseId, `$."${id}"`)
        for (const row of rows) {
          const values = cellValuesSchema.parse(JSON.parse(row.json))
          const next = retainedOptions({ ...field, config }, values[id]!)
          if (JSON.stringify(next) === JSON.stringify(values[id])) continue
          values[id] = next
          this.db.run(`UPDATE database_rows SET values_json=?, updated_at=?, revision=revision+1
            WHERE id=?`, JSON.stringify(values), now, row.id)
        }
      }
      this.db.run(`UPDATE database_properties SET name=?, type=?, config_json=?, updated_at=?, revision=revision+1
        WHERE id=?`, name, type, JSON.stringify(config), now, id)
      return requireProperty(this.db, id)
    })
  }

  deleteProperty(id: string) {
    return this.db.transaction(() => {
      const field = requireProperty(this.db, id)
      if (field.type === 'title') throw new Error('标题属性不能删除')
      this.checkDependencies(field)
      this.removeFromViews(field)
      const now = Date.now()
      this.db.run(`UPDATE database_properties SET deleted_at=?, updated_at=?, revision=revision+1 WHERE id=?`, now, now, id)
      this.db.run(`UPDATE database_rows SET values_json=json_remove(values_json, ?), updated_at=?, revision=revision+1
        WHERE database_id=? AND deleted_at IS NULL AND json_type(values_json, ?) IS NOT NULL`,
        `$."${id}"`, now, field.databaseId, `$."${id}"`)
      return ok
    })
  }

  addView(databaseId: string, input: CreateViewInput) {
    return this.db.transaction(() => {
      requireDatabase(this.db, databaseId)
      const { id = uuidv7(), name, type, config = {} } = createViewSchema.parse(input)
      validateView(properties(this.db, databaseId), type, config)
      validateTemplate(this.db, config.rowTemplateDocId)
      const now = Date.now()
      this.db.run(`INSERT INTO database_views (id, database_id, name, type, config_json, rank, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, databaseId, name, type, JSON.stringify(config),
        nextRank(this.db, 'database_views', databaseId), now, now)
      return requireView(this.db, id)
    })
  }

  updateView(id: string, input: UpdateViewInput) {
    return this.db.transaction(() => {
      const current = requireView(this.db, id)
      const { name = current.name, type = current.type, config = current.config } = updateViewSchema.parse(input)
      validateView(properties(this.db, current.databaseId), type, config)
      if (config.rowTemplateDocId !== current.config.rowTemplateDocId) validateTemplate(this.db, config.rowTemplateDocId)
      this.db.run(`UPDATE database_views SET name=?,type=?,config_json=?,updated_at=?,revision=revision+1
        WHERE id=?`, name, type, JSON.stringify(config), Date.now(), id)
      return requireView(this.db, id)
    })
  }

  deleteView(id: string) {
    return this.db.transaction(() => {
      const view = requireView(this.db, id)
      if (views(this.db, view.databaseId).length === 1) throw new Error('请至少保留一个视图')
      const now = Date.now()
      this.db.run('UPDATE database_views SET deleted_at=?,updated_at=?,revision=revision+1 WHERE id=?', now, now, id)
      return ok
    })
  }

  createRow(databaseId: string, input: CreateRowInput = {}) {
    return this.db.transaction(() => {
      requireDatabase(this.db, databaseId)
      const data = createRowSchema.parse(input)
      const { title, values } = normalizeValues(this.db, properties(this.db, databaseId), data.values)
      const docId = createRowDocument(this.manager, databaseId, { id: data.docId, kind: 'database_row',
        title: data.title ?? title, icon: data.icon, plainText: data.plainText })
      const id = data.id ?? uuidv7()
      const now = Date.now()
      this.db.run(`INSERT INTO database_rows(id, database_id, doc_id, rank, values_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, id, databaseId, docId, nextRank(this.db, 'database_rows', databaseId),
        JSON.stringify(values), now, now)
      return requireRow(this.db, id)
    })
  }

  updateRow(id: string, input: UpdateRowInput) {
    return this.db.transaction(() => {
      const row = requireRow(this.db, id)
      const data = updateRowSchema.parse(input)
      const normalized = normalizeValues(this.db, properties(this.db, row.databaseId), data.values)
      const title = data.title ?? normalized.title
      if (title !== undefined || data.icon !== undefined || data.plainText !== undefined) {
        this.manager.documents.update(row.docId, { title, icon: data.icon, plainText: data.plainText })
      }
      this.db.run('UPDATE database_rows SET values_json=?,updated_at=?,revision=revision+1 WHERE id=?',
        JSON.stringify({ ...row.values, ...normalized.values }), Date.now(), id)
      return requireRow(this.db, id)
    })
  }

  moveRow(id: string, input: MoveRowInput) {
    return this.db.transaction(() => {
      const row = requireRow(this.db, id)
      const move = moveRowSchema.parse(input)
      const rows = this.db.all<{ id: string; rank: string }>(`SELECT id, rank FROM database_rows
        WHERE database_id=? AND deleted_at IS NULL ORDER BY rank`, row.databaseId)
      const rank = rankForMove(rows, id, move)
      if (move.groupPropertyId && move.groupValue !== undefined) {
        const field = requireProperty(this.db, move.groupPropertyId)
        if (field.databaseId !== row.databaseId || !['select', 'status', 'date'].includes(field.type)) {
          throw new Error('无效的分组属性')
        }
        const { values } = normalizeValues(this.db, [field], { [field.id]: move.groupValue })
        Object.assign(row.values, values)
      }
      this.db.run('UPDATE database_rows SET rank=?,values_json=?,updated_at=?,revision=revision+1 WHERE id=?',
        rank, JSON.stringify(row.values), Date.now(), id)
      return requireRow(this.db, id)
    })
  }

  deleteRow(id: string) {
    return this.db.transaction(() => {
      const row = requireRow(this.db, id)
      return this.manager.documents.softDelete(row.docId)
    })
  }
}

export function ensureShowcaseDatabase(manager: DatabaseSession) {
  return manager.db.transaction(() => {
    const repo = new DatabaseRepo(manager)
    const existing = repo.list()[0]
    if (existing) return repo.get(existing.id)
    // An intentionally emptied vault should stay empty.
    if (manager.db.get('SELECT 1 FROM databases LIMIT 1')) return null
    return seedShowcase(repo)
  })
}
