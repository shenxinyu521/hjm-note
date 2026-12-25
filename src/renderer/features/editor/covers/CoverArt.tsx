import { memo, useId } from 'react'
import { MountainCover } from '../../../components/MountainCover'
import type { CoverPresetId } from '../covers'

// Draw the print at a fixed size. Geometry is deterministic so the picker,
// banner and reopened document show exactly the same composition.
function series(count: number, draw: (i: number) => string) {
  return Array.from({ length: count }, (_, i) => draw(i)).join('')
}

function cedarLine(depth: number) {
  return series(310, i => {
    const x = i * 3 - 10
    const y = Math.round(108 + depth * 40 + 26 * Math.sin(i / 39 + depth * 2) + 7 * Math.sin(i / 13))
    const h = Math.round((9 + depth * 10) * (1.15 + .46 * Math.sin(i * 73) + .38 * Math.sin(i * 11)))
    const w = Math.round(h / 6)
    let tree = 'M' + x + ' ' + (y - h)
    for (const [dx, dy] of [[-.4, .34], [.18, -.04], [-.45, .34], [.31, -.06], [-.64, .42],
      [2, 0], [-.64, -.42], [.31, .06], [-.45, -.34], [.18, .04]] as const) {
      tree += 'l' + (dx * w).toFixed(1) + ' ' + (dy * h).toFixed(1)
    }
    return tree + 'zM' + x + ' ' + (y - 4) + 'v200h4V' + (y - 4) + 'z'
  })
}
const forest = [cedarLine(0), cedarLine(1), cedarLine(2)]
const fibers = series(260, i => 'M' + i * 97 % 900 + ' ' + i * 73 % 229 +
  'q4 ' + (i % 5 - 2) + ' ' + (i % 11 + 3) + ' ' + (i % 7 - 3))
const brush = series(54, i => 'M' + (i * 71 % 177 - 39) + ' ' + (195 + i * 3 % 46) +
  'C315 ' + (198 - i) + ' 475 ' + (70 + i * 2) + ' ' + (674 + i * 39 % 250) + ' ' + (22 + i * 19 % 62))
const ripples = series(190, i => 'M' + Math.floor(450 + 458 * Math.sin(i * 38)) + ' ' +
  (136 + i * 71 % 94) + 'h' + (i * 37 % 64 + 4))

