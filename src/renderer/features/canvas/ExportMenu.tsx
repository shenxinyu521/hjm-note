import * as Menu from '@radix-ui/react-dropdown-menu'
import { Check, Download, FileImage, Grid3X3, PenTool } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { SPRING_SNAPPY } from '../../motion'
import type { CanvasExportFormat } from './canvasExport'
import { usePop } from './ui'

interface Props {
  busy: boolean
  hasFrame: boolean
  dots: boolean
  setDots: (dots: boolean) => void
  download: (format: CanvasExportFormat, frameOnly: boolean) => void
}

export function ExportMenu({ busy, hasFrame, dots, setDots, download }: Props) {
  const pop = usePop()
  const reduced = useReducedMotion()
  const formats = (frame: boolean) => <>
    <Menu.Item onSelect={() => download('png', frame)}>
      <FileImage size={15} />{frame ? '导出画框为 2x PNG' : '导出整块白板为 2x PNG'}
    </Menu.Item>
    <Menu.Item onSelect={() => download('svg', frame)}>
      <PenTool size={15} />{frame ? '导出画框为 SVG' : '导出整块白板为 SVG'}
    </Menu.Item>
  </>
  return <Menu.Root modal={false}>
    <Menu.Trigger asChild>
      <motion.button type="button" className="cv-export cv-glass" aria-label="导出白板" disabled={busy}
        whileTap={reduced ? undefined : { scale: .97 }} transition={SPRING_SNAPPY}>
        <Download size={15} /><span>{busy ? '正在导出…' : '导出'}</span>
      </motion.button>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Content asChild align="end" sideOffset={8} collisionPadding={12} aria-label="导出选项">
        <motion.div className="cv-export-menu cv-glass" data-cv-input {...pop}>
          {formats(false)}
          {hasFrame && <Menu.Group>
            <Menu.Separator />
            <Menu.Label className="cv-export-label">仅导出选中分组 Frame</Menu.Label>
            {formats(true)}
          </Menu.Group>}
          <Menu.Separator />
          <Menu.CheckboxItem checked={dots} onCheckedChange={checked => setDots(checked === true)}
            onSelect={event => event.preventDefault()}>
            <Grid3X3 size={15} />保留点阵背景<Menu.ItemIndicator><Check size={14} /></Menu.ItemIndicator>
          </Menu.CheckboxItem>
        </motion.div>
      </Menu.Content>
    </Menu.Portal>
  </Menu.Root>
}
