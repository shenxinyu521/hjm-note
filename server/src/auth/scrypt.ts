import { scryptSync } from 'node:crypto'
import { parentPort } from 'node:worker_threads'

const port = parentPort
if (!port) throw new Error('密码计算需要工作线程')

port.on('message', ({ id, password, salt }: { id: number; password: string; salt: Uint8Array }) => {
  const key = scryptSync(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 })
  port.postMessage({ id, key })
})
