import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { createHandlers, registerHandlers } from '../../src/main/ipc/registerHandlers'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { accelerator, commandIds, shortcut } from '../../src/shared/commands'
import { taskArgValidators } from '../../src/shared/contracts/tasks'
import { canvasArgValidators } from '../../src/shared/contracts/canvas'
import { desktopArgValidators } from '../../src/shared/contracts/desktop'
import { portabilityArgValidators } from '../../src/shared/contracts/portability'
import { editorArgValidators, markdownToRichDoc } from '../../src/shared/contracts/editor'
import { workbenchArgValidators } from '../../src/shared/contracts/workbench'
import { knowledgeArgValidators } from '../../src/shared/contracts/knowledge'
import { organizationArgValidators } from '../../src/shared/contracts/organization'
import { unifiedSearchArgValidators } from '../../src/shared/contracts/search'
import { syncArgValidators } from '../../src/shared/contracts/sync'
import { aiArgValidators } from '../../src/shared/contracts/ai'
import { agentArgValidators } from '../../src/shared/contracts/agent'
import { databaseArgValidators } from '../../src/shared/contracts/database'
import type { Channel } from '../../src/shared/ipc'

it('gives each native command a unique accelerator and a platform-appropriate hint', () => {
  expect(new Set(commandIds.map(accelerator)).size).toBe(commandIds.length)
  expect(accelerator('child')).toBe('CmdOrCtrl+Alt+N')
  expect(accelerator('quickCapture')).toBe('CmdOrCtrl+Shift+N')
  expect(shortcut('preferences', true)).toBe('⌘,')
  expect(shortcut('find', true)).toBe('⌘F')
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
    const saveDialog = vi.fn(async (file: string) => join(root, file))
    const handlers = createHandlers(manager, picker, { saveDialog })
    const calls = new Map<string, Parameters<IpcMain['handle']>[1]>()
    const ipc = { handle: (name: string, listener: Parameters<IpcMain['handle']>[1]) => calls.set(name, listener) }
    const mainFrame = {}
    const sender = { mainFrame } as WebContents
    const event = { sender, senderFrame: mainFrame } as IpcMainInvokeEvent
    const capture = { mainFrame: {} } as WebContents
    let currentCapture: WebContents | undefined = capture
    registerHandlers(ipc as unknown as IpcMain, () => sender, handlers, () => currentCapture)
    expect([...calls.keys()]).toEqual(Object.keys(handlers))
    const invoke = (channel: Channel, ...args: unknown[]) => calls.get(channel)!(event, ...args)
    const features = { ...editorArgValidators, ...workbenchArgValidators, ...knowledgeArgValidators, ...databaseArgValidators,
      ...taskArgValidators, ...canvasArgValidators, ...portabilityArgValidators, ...desktopArgValidators,
      ...organizationArgValidators, ...unifiedSearchArgValidators, ...syncArgValidators, ...aiArgValidators, ...agentArgValidators }
    expect(Object.keys(features)).toHaveLength(119)
    for (const route of Object.keys(features) as Channel[]) {
      expect(calls.has(route)).toBe(true)
      expect(await invoke(route, null, null, 'extra')).toEqual({ ok: false, message: '请求参数无效' })
    }
    for (const route of ['window:openQuickCapture', 'window:hideQuickCapture'] as const) {
      expect(await invoke(route, 'extra')).toEqual({ ok: false, message: '请求参数无效' })
    }
    expect(await invoke('window:openExternal', 'javascript:alert(1)')).toEqual({ ok: false, message: '请求参数无效' })
    expect(await invoke('window:openExternal', 'file:///etc/passwd')).toEqual({ ok: false, message: '请求参数无效' })
    expect(await invoke('portability:openSaveDialog', '../x.pdf', 'pdf')).toMatchObject({ ok: false })
    expect(await invoke('portability:openSaveDialog', '笔记', 'exe')).toMatchObject({ ok: false })
    expect(saveDialog).not.toHaveBeenCalled()
    expect(await invoke('portability:openSaveDialog', '笔记.md', 'markdown')).toEqual({
      ok: true, value: join(root, '笔记.md')
    })
    const quick = { sender: capture, senderFrame: capture.mainFrame } as IpcMainInvokeEvent
    const prefs = calls.get('desktop:getPreferences')!
    expect(await prefs(quick)).toMatchObject({ ok: true, value: { defaultCaptureTarget: 'daily' } })
    expect(await prefs({ ...quick, senderFrame: mainFrame } as IpcMainInvokeEvent)).toMatchObject({ ok: false })
    expect(await calls.get('desktop:runVaultMaintenance')!(quick)).toMatchObject({ ok: false })
    expect(await calls.get('window:hideQuickCapture')!(quick)).toMatchObject({ ok: true })
    const add = calls.get('tasks:quickAdd')!
    const list = calls.get('tasks:list')!
    const toggle = calls.get('tasks:toggle')!
    expect(await add(quick, { text: '越权新增' })).toEqual({ ok: false, message: '无权访问此知识库' })
    expect(await calls.get('tasks:rolloverYesterday')!(quick)).toMatchObject({ ok: false })
    expect(await add(event, { text: '  ' })).toMatchObject({ ok: false, message: '请求参数无效' })
    expect(await list(quick, 'extra')).toMatchObject({ ok: false, message: '请求参数无效' })
    expect(await list({ ...quick, senderFrame: mainFrame } as IpcMainInvokeEvent)).toMatchObject({ ok: false })
    const other = await handlers['documents:create']({ title: '其他来源' })
    const hidden = await handlers['tasks:quickAdd']({ docId: other.id, text: '其他文档任务' })
    const { docId, blockId, taskIndex } = await handlers['tasks:quickAdd']({ text: '今日脉搏' })
    const location = { docId, blockId, taskIndex, checked: true }
    expect(await list(quick)).toMatchObject({ ok: true, value: { items: [{ text: '今日脉搏' }], totalOpen: 1 } })
    expect(await toggle(quick, { ...location, taskIndex: -1 })).toEqual({ ok: false, message: '请求参数无效' })
    expect(await toggle(quick, { ...location, checked: 'yes' })).toMatchObject({ ok: false })
    expect(await toggle(quick, { ...location, docId: hidden.docId, blockId: hidden.blockId })).toMatchObject({ ok: false })
    expect(await toggle(quick, location)).toMatchObject({ ok: true, value: { checked: true } })
    expect(await list(quick)).toMatchObject({ ok: true, value: { todayCompleted: 1, totalOpen: 0 } })
    expect(await invoke('tasks:list')).toMatchObject({ ok: true, value: {
      items: expect.arrayContaining([expect.objectContaining({ key: hidden.key, checked: false })])
    } })
    expect(await invoke('tasks:rolloverYesterday')).toMatchObject({ ok: true, value: { dailyDocId: docId } })
    const older = await handlers['workbench:openOrCreateDaily']('2001-01-01')
    const prior = await handlers['tasks:quickAdd']({ docId: older.id, text: '早期日记' })
    expect(await toggle(quick, { ...location, docId: prior.docId, blockId: prior.blockId })).toEqual({
      ok: false, message: '仅可勾选今日日记中的待办'
    })
    expect(await list(quick)).toEqual({ ok: true, value: {
      items: [expect.objectContaining({ docId, checked: true })],
      todayCount: 1, todayCompleted: 1, totalOpen: 0, totalCompleted: 1, yesterdayRolloverCount: 0
    } })
    currentCapture = undefined
    expect(await list(quick)).toEqual({ ok: false, message: '无权访问此知识库' })
    expect(await prefs(quick)).toEqual({ ok: false, message: '无权访问此知识库' })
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
    const boards = await api['canvases:list']()
    expect(boards).toMatchObject([{ title: '知识架构空间板', nodeCount: 6 }])
    manager.close()
    manager.initialize()
    expect(links()).toEqual(before)
    expect(await api['canvases:list']()).toEqual(boards)
    await api['canvases:delete'](boards[0]!.id)
    manager.close()
    manager.initialize()
    expect(await api['canvases:list']()).toEqual([])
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
