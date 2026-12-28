import { DatabaseSync } from 'node:sqlite'
import { workerData } from 'node:worker_threads'

// Dedicated WAL reader. VACUUM cannot run inside the writer's transaction.
const { source, destination } = workerData as { source: string; destination: string }
const db = new DatabaseSync(source, { readOnly: true, timeout: 5000 })
try {
  db.prepare('VACUUM INTO ?').run(destination)
} finally {
  db.close()
}
