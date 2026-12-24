import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import type { VaultManager } from '../../vault/vaultManager'
import { resolveAssetFilePath } from './assetService'

const missing = () => new Response(null, { status: 404 })
const id = z.uuidv7()

/** Only canonical vault IDs are addressable. Chromium may append a single slash. */
export async function serveAsset(manager: VaultManager, request: Pick<Request, 'url' | 'method'>,
  fetchFile: (url: string) => Promise<Response>): Promise<Response> {
  const match = /^hjm-asset:\/\/([a-f0-9-]{36})\/?$/.exec(request.url)
  const assetId = id.safeParse(match?.[1])
  if (request.method !== 'GET' || !assetId.success) return missing()
  try {
    const asset = resolveAssetFilePath(manager, assetId.data)
    if (!asset) return missing()
    const file = await fetchFile(pathToFileURL(asset.filePath).href)
    if (!file.ok) return missing()
    // Keep local URLs and absolute paths out of renderer responses, including after a vault switch.
    return new Response(file.body, { headers: {
      'Content-Type': asset.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
    } })
  } catch {
    return missing()
  }
}
