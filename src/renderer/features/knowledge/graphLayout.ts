import { simulate, type Layout, type LayoutInput, type LayoutMessage } from './layout'

/** Large layouts should never consume the canvas interaction budget. */
export function startLayout(input: LayoutInput, frame: (positions: Float32Array) => void): Layout {
  if (input.nodes.length < 180 || typeof Worker === 'undefined') return simulate(input, frame)
  let worker: Worker
  try {
    worker = new Worker(new URL('./layoutWorker.ts', import.meta.url), { type: 'module' })
  } catch {
    return simulate(input, frame)
  }
  let fallback: Layout | undefined
  let stopped = false
  worker.onmessage = ({ data }: MessageEvent<Float32Array>) => { if (!stopped) frame(data) }
  worker.onerror = event => {
    event.preventDefault()
    worker.terminate()
    if (!stopped && !fallback) fallback = simulate(input, frame)
  }
  worker.postMessage({ type: 'start', input } satisfies LayoutMessage)
  return {
    change(change) {
      if (fallback) fallback.change(change)
      else worker.postMessage(change)
    },
    stop() {
      stopped = true
      worker.terminate()
      fallback?.stop()
    }
  }
}
