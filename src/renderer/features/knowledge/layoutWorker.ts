import { simulate, type Layout, type LayoutMessage } from './layout'

let layout: Layout | undefined
self.onmessage = ({ data }: MessageEvent<LayoutMessage>) => {
  if (data.type === 'start') {
    layout?.stop()
    layout = simulate(data.input, positions => self.postMessage(positions, { transfer: [positions.buffer] }))
  } else layout?.change(data)
}
