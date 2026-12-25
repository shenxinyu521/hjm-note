import { describe, expect, it, vi } from 'vitest'
import {
  computeLineDiff, createPortabilityBridge, portabilityArgValidators, type DiffLine, type HistoryApi, type PortabilityApi
} from '../../src/shared/contracts/portability'
import { uuidv7 } from '../../src/shared/ids'

// Keep browser modules out of the Node tsconfig; exercise the actual pure view adapters in Vitest.
const { diffRows } = await vi.importActual<{
  diffRows: (lines: DiffLine[], split: boolean) => {
    rows: Array<{ left?: DiffLine; right?: DiffLine }>; changes: number[]
  }
}>('../../src/renderer/features/portability/diffRows')

const client = await vi.importActual<{
  historyApi: (api: HistoryApi) => HistoryApi
  transferApi: (api: PortabilityApi) => PortabilityApi
  ensureSaved: (flush?: () => Promise<boolean | void>) => Promise<void>
  suggestedName: (title: string) => string
  filename: (path: string) => string
  joinPickedDirectory: (folder: string, name: string) => string
}>('../../src/renderer/features/portability/client')

describe('portability dialog adapters', () => {
  it('exposes only the seven validated history and transfer operations', async () => {
    const invocations: string[] = []
    const api = createPortabilityBridge(async (channel, ...params) => {
      expect(portabilityArgValidators[channel].safeParse(params).success).toBe(true)
      invocations.push(channel)
      throw new Error('IPC failure')
    })
    const history = client.historyApi(api.history)
    const transfer = client.transferApi(api.portability)
    const docId = uuidv7()
    for (const call of [
      () => history.create({ docId }), () => history.list(docId), () => history.get(docId), () => history.restore(docId),
      () => transfer.importFolder({ sourceDir: '/vault' }),
      () => transfer.exportVaultMarkdown({ targetDir: '/out' }),
      () => transfer.exportDocument({ docId, format: 'pdf', targetPath: '/out/page.pdf' })
    ]) await expect(call()).rejects.toThrow('IPC failure')
    expect(invocations.sort()).toEqual(Object.keys(portabilityArgValidators).sort())
    expect(Object.keys(history)).toHaveLength(4)
    expect(Object.keys(transfer)).toHaveLength(3)
  })

  it('blocks destructive actions when the save queue cannot flush', async () => {
    await expect(client.ensureSaved(async () => false)).rejects.toThrow('尚未保存')
    await expect(client.ensureSaved(async () => { throw new Error('保存失败') })).rejects.toThrow('保存失败')
    await expect(client.ensureSaved(async () => true)).resolves.toBeUndefined()
    await expect(client.ensureSaved()).resolves.toBeUndefined()
  })

  it('keeps file suggestions local and respects the separator from the directory picker', () => {
    expect(client.suggestedName(' ../目录: 草稿?')).toBe('目录 草稿')
    expect(client.suggestedName('...')).toBe('未命名文档')
    expect(client.joinPickedDirectory('/', '标题.pdf')).toBe('/标题.pdf')
    expect(client.joinPickedDirectory('D:\\导出\\', '稿件.md')).toBe('D:\\导出\\稿件.md')
    expect(client.filename('D:\\导出\\稿件.md')).toBe('稿件.md')
  })

  it('aligns unequal-length replacements, gaps and jump targets for unified and split views', () => {
    const { lines } = computeLineDiff('甲\n乙\n丙\n丁\n戊', '甲\n改一\n改二\n丙\n戊\n己')
    const split = diffRows(lines, true)
    expect(split.rows.map(row => [row.left?.text, row.right?.text])).toEqual([
      ['甲', '甲'], ['乙', '改一'], [undefined, '改二'], ['丙', '丙'], ['丁', undefined], ['戊', '戊'], [undefined, '己']
    ])
    expect(split.changes).toEqual([1, 4, 6])
    const unified = diffRows(lines, false)
    expect(unified.rows.map(row => row.left)).toEqual(lines)
    expect(unified.changes).toEqual([1, 5, 7])
  })
})
