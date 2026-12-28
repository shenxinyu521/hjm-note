import { randomBytes, timingSafeEqual } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { ApiError } from '../middleware/http.js'

type Pending = { resolve: (key: Buffer) => void; reject: (reason: Error) => void }

// One bounded scrypt queue per server. Do not block HTTP/SSE or hold SQLite
// transactions during the memory-hard step, even under simultaneous logins.
export class Passwords {
  private worker?: Worker
  private sequence = 0
  private readonly pending = new Map<number, Pending>()

  private start(): Worker {
    const url = new URL(import.meta.url.endsWith('.ts') ? './scrypt.ts' : './scrypt.js', import.meta.url)
    const worker = new Worker(url, { execArgv: [] })
    worker.on('message', ({ id, key }: { id: number; key: Uint8Array }) => {
      this.pending.get(id)?.resolve(Buffer.from(key))
      this.pending.delete(id)
      if (!this.pending.size) worker.unref()
    })
    const fail = () => {
      if (this.worker !== worker) return
      this.worker = undefined
      for (const job of this.pending.values()) job.reject(new ApiError(503, '密码验证暂不可用，请稍后重试'))
      this.pending.clear()
    }
    worker.once('error', fail)
    worker.once('exit', fail)
    return worker
  }

  private derive(password: string, salt: Buffer): Promise<Buffer> {
    if (this.pending.size >= 24) throw new ApiError(429, '登录或注册请求过多，请稍后再试')
    const worker = this.worker ??= this.start()
    worker.ref()
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      worker.postMessage({ id, password, salt })
    })
  }

  async hash(password: string): Promise<string> {
    const salt = randomBytes(16)
    const key = await this.derive(password, salt)
    return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`
  }

  async matches(password: string, stored: string | undefined): Promise<boolean> {
    const parts = stored?.match(/^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/)
    // Run the same KDF even for unknown accounts.
    const salt = parts ? Buffer.from(parts[1]!, 'hex') : randomBytes(16)
    const actual = await this.derive(password, salt)
    return !!parts && timingSafeEqual(actual, Buffer.from(parts[2]!, 'hex'))
  }

  close(): void {
    void this.worker?.terminate()
  }
}
