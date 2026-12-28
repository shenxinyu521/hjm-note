import { createHash } from 'node:crypto'
import { constants, createReadStream, createWriteStream, linkSync, readdirSync, unlinkSync, utimesSync } from 'node:fs'
import { copyFile, mkdtemp, mkdir, open, rename, rm, statfs, writeFile, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import { crc32, createDeflateRaw, createInflateRaw } from 'node:zlib'
import { z } from 'zod'
import {
  autoBackupConfigSchema, backupFilenameSchema, defaultAutoBackupConfig, type AutoBackupConfig,
  type BackupSnapshotEntry
} from '../../../shared/contracts/organization'
import { MAX_ASSET_BYTES } from '../../../shared/contracts/editor'
import { vaultSchema } from '../../../shared/validation'
import { getPinnedTagIds } from '../../db/repositories/documentRepo'
import { VaultManager } from '../../vault/vaultManager'
import { directory, publish, readLocal, stat } from '../desktop/extensionFiles'
import { AssetService, resolveAssetFilePath } from '../editor/assetService'
import { exportVaultMarkdown } from './exporter'

const stateSchema = autoBackupConfigSchema.extend({
  lastBackupAt: z.int().nonnegative().optional(),
  lastChange: z.string().optional()
})
type BackupState = z.infer<typeof stateSchema>

function configFile(root: string) {
  return join(directory(root, '.hjmnote'), 'auto-backup.json')
}

function readState(root: string): BackupState {
  const file = configFile(root)
  if (!stat(file)) return { ...defaultAutoBackupConfig }
  try {
    return stateSchema.parse(JSON.parse(readLocal(file, 4096).text))
  } catch {
    throw new Error('自动备份配置无效，请检查 .hjmnote/auto-backup.json')
  }
}

function writeState(root: string, state: BackupState) {
  publish(configFile(root), JSON.stringify(stateSchema.parse(state), null, 2) + '\n')
}

export function getAutoBackupConfig(manager: VaultManager): AutoBackupConfig {
  const { enabled, intervalHours, keepCount } = readState(manager.vaultRoot)
  return { enabled, intervalHours, keepCount }
}

export function setAutoBackupConfig(manager: VaultManager, input: AutoBackupConfig): AutoBackupConfig {
  const config = autoBackupConfigSchema.parse(input)
  writeState(manager.vaultRoot, { ...readState(manager.vaultRoot), ...config })
  return config
}

function backupDirectory(root: string, create = false) {
  const dir = join(root, 'backups')
  if (create && !stat(dir)) return directory(root, 'backups', true)
  const info = stat(dir)
  if (info && !info.isDirectory()) throw new Error('备份目录无效，不能使用符号链接')
  return dir
}

function entry(root: string, filename: string): BackupSnapshotEntry | null {
  if (!backupFilenameSchema.safeParse(filename).success) throw new Error('备份文件名无效')
  const path = join(backupDirectory(root), filename)
  const file = stat(path)
  if (!file?.isFile() || file.nlink !== 1) return null
  return {
    filename, path, sizeBytes: file.size, createdAt: Math.round(file.mtimeMs),
    reason: filename.startsWith('hjmnote-auto-') ? 'auto' : 'manual'
  }
}

function snapshots(root: string) {
  const dir = backupDirectory(root)
  if (!stat(dir)) return []
  return readdirSync(dir).filter(name => backupFilenameSchema.safeParse(name).success)
    .map(name => entry(root, name)).filter(item => item !== null)
    .sort((a, b) => b.createdAt - a.createdAt || b.filename.localeCompare(a.filename))
}

export function listBackups(manager: VaultManager): BackupSnapshotEntry[] {
  return snapshots(manager.vaultRoot)
}

function removeSnapshot(root: string, filename: string) {
  const item = entry(root, filename)
  if (!item) throw new Error('备份不存在或不是独立的本地文件')
  unlinkSync(item.path)
  return { ok: true } as const
}

export function deleteBackup(manager: VaultManager, filename: string) {
  return removeSnapshot(manager.vaultRoot, filename)
}

export async function openBackupFolder(manager: VaultManager,
  openPath = async (path: string) => (await import('electron')).shell.openPath(path)) {
  const error = await openPath(backupDirectory(manager.vaultRoot, true))
  if (error) throw new Error('无法打开备份目录：' + error)
  return { ok: true } as const
}

function timestamp(time: number) {
  const date = new Date(time)
  const pad = (n: number) => String(n).padStart(2, '0')
  return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
}

// Revisions and row counts catch same-millisecond edits and permanent deletes.
// Child tables matter for older vaults where editing a row did not touch its parent.
const changeQuery = ['documents', 'databases', 'database_properties', 'database_views', 'database_rows',
  'canvases', 'canvas_nodes', 'canvas_edges', 'tags', 'assets'].map(table =>
  `SELECT max(updated_at) AS latest, count(*) AS total, sum(revision) AS revision FROM ${table}`).join(' UNION ALL ')

function changes(manager: VaultManager) {
  const rows = manager.db.all<{ latest: number | null; total: number; revision: number | null }>(changeQuery)
  return { latest: Math.max(...rows.map(row => row.latest ?? 0)), fingerprint: JSON.stringify(rows) }
}

// The existing portability exporter writes a directory. Wrap it and the
// lossless vault in a standard UTF-8 ZIP, streaming DEFLATE and CRC-32 with
// Node built-ins. Only our own regular-file/directory subset is restored.
interface ZipItem {
  name: string
  offset: number
  size: number
  compressed: number
  crc: number
  dateTime: number
}
const max32 = 0xffffffff
const localSignature = 0x04034b50

function header(item: ZipItem, central = false) {
  const name = Buffer.from(item.name)
  const folder = item.name.endsWith('/')
  // Reserve ZIP64 space before compression even if an incompressible file grows slightly.
  const large = item.size >= 0xff000000
  const far = central && item.offset >= max32
  const values = [...(large ? [item.size, item.compressed] : []), ...(far ? [item.offset] : [])]
  const extra = values.length ? 4 + 8 * values.length : 0
  const start = central ? 46 : 30
  const bytes = Buffer.alloc(start + name.length + extra)
  bytes.writeUInt32LE(central ? 0x02014b50 : localSignature)
  if (central) bytes.writeUInt16LE(45, 4)
  const pos = central ? 6 : 4
  bytes.writeUInt16LE(extra ? 45 : 20, pos)
  bytes.writeUInt16LE(0x800, pos + 2) // UTF-8 filenames
  bytes.writeUInt16LE(folder ? 0 : 8, pos + 4)
  bytes.writeUInt32LE(item.dateTime, pos + 6)
  bytes.writeUInt32LE(item.crc, pos + 10)
  bytes.writeUInt32LE(large ? max32 : item.compressed, pos + 14)
  bytes.writeUInt32LE(large ? max32 : item.size, pos + 18)
  bytes.writeUInt16LE(name.length, pos + 22)
  bytes.writeUInt16LE(extra, pos + 24)
  if (central) {
    bytes.writeUInt32LE(folder ? 16 : 0, 38)
    bytes.writeUInt32LE(far ? max32 : item.offset, 42)
  }
  name.copy(bytes, start)
  if (extra) {
    const field = start + name.length
    bytes.writeUInt16LE(1, field)
    bytes.writeUInt16LE(extra - 4, field + 2)
    values.forEach((value, index) => bytes.writeBigUInt64LE(BigInt(value), field + 4 + 8 * index))
  }
  return bytes
}

function footer(count: number, size: number, start: number) {
  const wide = count >= 0xffff || size >= max32 || start >= max32
  const result = Buffer.alloc(wide ? 98 : 22)
  if (wide) {
    result.writeUInt32LE(0x06064b50)
    result.writeBigUInt64LE(44n, 4)
    result.writeUInt16LE(45, 12)
    result.writeUInt16LE(45, 14)
    result.writeBigUInt64LE(BigInt(count), 24)
    result.writeBigUInt64LE(BigInt(count), 32)
    result.writeBigUInt64LE(BigInt(size), 40)
    result.writeBigUInt64LE(BigInt(start), 48)
    result.writeUInt32LE(0x07064b50, 56)
    result.writeBigUInt64LE(BigInt(start + size), 64)
    result.writeUInt32LE(1, 72)
  }
  const end = result.subarray(-22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(Math.min(count, 0xffff), 8)
  end.writeUInt16LE(Math.min(count, 0xffff), 10)
  end.writeUInt32LE(Math.min(size, max32), 12)
  end.writeUInt32LE(Math.min(start, max32), 16)
  return result
}

async function writeAt(file: FileHandle, bytes: Uint8Array, position: number) {
  for (let i = 0; i < bytes.length;) {
    const { bytesWritten } = await file.write(bytes, i, bytes.length - i, position + i)
    if (!bytesWritten) throw new Error('备份写入不完整，请检查可用空间')
    i += bytesWritten
  }
}

async function pack(folder: string, path: string, now: number) {
  const date = new Date(now)
  const dateTime = ((date.getFullYear() - 1980) << 25 | (date.getMonth() + 1) << 21 | date.getDate() << 16 |
    date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1) >>> 0
  const file = await open(path, 'wx', 0o600)
  const index: Buffer[] = []
  let offset = 0
  try {
    const dirs = ['']
    for (const dir of dirs) {
      for (const child of readdirSync(join(folder, dir), { withFileTypes: true })) {
        const name = dir + child.name + (child.isDirectory() ? '/' : '')
        if (name === '.hjmnote/vault.db-shm' || name === '.hjmnote/vault.db-wal') continue
        if (!allowedPath(name)) invalidBackup()
        const source = join(folder, name)
        const info = stat(source)
        if (!info || !info.isFile() && !info.isDirectory()) throw new Error('备份中出现无效文件')
        const item = { name, dateTime, offset, size: info.isFile() ? info.size : 0, compressed: 0, crc: 0 }
        offset += header(item).length
        if (info.isDirectory()) dirs.push(name)
        else {
          let size = 0
          await pipeline(createReadStream(source), async function* (input: AsyncIterable<Buffer>) {
            for await (const bytes of input) {
              item.crc = crc32(bytes, item.crc)
              size += bytes.length
              yield bytes
            }
          }, createDeflateRaw(), async (output: AsyncIterable<Buffer>) => {
            for await (const bytes of output) {
              await writeAt(file, bytes, offset)
              offset += bytes.length
              item.compressed += bytes.length
            }
          })
          if (size !== item.size) throw new Error('备份期间文件发生变化，请重试')
        }
        await writeAt(file, header(item), item.offset)
        index.push(header(item, true))
      }
    }
    const central = Buffer.concat(index)
    await writeAt(file, central, offset)
    await writeAt(file, footer(index.length, central.length, offset), offset + central.length)
    await file.sync()
  } finally { await file.close() }
}

function invalidBackup(): never {
  throw new Error('备份损坏或格式不受支持，未更改当前知识库')
}

async function readAt(file: FileHandle, position: number, length: number) {
  const bytes = Buffer.alloc(length)
  for (let i = 0; i < length;) {
    const { bytesRead } = await file.read(bytes, i, length - i, position + i)
    if (!bytesRead) invalidBackup()
    i += bytesRead
  }
  return bytes
}

// Use positional reads on one open descriptor. A per-entry ReadStream left
// open on the same FileHandle would accumulate 'close' listeners.
async function* compressedRange(file: FileHandle, start: number, length: number) {
  for (let offset = 0; offset < length;) {
    const bytes = await readAt(file, start + offset, Math.min(64 * 1024, length - offset))
    offset += bytes.length
    yield bytes
  }
}

function allowedPath(name: string) {
  if (name.includes('\\') || name.includes(':') || name.includes('\0') ||
    name.replace(/\/$/, '').split('/').some(part => !part || part === '.' || part === '..')) return false
  return name === 'config.json' || name === '.hjmnote/' || name === '.hjmnote/vault.db' ||
    name === '.hjmnote/pinned-tags.json' || name === '.hjmnote/auto-backup.json' ||
    /^assets\/(?:[\da-f]{2}\/(?:[\da-f]{64}\.[a-z0-9]+)?)?$/.test(name) ||
    name.startsWith('Markdown/') && (name.endsWith('/') || name.endsWith('.md') ||
      /^Markdown\/assets\/[\da-f]{64}\.[a-z0-9]+$/.test(name))
}

// Decode the local records, then require their canonical central directory
// byte-for-byte. Never hand an arbitrary ZIP entry to a system extractor.
async function unpack(file: FileHandle, target: string) {
  const index: Buffer[] = []
  const archive = await file.stat()
  let offset = 0
  let available = await statfs(target).then(info => info.bavail * info.bsize)
  for (;;) {
    const local = await readAt(file, offset, 30)
    if (local.readUInt32LE() !== localSignature) break
    const length = local.readUInt16LE(26)
    const extra = local.readUInt16LE(28)
    if (extra !== 0 && extra !== 20) invalidBackup()
    const rest = await readAt(file, offset + 30, length + extra)
    const name = rest.toString('utf8', 0, length)
    if (!allowedPath(name)) invalidBackup()
    const item = {
      name, offset, dateTime: local.readUInt32LE(10), crc: local.readUInt32LE(14),
      size: extra ? Number(rest.readBigUInt64LE(length + 4)) : local.readUInt32LE(22),
      compressed: extra ? Number(rest.readBigUInt64LE(length + 12)) : local.readUInt32LE(18)
    }
    offset += 30 + rest.length
    if (!Number.isSafeInteger(item.size) || !Number.isSafeInteger(item.compressed) ||
      !header(item).equals(Buffer.concat([local, rest])) || offset + item.compressed > archive.size) invalidBackup()
    const path = join(target, name)
    if (name.endsWith('/')) {
      if (item.size || item.compressed || item.crc) invalidBackup()
      await mkdir(path, { mode: 0o700 })
    } else {
      if (!item.compressed || item.size > available) invalidBackup()
      available -= item.size
      let crc = 0
      let size = 0
      const source = compressedRange(file, offset, item.compressed)
      const inflate = createInflateRaw()
      await pipeline(source, inflate, async function* (input: AsyncIterable<Buffer>) {
        for await (const bytes of input) {
          size += bytes.length
          if (size > item.size) invalidBackup()
          crc = crc32(bytes, crc)
          yield bytes
        }
      }, createWriteStream(path, { flags: 'wx', mode: 0o600 }))
      if (size !== item.size || crc !== item.crc || inflate.bytesWritten !== item.compressed) invalidBackup()
    }
    index.push(header(item, true))
    offset += item.compressed
  }
  const central = Buffer.concat(index)
  const end = footer(index.length, central.length, offset)
  if (!index.length || offset + central.length + end.length !== archive.size ||
    !(await readAt(file, offset, central.length)).equals(central) ||
    !(await readAt(file, offset + central.length, end.length)).equals(end)) invalidBackup()
}

const manifest = vaultSchema.omit({ path: true })

function readManifest(root: string) {
  return manifest.parse(JSON.parse(readLocal(join(root, 'config.json'), 64 * 1024).text))
}

async function verifyVault(root: string, vaultId: string) {
  if (readManifest(root).id !== vaultId) invalidBackup()
  const file = join(directory(root, '.hjmnote'), 'vault.db')
  if (!stat(file)?.isFile()) invalidBackup()
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare('SELECT id FROM vault_settings LIMIT 1').get()?.id !== vaultId) invalidBackup()
    const assets = db.prepare(`SELECT rel_path AS path, size_bytes AS size, sha256
      FROM assets WHERE deleted_at IS NULL`)
    for (const asset of assets.iterate()) {
      if (typeof asset.path !== 'string' || !asset.path.startsWith('assets/') || !allowedPath(asset.path)) invalidBackup()
      const path = join(root, asset.path)
      const file = stat(path)
      if (!file?.isFile() || file.size !== asset.size || file.size > MAX_ASSET_BYTES) invalidBackup()
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(path)) hash.update(chunk)
      if (hash.digest('hex') !== asset.sha256) throw new Error('备份附件校验失败')
    }
    return JSON.stringify(db.prepare(changeQuery).all())
  } finally { db.close() }
}

