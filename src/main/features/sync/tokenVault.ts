import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { uuidv7 } from '../../../shared/ids'
import { directory, stat } from '../desktop/extensionFiles'
import { electron } from '../desktop/electron'

export interface SecretCipher {
  encryptString(plaintext: string): Buffer
  decryptString(ciphertext: Buffer): string
}

const tokensSchema = z.object({
  accessToken: z.string().min(1), refreshToken: z.string().min(16), expiresAt: z.int().positive()
})
type Tokens = z.infer<typeof tokensSchema>
const sessionSchema = tokensSchema.extend({ binding: z.string() })

// A headless process may have no secret service. In that case even the on-disk
// session is ciphertext, usable only for the lifetime of this process.
export function createMemoryCipher(): SecretCipher {
  const key = randomBytes(32)
  return {
    encryptString(plaintext) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data])
    },
    decryptString(ciphertext) {
      const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12))
      decipher.setAuthTag(ciphertext.subarray(12, 28))
      return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]).toString('utf8')
    }
  }
}

let memoryCipher: SecretCipher | undefined
function systemCipher(): SecretCipher {
  if (process.versions.electron) {
    const { safeStorage } = electron()
    if (safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')) {
      return safeStorage
    }
  }
  return memoryCipher ??= createMemoryCipher()
}

export interface TokenVaultOptions {
  cipher?: SecretCipher
  now?: () => number
  /** Bind the secret to its original server, account and device, even if sync-meta.db changes. */
  binding: () => string
  refresh: (refreshToken: string) => Promise<Tokens>
}

export class TokenVault {
  private readonly file: string
  private pending?: Promise<string>
  private generation = 0

  constructor(vaultRoot: string, private readonly options: TokenVaultOptions) {
    this.file = join(directory(vaultRoot, '.hjmnote'), 'cloud-session.enc')
  }

  private get cipher() { return this.options.cipher ?? systemCipher() }

  get hasSession() { return !!stat(this.file)?.isFile() }

  save(tokens: Tokens) {
    const data = tokensSchema.parse(tokens)
    const ciphertext = this.cipher.encryptString(JSON.stringify({ ...data, binding: this.options.binding() }))
    const temp = this.file + '.' + uuidv7() + '.tmp'
    try {
      writeFileSync(temp, ciphertext, { flag: 'wx', mode: 0o600, flush: true })
      renameSync(temp, this.file)
      this.generation++
    } finally {
      if (stat(temp)) unlinkSync(temp)
    }
  }

  private read(): Tokens {
    const file = stat(this.file)
    try {
      if (file?.isFile() && file.nlink === 1 && file.size <= 64 * 1024) {
        const data = sessionSchema.parse(JSON.parse(this.cipher.decryptString(readFileSync(this.file))))
        if (data.binding === this.options.binding()) return data
      }
    } catch { /* Never expose a keychain error or malformed secret to the renderer. */ }
    throw new SessionUnavailable()
  }

  /** Concurrent sync / AI callers must share a single rotating refresh token. */
  async getValidAccessToken(rejectedToken?: string): Promise<string | null> {
    if (this.pending) return this.pending
    if (!this.hasSession) return null
    const tokens = this.read()
    if (tokens.accessToken !== rejectedToken && tokens.expiresAt > (this.options.now ?? Date.now)() + 60_000) {
      return tokens.accessToken
    }
    const generation = this.generation
    const pending = this.options.refresh(tokens.refreshToken).then(next => {
      if (generation !== this.generation) throw new SessionUnavailable()
      this.save(next)
      return next.accessToken
    })
    this.pending = pending
    try { return await pending }
    finally { if (this.pending === pending) this.pending = undefined }
  }

  clear() {
    this.generation++
    this.pending = undefined
    if (stat(this.file)) unlinkSync(this.file)
  }
}

export class SessionUnavailable extends Error {
  constructor() { super('登录凭据不可用，请重新登录 HJM·Cloud') }
}
