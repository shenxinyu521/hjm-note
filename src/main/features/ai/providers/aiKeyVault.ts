import { unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { aiArgValidators } from '../../../../shared/contracts/ai'
import { electron } from '../../desktop/electron'
import { directory, publish, readLocal, stat } from '../../desktop/extensionFiles'

export interface SecretCipher {
  encryptString(value: string): Buffer | Promise<Buffer>
  decryptString(ciphertext: Buffer): string | Promise<string>
}

// Resolve Electron lazily. A locked or unavailable keychain must never cause a plaintext fallback.
async function storage() {
  const { safeStorage } = electron()
  if (!await safeStorage.isAsyncEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('系统密钥存储不可用')
  }
  return safeStorage
}

const keychain: SecretCipher = {
  async encryptString(value) { return (await storage()).encryptStringAsync(value) },
  async decryptString(bytes) { return (await (await storage()).decryptStringAsync(bytes)).result }
}

const secret = z.strictObject({ key: z.string().min(1).max(512), endpoint: z.string() })

export function apiKeyHint(key: string) {
  if (!key) return null
  if (key.length < 10) return '****'
  return (key.startsWith('sk-') ? 'sk-' : '') + '****' + key.slice(-4)
}

/** One credential per vault, bound to the URL it was entered for, including its path.
 * Editing the JSON settings must never redirect an existing credential to a new host. */
export class AiKeyVault {
  private pending = Promise.resolve()

  constructor(private readonly vaultRoot: string, private readonly cipher: SecretCipher = keychain) {}

  private get file() {
    return join(directory(this.vaultRoot, '.hjmnote', true), 'ai-key.enc')
  }

  setKey(apiKey: string, endpoint: string): Promise<void> {
    const operation = this.pending.then(async () => {
      if (!aiArgValidators['ai:setByokApiKey'].safeParse([apiKey]).success || /[\r\n]/.test(apiKey)) {
        throw new Error('API Key 格式无效，请检查后重试')
      }
      const key = apiKey.trim()
      try {
        if (!key) {
          if (stat(this.file)) unlinkSync(this.file)
          return
        }
        const bytes = await this.cipher.encryptString(JSON.stringify({ key, endpoint }))
        if (!bytes.length) throw new Error()
        // publish uses an exclusive 0600 temporary file and an atomic rename.
        publish(this.file, bytes.toString('base64'))
      } catch {
        throw new Error('无法保存 API Key，请检查系统钥匙串和知识库写入权限')
      }
    })
    // Serialize asynchronous writes, including clears racing a pending Keychain prompt.
    this.pending = operation.catch(() => {})
    return operation
  }

  /** Only the main-process provider may use this. Never expose it over IPC. */
  async getKey(endpoint: string): Promise<string | null> {
    await this.pending
    try {
      if (!stat(this.file)) return null
      const bytes = Buffer.from(readLocal(this.file, 16_384).text, 'base64')
      const saved = secret.parse(JSON.parse(await this.cipher.decryptString(bytes)))
      return saved.endpoint === endpoint ? saved.key : null
    } catch {
      throw new Error('无法读取 API Key，请解锁系统钥匙串或重新保存密钥')
    }
  }

  async hint(endpoint: string) {
    // A vault copied from another Mac can still use cloud/local modes and replace its key.
    const key = await this.getKey(endpoint).catch(() => null)
    return key ? apiKeyHint(key) : null
  }
}
