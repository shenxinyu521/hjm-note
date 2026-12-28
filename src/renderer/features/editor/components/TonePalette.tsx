import { Check, X } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { SPRING_SNAPPY } from '../../../motion'
import { blockTones, textTones, toneLabels, type BlockTone, type Tone } from '../extensions/ToneExtensions'

type Options = { active?: string } & (
  { kind: 'block'; onPick: (tone: BlockTone | null) => void } |
  { kind: 'text' | 'highlight'; onPick: (tone: Tone | null) => void }
)

export function TonePalette(props: Options) {
  const { kind, active } = props
  const reduced = useReducedMotion()
  const label = { block: '块底色', text: '文字颜色', highlight: '荧光高亮' }[kind]
  const tones = kind === 'block' ? blockTones : textTones
  const transition = reduced ? { duration: 0 } : SPRING_SNAPPY
  return <div className="ed-palette" data-kind={kind} role="group" aria-label={label}>
    <span className="ed-micro">{label}</span>
    <div className="ed-swatches">
      {[null, ...tones].map(tone => {
        const name = tone ? toneLabels[tone] + label : kind === 'highlight' ? '清除高亮' : '默认' + label
        const selected = (active ?? null) === tone
        return <motion.button type="button" className="ed-swatch" key={tone ?? 'default'} data-tone={tone}
          title={name} aria-label={name} aria-pressed={selected} transition={transition}
          whileTap={reduced ? undefined : { scale: .97 }} onClick={() => {
            if (props.kind !== 'block') props.onPick(tone)
            else if (tone !== 'muted') props.onPick(tone)
          }}>
          {kind === 'text' ? 'A' : !tone ? <X size={13} /> : selected && <Check size={14} />}
        </motion.button>
      })}
    </div>
  </div>
}