// SQLite's online backup reads committed WAL pages without checkpointing or
// copying a live database file. The Markdown export reads only this snapshot.
async function stage(manager: VaultManager, root: string, temp: string, config: AutoBackupConfig) {
  const vault = join(temp, 'vault')
  const metadata = join(vault, '.hjmnote')
  const vaultId = manager.vaultId
  const source = join(directory(root, '.hjmnote'), 'vault.db')
  const identity = readManifest(root)
  if (identity.id !== vaultId || !stat(source)?.isFile()) invalidBackup()
  const pinned = getPinnedTagIds(manager)
  await mkdir(metadata, { recursive: true, mode: 0o700 })
  await writeFile(join(vault, 'config.json'), JSON.stringify(identity), { flag: 'wx', mode: 0o600 })
  const original = join(temp, 'original.db')
  const working = join(metadata, 'vault.db')
  const reader = new DatabaseSync(source, { readOnly: true })
  try {
    await backup(reader, original)
  } finally { reader.close() }

  // Opening a VaultManager can seed missing examples. Give the Markdown
  // exporter a private copy (copy-on-write where supported), never the original.
  await copyFile(original, working, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  const snapshot = new VaultManager(join(temp, 'profile'), vault)
  try {
    snapshot.initialize()
    publish(join(metadata, 'pinned-tags.json'), JSON.stringify(pinned))
    publish(join(metadata, 'auto-backup.json'), JSON.stringify(config))
    // Include all registered files, also those used solely by a canvas, a
    // historical version, or an item in the trash. Never follow a symlink.
    for (const asset of new AssetService(snapshot).list()) {
      if (manager.vaultRoot !== root) throw new Error('知识库已切换，备份已取消')
      const source = resolveAssetFilePath(manager, asset.id)
      if (!source || source.filePath !== join(root, asset.relPath)) throw new Error('找不到本地附件，请检查知识库的 assets 文件夹')
      const dest = join(vault, asset.relPath)
      await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
      const input = await open(source.filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const file = await input.stat()
        if (!file.isFile() || file.size !== asset.sizeBytes) throw new Error('本地附件已变化，请重试')
        await pipeline(input.createReadStream(), createWriteStream(dest, { flags: 'wx', mode: 0o600 }))
      } finally { await input.close() }
    }
    exportVaultMarkdown(snapshot, { targetDir: join(vault, 'Markdown') })
  } finally { snapshot.close() }
  await rename(original, working)
  return vault
}

const running = new Set<string>()

async function createBackup(manager: VaultManager, reason: BackupSnapshotEntry['reason']) {
  const root = manager.vaultRoot
  if (running.has(root)) throw new Error('此知识库正在备份，请稍后重试')
  const vaultId = manager.vaultId
  const config = getAutoBackupConfig(manager)
  const now = Date.now()
  const dir = backupDirectory(root, true)
  running.add(root)
  let temp: string | undefined
  try {
    temp = await mkdtemp(join(dir, '.snapshot-'))
    if (manager.vaultRoot !== root) throw new Error('知识库已切换，备份已取消')
    const vault = await stage(manager, root, temp, config)
    const fingerprint = await verifyVault(vault, vaultId)
    const output = join(temp, 'archive.tmp')
    await pack(vault, output, now)
    // Recheck the directory after asynchronous compression. Publish atomically
    // without overwriting a backup even when two buttons were pressed in the same second.
    if (manager.vaultRoot !== root || manager.vaultId !== vaultId) throw new Error('知识库已切换，备份已取消')
    backupDirectory(root)
    let time = now
    let filename = ''
    do {
      filename = 'hjmnote-' + reason + '-' + timestamp(time) + '.zip'
      time += 1000
    } while (stat(join(dir, filename)))
    utimesSync(output, now / 1000, now / 1000)
    linkSync(output, join(dir, filename))
    unlinkSync(output)
    const created = entry(root, filename)!
    // Preserve preferences changed while the archive was being written.
    const state = readState(root)
    writeState(root, { ...state, lastBackupAt: now, lastChange: fingerprint })
    const previous = snapshots(root).filter(item => item.reason === 'auto' && item.filename !== filename)
    for (const old of previous.slice(state.keepCount - Number(reason === 'auto'))) removeSnapshot(root, old.filename)
    return created
  } finally {
    running.delete(root)
    if (temp) await rm(temp, { recursive: true, force: true })
  }
}

export async function maybeRunAutoBackup(manager: VaultManager): Promise<BackupSnapshotEntry | null> {
  const { enabled, intervalHours, lastBackupAt, lastChange } = readState(manager.vaultRoot)
  if (!enabled || running.has(manager.vaultRoot) ||
    (lastBackupAt !== undefined && Date.now() - lastBackupAt < intervalHours * 3600_000)) return null
  const { latest, fingerprint } = changes(manager)
  if (lastChange ? lastChange === fingerprint : latest <= (lastBackupAt ?? 0)) return null
  return createBackup(manager, 'auto')
}

export function runBackupNow(manager: VaultManager): Promise<BackupSnapshotEntry> {
  return createBackup(manager, 'manual')
}

export async function restoreBackup(manager: VaultManager, filename: string): Promise<{ path: string }> {
  const root = manager.vaultRoot
  const vaultId = manager.vaultId
  const item = entry(root, filename)
  if (!item) throw new Error('找不到可恢复的备份')
  const file = await open(item.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let path: string | undefined
  try {
    const actual = await file.stat()
    if (!actual.isFile() || actual.nlink !== 1 || actual.size !== item.sizeBytes) invalidBackup()
    // A fresh private sibling prevents overwrite, zip-slip into the live vault,
    // and accidental recursion when the newly restored vault is backed up.
    path = await mkdtemp(join(dirname(root), 'HJM-恢复-' + timestamp(item.createdAt) + '-'))
    await unpack(file, path)
    await verifyVault(path, vaultId)
    return { path }
  } catch (error) {
    if (path) await rm(path, { recursive: true, force: true })
    throw error
  } finally { await file.close() }
}
