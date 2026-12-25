import type { ExportDocumentInput, ExportVaultInput, ImportFolderInput } from '../../../shared/contracts/portability'
import type { VaultManager } from '../../vault/vaultManager'
import { exportDocument, exportVaultMarkdown } from './exporter'
import { importFolder } from './importer'
import type { RenderPdf } from './pdf'

export { exportDocument, exportVaultMarkdown, importFolder }

export class ImportExportService {
  constructor(private readonly manager: VaultManager, private readonly renderPdf?: RenderPdf) {}
  importFolder(input: ImportFolderInput) { return importFolder(this.manager, input) }
  exportVaultMarkdown(input: ExportVaultInput) { return exportVaultMarkdown(this.manager, input) }
  exportDocument(input: ExportDocumentInput) { return exportDocument(this.manager, input, this.renderPdf) }
}
