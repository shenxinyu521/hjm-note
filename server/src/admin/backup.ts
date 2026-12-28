import { randomUUIDv7 } from 'node:crypto'
import { chmodSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { AdminBackupResult } from '../../../src/shared/contracts/sync.js'

export async function backup(dir: string, createdAt: number): Promise<AdminBackupResult> {
  const date = new Date(createdAt).toISOString().replace(/[:.]/g, '-')
  const filename = `cloud-${date}-${randomUUIDv7()}.db`
  const final = join(dir, 'backups', filename)
  const destination = final + '.partial'
  const workerUrl = new URL(import.meta.url.endsWith('.ts') ? './vacuum.ts' : './vacuum.js', import.meta.url)
  try {
    await new Promise<void>((resolve, reject) => {
      const worker = new Worker(workerUrl, {
        workerData: { source: join(dir, 'cloud.db'), destination }, execArgv: []
      })
      worker.once('error', reject)
      worker.once('exit', code => code === 0 ? resolve() : reject(new Error('备份任务未完成')))
    })
    chmodSync(destination, 0o600)
    const sizeBytes = statSync(destination).size
    renameSync(destination, final)
    return { filename, createdAt, sizeBytes }
  } finally {
    rmSync(destination, { force: true })
  }
}
