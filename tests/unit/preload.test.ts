import { expect, it, vi } from 'vitest'
import { taskArgValidators } from '../../src/shared/contracts/tasks'
import { canvasArgValidators } from '../../src/shared/contracts/canvas'
import { desktopArgValidators } from '../../src/shared/contracts/desktop'
import { portabilityArgValidators } from '../../src/shared/contracts/portability'
import { editorArgValidators } from '../../src/shared/contracts/editor'
import { databaseArgValidators } from '../../src/shared/contracts/database'
import { knowledgeArgValidators } from '../../src/shared/contracts/knowledge'
import { organizationArgValidators } from '../../src/shared/contracts/organization'
import { unifiedSearchArgValidators } from '../../src/shared/contracts/search'
import { syncArgValidators } from '../../src/shared/contracts/sync'
import { aiArgValidators } from '../../src/shared/contracts/ai'
import { agentArgValidators } from '../../src/shared/contracts/agent'
import { workbenchArgValidators } from '../../src/shared/contracts/workbench'
import type { HjmNoteApi } from '../../src/shared/ipc'

const bridge = vi.hoisted(() => ({
  expose: vi.fn<(name: string, api: HjmNoteApi) => void>(),
  invoke: vi.fn<(...args: unknown[]) => Promise<unknown>>()
}))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: bridge.expose },
  ipcRenderer: { invoke: bridge.invoke }
}))

it('exposes every validated feature method under its own name without a generic invoke escape hatch', async () => {
  await import('../../src/preload/index')
  expect(bridge.expose).toHaveBeenCalledTimes(1)
  const [name, api] = bridge.expose.mock.calls[0]!
  expect(name).toBe('hjmnote')
  expect(api).not.toHaveProperty('invoke')
  const routes = { ...editorArgValidators, ...workbenchArgValidators, ...knowledgeArgValidators, ...databaseArgValidators,
    ...taskArgValidators, ...canvasArgValidators, ...portabilityArgValidators, ...desktopArgValidators,
    ...organizationArgValidators, ...syncArgValidators, ...aiArgValidators, ...agentArgValidators, 'portability:openSaveDialog': true }
  const actual = []
  for (const group of ['tasks', 'organization', 'sync', 'ai', 'agent', 'editor', 'assets', 'workbench', 'knowledge', 'databases', 'canvases', 'history', 'portability', 'desktop'] as const) {
    for (const [method, fn] of Object.entries(api[group])) {
      const channel = group + ':' + method
      actual.push(channel)
      expect(routes).toHaveProperty(channel)
      // The bridge forwards opaque structured-clone data. Validation runs in the main frame handler.
      const args = [{ marker: channel }, 'second argument']
      bridge.invoke.mockResolvedValueOnce({ ok: true, value: channel })
      await expect(Reflect.apply(fn, undefined, args)).resolves.toBe(channel)
      expect(bridge.invoke).toHaveBeenLastCalledWith(channel, ...args)
    }
  }
  expect(actual).toHaveLength(119)
  expect(actual.sort()).toEqual(Object.keys(routes).sort())
  expect(unifiedSearchArgValidators).toHaveProperty('search:queryUnified')
  bridge.invoke.mockResolvedValueOnce({ ok: true, value: [] })
  await api.search.queryUnified('测试', { entityType: 'all' })
  expect(bridge.invoke).toHaveBeenLastCalledWith('search:queryUnified', '测试', { entityType: 'all' })
  for (const key of ['openQuickCapture', 'hideQuickCapture'] as const) {
    bridge.invoke.mockResolvedValueOnce({ ok: true, value: undefined })
    await api.window[key]()
    expect(bridge.invoke).toHaveBeenLastCalledWith('window:' + key)
  }
  bridge.invoke.mockResolvedValueOnce({ ok: true, value: { ok: true } })
  await api.window.openExternal('https://example.com')
  expect(bridge.invoke).toHaveBeenLastCalledWith('window:openExternal', 'https://example.com')
  bridge.invoke.mockResolvedValueOnce({ ok: false, message: '请求参数无效' })
  await expect(api.assets.get('bad-id')).rejects.toThrow('请求参数无效')
})

it('limits the standalone panel bridge to capture, appearance, and today’s list and toggle methods', async () => {
  vi.resetModules()
  vi.stubGlobal('process', { ...process, argv: [...process.argv, '--hjm-quick-capture'] })
  try {
    await import('../../src/preload/index')
    const [, panel] = bridge.expose.mock.calls.at(-1)!
    expect(Object.keys(panel).sort()).toEqual(['desktop', 'settings', 'tasks', 'window'])
    expect(Object.keys(panel.tasks).sort()).toEqual(['list', 'toggle'])
    expect(Object.keys(panel.desktop).sort()).toEqual(['getPreferences', 'quickCapture'])
    expect(Object.keys(panel.settings)).toEqual(['get'])
    expect(Object.keys(panel.window).sort()).toEqual(['getPlatform', 'hideQuickCapture'])
    bridge.invoke.mockResolvedValueOnce({ ok: false, message: '请求参数无效' })
    await expect(panel.tasks.list()).rejects.toThrow('请求参数无效')
  } finally {
    vi.unstubAllGlobals()
    vi.resetModules()
  }
})
