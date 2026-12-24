import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { createHandlers, registerHandlers } from '../../src/main/ipc/registerHandlers'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { accelerator, commandIds, shortcut } from '../../src/shared/commands'
import { editorArgValidators, markdownToRichDoc } from '../../src/shared/contracts/editor'
import { workbenchArgValidators } from '../../src/shared/contracts/workbench'
import { knowledgeArgValidators } from '../../src/shared/contracts/knowledge'
import { databaseArgValidators } from '../../src/shared/contracts/database'
import type { Channel } from '../../src/shared/ipc'

it('gives each native command a unique accelerator and a platform-appropriate hint', () => {
  expect(new Set(commandIds.map(accelerator)).size).toBe(commandIds.length)
  expect(accelerator('search')).toBe('CmdOrCtrl+Shift+F')
  expect(shortcut('sidebar', true)).toBe('⌘\\')
  expect(shortcut('focus', false)).toBe('Ctrl+Shift+\\')
  expect(shortcut('switcher', true)).toBe('⌘O')
})

it('accepts only the active main frame, validates arguments, and routes operations through the current vault', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hjm-ipc-'))
  const manager = new VaultManager(join(root, 'profile'), join(root, 'first'))
  try {
    const initial = manager.initialize()
    const picker = vi.fn(async () => null)
    const handlers = createHandlers(manager, picker)
    const calls = new Map<string, Parameters<IpcMain['handle']>[1]>()
    const ipc = { handle: (name: string, listener: Parameters<IpcMain['handle']>[1]) => calls.set(name, listener) }
    const mainFrame = {}
    const sender = { mainFrame } as WebContents
    const event = { sender, senderFrame: mainFrame } as IpcMainInvokeEvent
    registerHandlers(ipc as unknown as IpcMain, () => sender, handlers)
    expect([...calls.keys()]).toEqual(Object.keys(handlers))
    const invoke = (channel: Channel, ...args: unknown[]) => calls.get(channel)!(event, ...args)
    const features = { ...editorArgValidators, ...workbenchArgValidators, ...knowledgeArgValidators, ...databaseArgValidators }
    expect(Object.keys(features)).toHaveLength(34)
    for (const route of Object.keys(features) as Channel[]) {
      expect(calls.has(route)).toBe(true)
      expect(await invoke(route, null, null, 'extra')).toEqual({ ok: false, message: '请求参数无效' })
    }
    const status = calls.get('vault:getStatus')!
    expect(await status({ sender: {}, senderFrame: mainFrame } as IpcMainInvokeEvent)).toMatchObject({ ok: false })
    expect(await status({ sender, senderFrame: {} } as IpcMainInvokeEvent)).toMatchObject({ ok: false })
    expect(await invoke('documents:permanentDelete', 'anything')).toEqual({ ok: false, message: '请求参数无效' })
    expect(await invoke('settings:update', { theme: 'deep-obsidian' })).toMatchObject({ ok: true, value: { theme: 'deep-obsidian' } })
    expect(await invoke('vault:openDirectoryDialog')).toEqual({ ok: true, value: null })
    expect(picker).toHaveBeenCalledOnce()
    const page = await handlers['documents:create']({ title: '跨库测试文档' })
    expect(await invoke('search:query', '跨库')).toMatchObject({ ok: true, value: [{ id: page.id }] })
    expect(await invoke('vault:createVault', join(root, 'two'), '新库')).toMatchObject({ ok: true })
    expect(await invoke('documents:get', page.id)).toEqual({ ok: true, value: null })
    expect(await invoke('vault:switchVault', join(root, 'missing'))).toEqual({
      ok: false, message: '没有找到知识库，请选择包含 .hjmnote 的文件夹'
    })
    expect(await invoke('vault:getStatus')).toMatchObject({ value: { activeVault: { name: '新库' } } })
    await invoke('vault:switchVault', initial.activeVault.path)
    expect(await invoke('documents:get', page.id)).toEqual({ ok: true, value: page })
  } finally {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  }
})

it('seeds and indexes once, and commits rich and plain links with their documents before any knowledge read', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hjm-w2-'))
  const manager = new VaultManager(join(root, 'profile'), join(root, 'vault'))
  try {
    manager.initialize()
    const api = createHandlers(manager, async () => null)
    const welcome = manager.documents.listTree()[0]!
    const links = () => manager.db.all('SELECT * FROM links WHERE deleted_at IS NULL ORDER BY id')
    expect(manager.documents.get(welcome.id)?.backlinks).toMatchObject([{ title: '写作指南' }])
    const before = links()
    expect(before.length).toBeGreaterThanOrEqual(4)
    const databases = await api['databases:list']()
    const templates = await api['workbench:listTemplates']()
    manager.close()
    manager.initialize()
    expect(links()).toEqual(before)
    expect(await api['databases:list']()).toEqual(databases)
    expect(await api['workbench:listTemplates']()).toEqual(templates)

    const target = await api['documents:create']({ title: '声景档案' })
    const back = () => manager.documents.get(target.id)?.backlinks.map(page => page.id)
    const source = await api['documents:create']({ title: '调研', plainText: '[[声景档案]]' })
    expect(back()).toEqual([source.id])
    await api['documents:update'](source.id, { plainText: '潮汐' })
    expect(back()).toEqual([])
    const input = { docId: source.id, content: markdownToRichDoc('[[声景档案]]'), plainText: '声景档案' }
    manager.db.exec("CREATE TEMP TRIGGER no_link BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT, 'stop'); END")
    await expect(async () => api['editor:saveRichContent'](input)).rejects.toThrow('stop')
    expect(manager.documents.get(source.id)?.plainText).toBe('潮汐')
    expect(manager.search.query('声景档案').map(hit => hit.id)).toEqual([target.id])
    manager.db.exec('DROP TRIGGER no_link')
    await api['editor:saveRichContent'](input)
    expect(back()).toEqual([source.id])
    expect((await api['knowledge:getBacklinks'](target.id)).backlinks[0]?.sourceBlockId)
      .toBe(input.content.content![0]!.attrs?.blockId)
    const row = await api['databases:createRow'](databases[0]!.id, { title: '素材', plainText: '[[声景档案]]' })
    expect(back()).toContain(row.docId)
    await api['databases:updateRow'](row.id, { plainText: '替换段落' })
    expect(back()).not.toContain(row.docId)
    const template = await api['workbench:saveAsTemplate']({ docId: source.id, title: '声音' })
    const copy = await api['workbench:createFromTemplate']({ templateId: template.id })
    expect(back()).toContain(copy.id)
    expect(copy.blocks[0]?.id).not.toBe(template.blocks[0]?.id)
    expect(manager.db.all('PRAGMA foreign_key_check')).toEqual([])
  } finally {
    manager.close()
    rmSync(root, { recursive: true, force: true })
  }
})
