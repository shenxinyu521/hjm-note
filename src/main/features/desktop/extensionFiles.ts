import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { z } from 'zod'
import { defaultDesktopPreferences, desktopPreferencesSchema, MAX_CSS_BYTES } from '../../../shared/contracts/desktop'
import { uuidv7 } from '../../../shared/ids'

const prefsName = 'desktop-prefs.json'
const prefsLimit = 4 * 1024 * 1024
// Keep readable .css filenames and stable UUIDs without modifying imported
// stylesheets. The registry travels with the preferences in one atomic rename.
const registrySchema = desktopPreferencesSchema.extend({
  autoCheckUpdates: z.boolean().default(true),
  showTrayIcon: z.boolean().default(true),
  snippetRecords: z.array(z.strictObject({
    id: z.uuidv7(), filename: z.string().min(1).max(255),
    createdAt: z.int(), updatedAt: z.int(), deletedAt: z.int().nullable(), revision: z.int().positive()
  })).default([])
}).refine(({ snippetRecords }) => {
  const active = snippetRecords.filter(row => row.deletedAt === null)
  return new Set(snippetRecords.map(row => row.id)).size === snippetRecords.length &&
    new Set(active.map(row => row.filename.normalize('NFC'))).size === active.length
})
export type DesktopState = z.infer<typeof registrySchema>

export function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false })
}

export function directory(parent: string, name: string, create = false) {
  const path = join(parent, name)
  if (create && !stat(path)) mkdirSync(path, { mode: 0o700 })
  // Called for every component from the canonical vault root, including
  // .hjmnote and the plugin's directory. Never follow an imported symlink.
  if (!stat(path)?.isDirectory()) throw new Error('本地扩展目录无效，不能使用符号链接')
  return path
}

function checkFile(path: string) {
  const file = stat(path)
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('请使用独立的本地文件')
  return file
}

export function readLocal(path: string, limit = MAX_CSS_BYTES) {
  const file = checkFile(path)
  if (!file) throw new Error('文件不存在')
  if (file.size > limit) throw new Error('文件过大')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const actual = fstatSync(fd)
    if (file.ino !== actual.ino || file.dev !== actual.dev || actual.size > limit || !actual.isFile()) {
      throw new Error('文件已变化，请刷新后重试')
    }
    const data = Buffer.alloc(actual.size)
    let offset = 0
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset, null)
      if (!count) throw new Error('文件读取不完整')
      offset += count
    }
    if (!isUtf8(data)) throw new Error('文件需要使用 UTF-8 编码')
    return { text: data.toString('utf8').replace(/^\uFEFF/, ''), updatedAt: Math.max(0, Math.trunc(actual.mtimeMs)) }
  } finally {
    closeSync(fd)
  }
}

export function publish(path: string, data: string) {
  checkFile(path)
  const temp = join(dirname(path), '.' + uuidv7() + '.tmp')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, data, { flush: true })
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
  } finally {
    if (stat(temp)) unlinkSync(temp)
  }
}

export function readState(metadata: string): DesktopState {
  const path = join(metadata, prefsName)
  if (!stat(path)) return registrySchema.parse(defaultDesktopPreferences)
  try {
    return registrySchema.parse(JSON.parse(readLocal(path, prefsLimit).text))
  } catch {
    throw new Error('无法读取桌面偏好，请检查 .hjmnote/desktop-prefs.json')
  }
}

export function writeState(metadata: string, state: DesktopState) {
  const data = JSON.stringify(registrySchema.parse(state), null, 2) + '\n'
  if (Buffer.byteLength(data) > prefsLimit) throw new Error('扩展配置过大，请减少启用项')
  publish(join(metadata, prefsName), data)
}
