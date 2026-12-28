import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { FileSpreadsheet } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { SPRING_MODAL } from '../../motion'
import { useDatabase } from './context'
import { exportViewToCsv, parseCsvForImport } from './csv'
import { Button } from './ui'

export interface CsvActions { choose: () => void; download: () => void }

export function CsvTransfer({ ref }: { ref: Ref<CsvActions> }) {
  const { detail, view, result, visible, session } = useDatabase()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ name: string; preview: ReturnType<typeof parseCsvForImport> }>()
  const reduced = useReducedMotion()
  const transition = reduced ? { duration: 0 } : SPRING_MODAL

  useImperativeHandle(ref, () => ({
    choose: () => input.current?.click(),
    download() {
      const text = exportViewToCsv(visible, result.rows)
      const link = document.createElement('a')
      const name = [detail.database.title, view.name].filter(Boolean).join(' · ') || '记录'
      link.download = name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 120) + '.csv'
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
      link.href = url
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
    }
  }), [visible, result.rows, detail.database.title, view.name])

  async function read(source: File) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer())
      const preview = parseCsvForImport(text, detail.properties)
      if (!preview.matchedColumns) throw new Error('没有匹配的可写属性，请核对 CSV 表头。')
      setFile({ name: source.name, preview })
    } catch (error) {
      session.report(error instanceof TypeError ? new Error('请使用 UTF-8 编码的 CSV 文件') : error)
    }
  }

  const close = () => setFile(undefined)
  const preview = file?.preview
  return <>
    <input ref={input} type="file" hidden accept=".csv,text/csv" aria-label="选择 CSV 文件"
      onChange={event => {
        const source = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (source) void read(source)
      }} />
    <AnimatePresence>
      {file && preview && <Dialog.Root open onOpenChange={open => { if (!open) close() }}>
        <Dialog.Portal>
          <Dialog.Overlay asChild>
            <motion.div className="db-veil" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
              exit={{ opacity: 0 }} transition={transition} />
          </Dialog.Overlay>
          <Dialog.Content asChild onCloseAutoFocus={event => {
            event.preventDefault()
            input.current?.closest<HTMLElement>('.db-workspace')?.focus({ preventScroll: true })
          }}>
            <motion.div className="db-palette db-csv" initial={reduced ? false : { opacity: 0, scale: .97, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0 }} transition={transition}>
              <Dialog.Title className="db-flex"><FileSpreadsheet size={17} />导入 CSV 记录</Dialog.Title>
              <Dialog.Description>
                <span className="db-clip">{file.name}</span>
                匹配 {preview.matchedColumns} 列，将新增 {preview.rows.length} 条记录。现有记录会保留。
              </Dialog.Description>
              <ol>{preview.rows.slice(0, 3).map((row, index) => <li key={index} className="db-clip">
                <span className="db-count">{index + 1}</span>{row.title || '未命名记录'}
              </li>)}</ol>
              {!!preview.unmatchedColumns.length && <p className="db-hint">跳过未匹配、重复或只读的列 · {preview.unmatchedColumns.join('、')}</p>}
              {!!preview.invalidCells && <p className="db-hint">将跳过 {preview.invalidCells} 个无效值和没有可导入内容的行。</p>}
              <div className="db-flex db-end">
                <Button onClick={close}>取消</Button>
                <Button className="db-primary" disabled={!preview.rows.length} onClick={() => {
                  session.createRows(preview.rows)
                  close()
                }}>导入 {preview.rows.length} 条记录</Button>
              </div>
            </motion.div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>}
    </AnimatePresence>
  </>
}