function Artwork({ preset, wash }: { preset: Exclude<CoverPresetId, 'mountains'>; wash: string }) {
  switch (preset) {
    case 'terracotta-silk': return <>
      <path fill="var(--print-mid)" d="M0 0h900v228H0z" />
      <path fill={wash} d="M0 0h900v20C712 172 569 35 336 125S102 164 0 154Z" />
      <path fill="var(--print-dark)" opacity=".75" d="M0 23C249 243 344 53 562 89S794 130 900 6v222H0Z" />
      <path fill={wash} d="M0 17C219 214 306 75 510 84S754 253 900 89v139H0Z" />
      <path fill="var(--print-light)" opacity=".34" d="M0 17C153 163 229 132 342 106C185 161 116 135 0 17Z" />
      <path fill={wash} opacity=".94" d="M0 125C245 273 345 27 610 143Q774 232 900 145V228H0Z" />
      <g fill="none" stroke="var(--print-light)" opacity=".18" strokeWidth=".6">
        {Array.from({ length: 19 }, (_, i) => <path key={i} transform={'translate(0 ' + i * 2 + ')'}
          d="M0 37C228 245 345 24 582 102S803 191 900 85" />)}
      </g>
    </>
    case 'warm-parchment': return <>
      <path fill="var(--print-light)" d="M0 0H900V228H0Z" />
      <path fill="var(--print-mid)" opacity=".54" d="M0 0H900V228H0Z" />
      <path fill={wash} d="M0 0H660L644 17 648 18 617 53 606 72 602 71 582 94 581 101 560 119 535 157 514 172 472 228H0Z" />
      <path fill="var(--print-light)" opacity=".6" d="M0 0H261L230 23 219 21 210 33 169 64 155 69 134 88 111 101 90 133 61 148 26 185 0 198Z" />
      <path fill={wash} opacity=".8" d="M595 228L640 184 662 175 703 140 742 124 766 105 778 104 813 75 840 64 900 18V228Z" />
      <path d={fibers} stroke="var(--print-dark)" fill="none" opacity=".18" strokeWidth=".8" />
      <path d={fibers} transform="translate(12 8)" stroke="var(--print-light)" fill="none" opacity=".67" strokeWidth="1.3" />
    </>
    case 'cedar-fog': return <>
      <path fill={wash} d="M0 0h900v228H0z" />
      {forest.map((line, i) => <g key={i}>
        <path d={line} fill="var(--print-dark)" opacity={.35 + i * .24} />
        <path fill="var(--print-light)" opacity={.43 - i * .13} transform={'translate(0 ' + i * 40 + ')'}
          d="M0 99Q240 132 509 88T900 100V228H0Z" />
      </g>)}
      <path d="M16 228Q381 130 691 206T900 177V228Z" fill="var(--print-dark)" opacity=".52" />
    </>
    case 'amber-horizon': return <>
      <path fill={wash} transform="rotate(180 450 114)" d="M0 0h900v228H0z" />
      <circle cx="570" cy="113" r="53" fill="var(--print-light)" />
      <path fill="var(--print-mid)" d="M0 130Q107 104 204 115T430 127L570 129 735 122Q837 109 900 103V228H0Z" />
      <path fill="var(--print-dark)" opacity=".8" d="M0 96L129 123 349 134H602L786 125 900 113V228H0Z" />
      <path fill={wash} opacity=".65" d="M0 134H900V228H0Z" />
      <g stroke="var(--print-light)" fill="none">
        <path d={ripples} strokeWidth=".85" opacity=".46" />
        <path d="M522 135h96m-87 4h72m-64 5h61m-88 5h62m-23 6h54m-67 6h41m-19 7h43m-72 6h47m-17 7h20m-35 9h56" strokeWidth="2" />
      </g>
    </>
    case 'obsidian-ink': return <>
      <path fill={wash} d="M0 0H900V228H0Z" />
      <path fill="var(--print-dark)" opacity=".9" d="M0 130C268 276 510 27 900 21V0H0Z" />
      <path fill="var(--print-light)" opacity=".11" d="M0 201C200 210 430 108 780 65Q418 131 177 228H0Z" />
      <path d={brush} stroke="var(--print-dark)" opacity=".55" strokeWidth="1.1" fill="none" />
      <path d={brush} transform="rotate(-8 450 114)" stroke="var(--print-light)" opacity=".13" strokeWidth=".7" fill="none" />
      <circle cx="627" cy="83" r="16" fill="oklch(.63 .112 43)" />
    </>
    case 'alpine-mineral': return <>
      <path fill={wash} d="M0 0h900v228H0z" />
      <path fill="var(--print-dark)" d="M0 0H296L233 70 163 91 130 120 77 129 0 226Z" />
      <path fill="var(--print-mid)" d="M0 196L156 110 228 80 267 62 370 0H712L507 155 369 228H0Z" />
      <path fill="var(--print-dark)" opacity=".6" d="M149 228L247 151 348 132 392 84 519 42 616 0H740L645 80 571 102 396 228Z" />
      <path fill={wash} d="M237 228L296 179 373 159 442 105 575 83 703 0H900V228Z" />
      <path fill="var(--print-dark)" opacity=".72" d="M480 228L674 128 702 119 758 72 808 58 900 7V228Z" />
      <g fill="none" stroke="var(--print-light)" opacity=".63">
        <path d="M74 228L197 102 261 84 295 53 416 0M225 228L295 178 376 158 441 104 575 82 703 0M493 228L631 161 666 132 704 123 771 74 900 14" />
        <path strokeWidth="3" d="M296 179L327 164 376 158M469 99L540 90 592 71M167 136L212 100" />
      </g>
    </>
    case 'sage-linen': return <>
      <path fill={wash} d="M0 0h900v228H0z" />
      <g stroke="var(--print-dark)" strokeWidth=".8" opacity=".22">
        <path d={series(450, i => 'M' + i * 2 + ' 0v228')} />
        <path d={series(114, i => 'M0 ' + i * 2 + 'h900')} />
      </g>
      {[0, 1, 2].map(i => <g key={i} transform={['translate(188 -22) rotate(16)', 'translate(783 -20) rotate(-19)',
        'translate(644 58) rotate(20)'][i]} fill="var(--print-dark)" opacity={i === 2 ? .23 : .52}>
        <path d="M0 260Q-21 112 62 -23" fill="none" stroke="var(--print-dark)" strokeWidth="2" />
        {Array.from({ length: 8 }, (_, n) => <path key={n}
          transform={'translate(' + (3 + .96 * n * n) + ' ' + (195 - 25 * n) + ') rotate(' + (n % 2 ? -44 : 76) + ')'}
          d="M0 0Q-21 -41 0 -83Q16 -34 0 0" />)}
      </g>)}
    </>
  }
}

export const CoverArt = memo(function CoverArt({ preset }: { preset: CoverPresetId }) {
  const id = 'ed-cover-' + useId()
  if (preset === 'mountains') return <MountainCover />
  return <svg aria-hidden="true" data-ed-print={preset} viewBox="0 0 900 228" preserveAspectRatio="xMidYMid slice">
    <defs>
      <linearGradient id={id} x2={preset === 'terracotta-silk' ? '.2' : '0'} y2="1">
        <stop stopColor="var(--print-light)" />
        <stop offset=".54" stopColor="var(--print-mid)" />
        <stop offset="1" stopColor="var(--print-dark)" />
      </linearGradient>
      <filter id={id + '-grain'}>
        <feTurbulence type="fractalNoise" baseFrequency=".72" numOctaves="3" stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
    </defs>
    <Artwork preset={preset} wash={'url(#' + id + ')'} />
    <path d="M0 0h900v228H0z" filter={'url(#' + id + '-grain)'} opacity={preset === 'warm-parchment' ? .34 : .14} />
  </svg>
})
