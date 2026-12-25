import { titleKey } from '../../../shared/contracts/knowledge'
import { importFolderSchema, parseCsvTable, type ImportFolderInput, type ImportReport } from '../../../shared/contracts/portability'
import type { VaultManager } from '../../vault/vaultManager'
import { DatabaseRepo } from '../database/databaseRepo'
import { pageLookup, syncDocumentLinks } from '../knowledge/linkRepo'
import { ImportedAssets, importNote } from './importNotes'
import { captureSnapshot } from './snapshotService'
import { ImportSource } from './source'

function columnNames(headers: string[], count: number) {
  const taken = new Set<string>()
  return Array.from({ length: count }, (_, i) => {
    const base = (headers[i]?.trim() || (i ? '列 ' + (i + 1) : '标题')).slice(0, 100).trimEnd()
    let name = base
    for (let n = 2; taken.has(name); n++) {
      const suffix = ' (' + n + ')'
      name = base.slice(0, 100 - suffix.length) + suffix
    }
    taken.add(name)
    return name
  })
}

function importTable(manager: VaultManager, source: ImportSource, path: string, imported: string[]) {
  const csv = source.text(path)
  if (csv === undefined) return
  let table: ReturnType<typeof parseCsvTable>
  try {
    table = parseCsvTable(csv)
    if (!table.headers.length) throw new Error('CSV 没有表头')
    if (table.rows.some(row => row.some((value, index) => value.length > (index ? 100_000 : 1024)))) {
      throw new Error('CSV 中的标题或单元格超出长度限制')
    }
  } catch (error) {
    source.report.skippedFiles++
    source.warn(path, error instanceof Error ? error.message : '无法解析 CSV')
    return
  }

  const repo = new DatabaseRepo(manager)
  const parent = source.parent(path)
  const { database, properties } = repo.create({ title: source.title(path), docId: parent })
  const width = table.rows.reduce((max, row) => Math.max(max, row.length), table.headers.length)
  const headers = columnNames(table.headers, width)
  repo.updateProperty(properties[0]!.id, { name: headers[0]! })
  // Preserve literal CSV values (including leading zeroes) until the author
  // chooses a more specific property type in the database.
  const fields = headers.slice(1).map(name => repo.addProperty(database.id, { type: 'text', name }))
  for (const row of table.rows) {
    const values = Object.fromEntries(fields.map((field, i) => [field.id, row[i + 1] ?? '']))
    const record = repo.createRow(database.id, { title: row[0] ?? '', values })
    if (parent) manager.documents.update(record.docId, { parentId: parent })
    imported.push(record.docId)
  }
  source.report.importedDatabases++
}

export function importFolder(manager: VaultManager, input: ImportFolderInput): ImportReport {
  const report: ImportReport = { importedDocs: 0, importedDatabases: 0, importedAssets: 0, skippedFiles: 0, warnings: [] }
  const source = new ImportSource(importFolderSchema.parse(input), report)
  const assets = new ImportedAssets(manager, source)
  const { db } = manager
  try {
    return db.transaction(() => {
      const counts = new Map<string, number>()
      function count(title: string) {
        const key = titleKey(title)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      for (const { title } of db.all<{ title: string }>('SELECT title FROM documents WHERE deleted_at IS NULL')) count(title)
      for (const page of source.pages) count(page.title)
      const imported: string[] = []
      for (const page of source.pages) {
        importNote(manager, source, assets, page, counts)
        imported.push(page.id)
      }
      for (const path of source.tables) importTable(manager, source, path, imported)

      // The last note can be the destination of the first one. Resolve against
      // a single complete page index after all documents and CSV rows exist.
      const lookup = pageLookup(db.all('SELECT id, title FROM documents WHERE deleted_at IS NULL ORDER BY id'))
      for (const docId of imported) {
        syncDocumentLinks(db, docId, lookup)
        captureSnapshot(manager, { docId, reason: 'import' })
      }
      return report
    })
  } catch (error) {
    assets.rollback()
    throw error
  }
}
