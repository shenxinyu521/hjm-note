import type { EditorIpcContract } from '../../../shared/contracts/editor'
import type { VaultManager } from '../../vault/vaultManager'
import { AssetService } from './assetService'
import { RichDocumentService } from './richDocumentService'

export { AssetService, resolveAssetFilePath } from './assetService'
export { RichDocumentService, saveRichContent } from './richDocumentService'

export function createEditorHandlers(manager: VaultManager): EditorIpcContract {
  const documents = new RichDocumentService(manager)
  const assets = new AssetService(manager)
  return {
    'editor:saveRichContent': input => documents.saveRichContent(input),
    'assets:save': input => assets.save(input),
    'assets:get': id => assets.get(id),
    'assets:list': () => assets.list()
  }
}
