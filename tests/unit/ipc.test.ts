import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { IpcMain, IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { createHandlers, registerHandlers } from '../../src/main/ipc/registerHandlers'
import { VaultManager } from '../../src/main/vault/vaultManager'
import { accelerator, commandIds, shortcut } from '../../src/shared/commands'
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
