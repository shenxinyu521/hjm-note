import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { uuidv7 } from '../../shared/ids'
import { defaultSettings, type AppSettings, type Vault, type VaultStatus } from '../../shared/types'
import { settingsSchema, vaultSchema } from '../../shared/validation'
import { Connection } from '../db/connection'
import { migrate } from '../db/migrations'
import { DocumentRepo } from '../db/repositories/documentRepo'
import { SearchRepo } from '../db/repositories/searchRepo'
import { seedStudio, seedVault } from './seed'

interface Session {
  vault: Vault
  db: Connection
  documents: DocumentRepo
  search: SearchRepo
}

// Keep the manifest portable. Only the local recent-vault list stores an absolute path.
const manifestSchema = vaultSchema.omit({ path: true })
const manifestPath = (root: string) => join(root, 'config.json')
const databasePath = (root: string) => join(root, '.hjmnote', 'vault.db')

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function readSettings({ vault, db }: Session): AppSettings {
  const row = db.get<{ json: string }>('SELECT settings_json AS json FROM vault_settings WHERE id=?', vault.id)
  if (!row) throw new Error('知识库配置与数据库不匹配')
  try {
    return { ...defaultSettings, ...settingsSchema.partial().parse(JSON.parse(row.json)) }
  } catch {
    throw new Error('知识库偏好设置无效，请检查数据库或从备份恢复')
  }
}

function writeJson(path: string, data: unknown) {
  const temporary = path + '.' + uuidv7() + '.tmp'
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  renameSync(temporary, path)
}

export class VaultManager {
  private readonly historyPath: string
  private recent: Vault[] = []
  private current?: Session

  constructor(userData: string, private readonly defaultDirectory: string) {
    mkdirSync(userData, { recursive: true })
    this.historyPath = join(userData, 'recent-vaults.json')
    if (existsSync(this.historyPath)) {
      try {
        this.recent = vaultSchema.array().parse(readJson(this.historyPath))
      } catch {
        // A corrupt history file must not prevent access to the vault itself.
        renameSync(this.historyPath, this.historyPath + '.' + uuidv7() + '.bak')
      }
    }
  }

  private get session() {
    if (!this.current) throw new Error('尚未打开知识库')
    return this.current
  }

  get db() { return this.session.db }
  get vaultRoot() { return this.session.vault.path }
  get vaultId() { return this.session.vault.id }
  get documents() { return this.session.documents }
  get search() { return this.session.search }

  initialize(override?: string): VaultStatus {
    const last = this.recent.find(item => existsSync(manifestPath(item.path)) && existsSync(databasePath(item.path)))
    const path = override ?? last?.path ?? this.defaultDirectory
    return existsSync(manifestPath(path))
      ? this.switchVault(path)
      : this.createVault(path, '我的知识库')
  }

  createVault(path: string, name?: string): VaultStatus {
    if (!isAbsolute(path)) throw new Error('请选择本地文件夹')
    mkdirSync(path, { recursive: true })
    const root = realpathSync(path)
    const metadata = join(root, '.hjmnote')
    if (existsSync(databasePath(root))) {
      throw new Error('此文件夹已有知识库，请选择「打开已有知识库」')
    }
    if (existsSync(manifestPath(root))) throw new Error('文件夹内已有 config.json，请选择其他文件夹')
    const now = Date.now()
    const vault = vaultSchema.parse({
      id: uuidv7(), name: name?.trim() || basename(root) || '我的知识库', path: root,
      revision: 1, createdAt: now, updatedAt: now, deletedAt: null
    })
    mkdirSync(join(root, 'assets'), { recursive: true })
    mkdirSync(metadata, { recursive: true })
    const manifest = JSON.stringify(manifestSchema.parse(vault), null, 2)
    writeFileSync(manifestPath(root), manifest + '\n', { flag: 'wx', mode: 0o600 })
    return this.activate(vault)
  }

  switchVault(path: string): VaultStatus {
    if (!isAbsolute(path) || !existsSync(manifestPath(path))) {
      throw new Error('没有找到知识库，请选择包含 .hjmnote 的文件夹')
    }
    const root = realpathSync(path)
    if (this.current?.vault.path === root) return this.getStatus()
    if (!existsSync(databasePath(root))) {
      throw new Error('此知识库缺少 vault.db，请检查文件夹或从备份恢复')
    }
    let config
    try {
      config = manifestSchema.parse(readJson(manifestPath(root)))
    } catch {
      throw new Error('知识库配置无效，请检查 config.json')
    }
    return this.activate({ ...config, path: root })
  }

  private activate(vault: Vault) {
    mkdirSync(join(vault.path, 'assets'), { recursive: true })
    const db = new Connection(databasePath(vault.path))
    try {
      migrate(db)
      const identity = db.get<{ id: string }>('SELECT id FROM vault_settings LIMIT 1')
      if (identity && identity.id !== vault.id) throw new Error('知识库配置与数据库不匹配')
      const next = { vault, db, documents: new DocumentRepo(db), search: new SearchRepo(db) }
      db.transaction(() => {
        seedVault(db, vault.id)
        readSettings(next)
        seedStudio(next, vault.id)
      })
      const recent = [vault, ...this.recent.filter(item => item.path !== vault.path)].slice(0, 10)
      const status = this.status(next, recent)
      // Never close the old database until the replacement has opened and passed its migrations.
      writeJson(this.historyPath, recent)
      this.current?.db.close()
      this.current = next
      this.recent = recent
      return status
    } catch (error) {
      db.close()
      throw error
    }
  }

  private status({ vault, db }: Session, recent: Vault[]): VaultStatus {
    const stats = db.get<VaultStatus['stats']>(`SELECT
      (SELECT count(*) FROM documents WHERE deleted_at IS NULL) AS documentCount,
      (SELECT count(*) FROM blocks b JOIN documents d ON d.id=b.doc_id
        WHERE d.deleted_at IS NULL AND b.deleted_at IS NULL) AS blockCount,
      (SELECT count(DISTINCT dt.tag_id) FROM document_tags dt JOIN documents d ON dt.doc_id=d.id
        WHERE d.deleted_at IS NULL) AS tagCount,
      (SELECT page_count * page_size FROM pragma_page_count, pragma_page_size) AS dbSizeBytes`)!
    return { activeVault: vault, recentVaults: recent, stats }
  }

  getStatus() { return this.status(this.session, this.recent) }

  getSettings(): AppSettings {
    return readSettings(this.session)
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const { vault, db } = this.session
    return db.transaction(() => {
      const settings = settingsSchema.parse({ ...this.getSettings(), ...patch })
      db.run(`UPDATE vault_settings SET settings_json=?, revision=revision+1, updated_at=? WHERE id=?`,
        JSON.stringify(settings), Date.now(), vault.id)
      return settings
    })
  }

  close() {
    this.current?.db.close()
    this.current = undefined
  }
}
