import { expect, it, vi } from 'vitest'
import { canvasArgValidators } from '../../src/shared/contracts/canvas'
import { desktopArgValidators } from '../../src/shared/contracts/desktop'
import { portabilityArgValidators } from '../../src/shared/contracts/portability'
import { editorArgValidators } from '../../src/shared/contracts/editor'
import { databaseArgValidators } from '../../src/shared/contracts/database'
import { knowledgeArgValidators } from '../../src/shared/contracts/knowledge'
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
    ...canvasArgValidators, ...portabilityArgValidators, ...desktopArgValidators, 'portability:openSaveDialog': true }
  const actual = []
  for (const group of ['editor', 'assets', 'workbench', 'knowledge', 'databases', 'canvases', 'history', 'portability', 'desktop'] as const) {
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
  expect(actual.sort()).toEqual(Object.keys(routes).sort())
  for (const key of ['openQuickCapture', 'hideQuickCapture'] as const) {
    bridge.invoke.mockResolvedValueOnce({ ok: true, value: undefined })
    await api.window[key]()
    expect(bridge.invoke).toHaveBeenLastCalledWith('window:' + key)
  }
  bridge.invoke.mockResolvedValueOnce({ ok: false, message: '请求参数无效' })
  await expect(api.assets.get('bad-id')).rejects.toThrow('请求参数无效')
})
