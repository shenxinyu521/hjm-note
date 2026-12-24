import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { serveAsset } from '../../src/main/features/editor/assetProtocol'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AssetService, createEditorHandlers, resolveAssetFilePath } from '../../src/main/features/editor'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { editorArgValidators, MAX_ASSET_BYTES, saveAssetInputSchema } from '../../src/shared/contracts/editor'
import { uuidv7 } from '../../src/shared/ids'

const image = {
  filename: '纸张.PNG', mimeType: 'image/png',
  base64Data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
}
const bytes = Buffer.from(image.base64Data, 'base64')
const hash = createHash('sha256').update(bytes).digest('hex')

describe('asset IPC contract', () => {
  it.each(['../photo.png', '..\\photo.png', '/photo.png', 'C:\\photo.png', 'file:photo.png', 'xy\0.png',
    '.png', 'file.png.exe', 'file.jpg', 'photo.svg', '', 'folder/photo.png'])('rejects %j', filename => {
    expect(editorArgValidators['assets:save'].safeParse([{ ...image, filename }]).success).toBe(false)
  })
  it('rejects non-base64, mismatched MIME and unexpected arguments', () => {
    for (const base64Data of ['f==', 'a===', '====', 'A B=', 'data:image/png;base64,AAAA', '', 'abcd!@#$']) {
      expect(saveAssetInputSchema.safeParse({ ...image, base64Data }).success).toBe(false)
    }
    for (const mimeType of ['text/html', 'image/jpeg', 'constructor', 'image/svg+xml']) {
      expect(saveAssetInputSchema.safeParse({ ...image, mimeType }).success).toBe(false)
    }
    expect(editorArgValidators['assets:get'].safeParse(['../../etc']).success).toBe(false)
    expect(editorArgValidators['assets:list'].safeParse(['extra']).success).toBe(false)
  })
  it('measures the decoded size precisely even in the last base64 quartet', () => {
    for (const length of [MAX_ASSET_BYTES, MAX_ASSET_BYTES + 1, MAX_ASSET_BYTES + 3]) {
      const base64Data = Buffer.alloc(length).toString('base64')
      expect(saveAssetInputSchema.safeParse({ ...image, base64Data }).success).toBe(length === MAX_ASSET_BYTES)
    }
  })
})

describe('local asset service', () => {
  let root: string
  let manager: VaultManager
  let assets: AssetService
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hjm-assets-'))
    manager = new VaultManager(join(root, 'app'), join(root, 'vault'))
    manager.initialize()
    assets = new AssetService(manager)
  })
  afterEach(() => {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('serves only canonical GETs for a live local UUID and never leaks a path or caches across vaults', async () => {
    const record = assets.save(image)
    const file = pathToFileURL(join(manager.vaultRoot, record.relPath)).href
    const reads: string[] = []
    const serve = (url: string, method = 'GET') => serveAsset(manager, { url, method }, async path => {
      reads.push(path)
      return new Response(bytes)
    })
    for (const url of [record.url, record.url + '/']) {
      const response = await serve(url)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/png')
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    }
    expect((await serve(record.url, 'POST')).status).toBe(404)
    for (const url of [file, 'hjm-asset://', record.url + ':45', record.url + '/file.png',
      record.url + '?q', record.url + '#hash', 'hjm-asset://user@' + record.id, 'hjm-asset://' + uuidv7()]) {
      expect((await serve(url)).status).toBe(404)
    }
    const request = { url: record.url, method: 'GET' }
    expect((await serveAsset(manager, request, async () => { throw new Error(file) })).status).toBe(404)
    manager.createVault(join(root, 'other'))
    expect((await serve(record.url)).status).toBe(404)
    expect(reads).toEqual([file, file])
  })

  it('deduplicates by bytes, returns a portable URL and resolves only in the active vault', () => {
    const handlers = createEditorHandlers(manager)
    const record = handlers['assets:save'](image)
    expect(record).toMatchObject({
      sha256: hash, filename: image.filename, mimeType: image.mimeType,
      url: 'hjm-asset://' + record.id, sizeBytes: bytes.length,
      relPath: `assets/${hash.slice(0, 2)}/${hash}.png`
    })
    expect(editorArgValidators['assets:get'].parse([record.id])).toEqual([record.id])
    expect(assets.save({ ...image, filename: '其他名称.png' })).toEqual(record)
    expect(handlers['assets:list']()).toEqual([record])
    expect(handlers['assets:get'](record.id)).toEqual(record)
    expect(assets.get(uuidv7())).toBeNull()
    const filePath = join(manager.vaultRoot, record.relPath)
    expect(resolveAssetFilePath(manager, record.id)).toEqual({ filePath, mimeType: image.mimeType })
    expect(readFileSync(filePath)).toEqual(bytes)
    expect(readdirSync(join(manager.vaultRoot, 'assets', hash.slice(0, 2)))).toEqual([hash + '.png'])
    const previous = manager.vaultRoot
    manager.createVault(join(root, 'other'))
    expect(handlers['assets:list']()).toEqual([])
    expect(resolveAssetFilePath(manager, record.id)).toBeNull()
    manager.switchVault(previous)
    expect(assets.get(record.id)).toEqual(record)
  })

  it('restores missing files and soft-deleted records without changing their IDs', () => {
    const saved = assets.save(image)
    const path = join(manager.vaultRoot, saved.relPath)
    unlinkSync(path)
    expect(resolveAssetFilePath(manager, saved.id)).toBeNull()
    expect(assets.save(image)).toEqual(saved)
    expect(readFileSync(path)).toEqual(bytes)
    manager.db.run('UPDATE assets SET deleted_at=1')
    expect(assets.list()).toEqual([])
    expect(resolveAssetFilePath(manager, saved.id)).toBeNull()
    expect(assets.save(image)).toEqual(saved)
    expect(manager.db.get('SELECT revision, deleted_at FROM assets')).toEqual({ revision: 2, deleted_at: null })
  })

  it('rejects traversal and corrupted paths even if metadata was modified outside the app', () => {
    expect(() => assets.save({ ...image, filename: '../x.png' })).toThrow()
    const saved = assets.save(image)
    manager.db.run('UPDATE assets SET rel_path=?', '../config.json')
    expect(resolveAssetFilePath(manager, saved.id)).toBeNull()
    expect(() => assets.save(image)).toThrow()
  })

  it('refuses symlinked directories and files without changing the destination', () => {
    const bucket = join(manager.vaultRoot, 'assets', hash.slice(0, 2))
    symlinkSync(root, bucket, 'dir')
    expect(() => assets.save(image)).toThrow()
    expect(existsSync(join(root, hash + '.png'))).toBe(false)
    unlinkSync(bucket)
    const saved = assets.save(image)
    const path = join(manager.vaultRoot, saved.relPath)
    unlinkSync(path)
    const other = join(root, 'external.png')
    writeFileSync(other, bytes)
    symlinkSync(other, path)
    expect(resolveAssetFilePath(manager, saved.id)).toBeNull()
    expect(() => assets.save(image)).toThrow()
    expect(readFileSync(other)).toEqual(bytes)
  })

  it('removes the newly written file on a database failure', () => {
    manager.db.exec(`CREATE TRIGGER fail_asset BEFORE INSERT ON assets BEGIN SELECT RAISE(ABORT, 'failed'); END`)
    expect(() => assets.save(image)).toThrow()
    expect(assets.list()).toEqual([])
    expect(readdirSync(join(manager.vaultRoot, 'assets', hash.slice(0, 2)))).toEqual([])
  })
})
