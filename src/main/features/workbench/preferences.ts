import {
  workbenchLayoutSchema, type WorkbenchPreferences, type WorkbenchPreferencesPatch
} from '../../../shared/contracts/workbench'
import type { VaultManager } from '../../vault/vaultManager'

interface PreferenceRow { layout: string | null; dailyTemplateId: string | null }

function readLayout(value: string | null) {
  if (!value) return null
  try {
    return workbenchLayoutSchema.parse(JSON.parse(value))
  } catch {
    // A stale or damaged split snapshot must not prevent opening the vault.
    return null
  }
}

function assertVault(manager: VaultManager, vaultId: string) {
  if (manager.vaultId !== vaultId) throw new Error('已切换知识库，请重新打开工作台')
}

export function getPreferences(manager: VaultManager, vaultId: string): WorkbenchPreferences {
  assertVault(manager, vaultId)
  const { db } = manager
  const row = db.get("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workbench_preferences'")
    ? db.get<PreferenceRow>(`SELECT p.layout_json AS layout, d.id AS dailyTemplateId
        FROM workbench_preferences p LEFT JOIN documents d ON d.id=p.daily_template_id
          AND d.deleted_at IS NULL AND d.kind='template'
        WHERE p.id=? AND p.deleted_at IS NULL`, vaultId)
    : undefined
  return { vaultId, layout: readLayout(row?.layout ?? null), dailyTemplateId: row?.dailyTemplateId ?? null }
}

export function updatePreferences(manager: VaultManager, patch: WorkbenchPreferencesPatch): WorkbenchPreferences {
  const { db } = manager
  assertVault(manager, patch.vaultId)
  return db.transaction(() => {
    // M0 validates its settings JSON strictly. Isolate per-vault workbench state from that schema.
    db.exec(`CREATE TABLE IF NOT EXISTS workbench_preferences (
      id TEXT PRIMARY KEY REFERENCES vault_settings(id) ON DELETE CASCADE,
      layout_json TEXT, daily_template_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
      revision INTEGER NOT NULL DEFAULT 1
    )`)
    if (patch.dailyTemplateId != null && !db.get(
      "SELECT 1 FROM documents WHERE id=? AND kind='template' AND deleted_at IS NULL", patch.dailyTemplateId
    )) throw new Error('日记模板不存在或已移入回收站')
    const now = Date.now()
    db.run(`INSERT INTO workbench_preferences(id, layout_json, daily_template_id, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
        layout_json=CASE WHEN ? THEN excluded.layout_json ELSE layout_json END,
        daily_template_id=CASE WHEN ? THEN excluded.daily_template_id ELSE daily_template_id END,
        updated_at=excluded.updated_at, deleted_at=NULL, revision=revision+1`,
      patch.vaultId, patch.layout ? JSON.stringify(patch.layout) : null, patch.dailyTemplateId ?? null,
      now, now, Number(patch.layout !== undefined), Number(patch.dailyTemplateId !== undefined))
    return getPreferences(manager, patch.vaultId)
  })
}
