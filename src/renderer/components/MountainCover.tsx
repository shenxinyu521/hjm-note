import { memo } from 'react'

// A small, offline vector print. The same contours use each theme's paper, ink and accent.
type Point = [number, number]

function ridge(points: Point[], seed: number, roughness: number, trees = 0, baseline = 190) {
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const path: string[] = []
  let forest = ''
  function line(a: Point, b: Point) {
    const span = b[0] - a[0]
    if (span > 2) {
      const mid: Point = [(a[0] + b[0]) / 2,
        (a[1] + b[1]) / 2 + (random() - .5) * roughness * Math.sqrt(span)]
      line(a, mid)
      line(mid, b)
      return
    }
    const [x, y] = a
    path.push(x.toFixed(1) + ',' + y.toFixed(1))
    if (!trees || random() > .5) return
    const height = trees * (.1 + random() ** 2) * (.5 + Math.abs(x - 450) / 700)
    const width = height * (.12 + random() * .14)
    forest += 'M' + x.toFixed(1) + ' ' + (y - height).toFixed(1)
    for (const [dx, dy] of [[-.55, .52], [.28, -.06], [-.56, .32], [.4, -.07], [-.68, .34],
      [2.22, 0], [-.68, -.34], [.4, .07], [-.56, -.32], [.28, .06], [-.55, -.52]] as const) {
      forest += 'l' + (dx * width).toFixed(1) + ' ' + (dy * height).toFixed(1)
    }
    forest += 'Z'
  }
  for (let i = 1; i < points.length; i++) line(points[i - 1]!, points[i]!)
  return 'M' + path.join(' ') + 'L' + points.at(-1)![0] + ',' + baseline + 'H' + points[0]![0] + 'Z' + forest
}

const far = ridge([[0, 61], [88, 47], [145, 67], [210, 43], [234, 50], [312, 30], [366, 57],
  [382, 54], [442, 74], [481, 70], [550, 91], [626, 83], [697, 56], [741, 61], [821, 40], [900, 58]], 11, 1.4)
const middle = ridge([[0, 48], [103, 71], [160, 70], [209, 85], [273, 59], [336, 84], [385, 84],
  [503, 109], [612, 90], [659, 96], [721, 79], [781, 70], [893, 34], [902, 45]], 141, 1.1)
const near = ridge([[0, 85], [123, 78], [190, 95], [245, 90], [304, 108], [361, 109], [410, 119],
  [490, 124], [540, 117], [615, 122], [694, 99], [728, 101], [811, 68], [900, 63]], 38, .85, 4)
const left = ridge([[-1, 73], [37, 86], [100, 105], [155, 110], [221, 126], [294, 130], [378, 146]], 68, .75, 13, 146)
const right = ridge([[586, 159], [640, 153], [716, 134], [757, 134], [826, 105], [903, 74]], 26, 1, 17, 159)
const shore = ridge([[-2, 104], [36, 123], [91, 134], [147, 136], [203, 154], [323, 171], [410, 181]], 1, .7, 26)
const pines = ridge([[690, 179], [756, 169], [819, 144], [857, 137], [905, 108]], 19, .9, 44)

export const MountainCover = memo(function MountainCover() {
  return <svg className="mountains" viewBox="0 0 900 180" preserveAspectRatio="xMidYMid slice" aria-hidden>
    <defs>
      <linearGradient id="sky" x2="0" y2="1">
        <stop stopColor="var(--sky)" /><stop offset=".9" stopColor="var(--bg-canvas)" />
      </linearGradient>
      <linearGradient id="mist" x2="0" y2="1">
        <stop stopColor="var(--ridge)" /><stop offset="1" stopColor="var(--sky)" />
      </linearGradient>
      <linearGradient id="water" x2="0" y2="1">
        <stop stopColor="var(--haze)" /><stop offset="1" stopColor="var(--sky)" />
      </linearGradient>
      <filter id="paper-grain">
        <feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="3" stitchTiles="stitch" />
        <feColorMatrix type="saturate" values="0" />
      </filter>
    </defs>
    <path fill="url(#sky)" d="M0 0h900v180H0z" />
    <circle cx="612" cy="57" r="30" fill="var(--sun)" />
    <g fill="var(--bg-canvas)" opacity=".54">
      <path d="M420 56q40-2 55-4t38 0q8-4 29-1t68 5zM569 68l49-3 24 1 38-4 42 6zM80 35l43-3 21 1 11-2 27 1 41 3z" />
    </g>
    <path d={far} fill="var(--haze)" />
    <path d={middle} fill="url(#mist)" />
    <path d={near} fill="var(--near)" />
    <path fill="url(#water)" d="M0 127q240-2 450 0t450 0v53H0Z" />
    <path d="M222 128h507l-258 2 32 2-117 2 88 1-77 1-91-5zm326 5 91-2 87 1-43 7-120 3 60-4 14-3z" fill="var(--near)" opacity=".42" />
    <path d="M532 130h35m12 2h38m-69 4h77m-55 4h37m-100 8h92m-173-5h38m-105-6h31m184 17h40m-165 10h75m-193 5h74"
      stroke="var(--bg-canvas)" strokeWidth="1.5" opacity=".8" />
    <path d={left} fill="var(--bank)" />
    <path d={right} fill="var(--bank)" />
    <path d="M186 146h193l-63 2 95 5-193 6zm376 13h157l-11 13-98 3 52-7z" fill="var(--bank)" opacity=".5" />
    <path d={shore} fill="var(--forest)" />
    <path d={pines} fill="var(--forest)" />
    <g fill="none" stroke="var(--forest)" strokeWidth="1.6" strokeLinecap="round">
      <path d="M425 38q6-1 9 3 3-6 10-7m4 13q4-1 7 2 4-5 7-5m-6-18q5 0 7 2 2-4 6-5" />
    </g>
    <path filter="url(#paper-grain)" opacity=".15" d="M0 0h900v180H0z" />
  </svg>
})
