import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force'

export interface Forces { charge: number; distance: number; gravity: number }
export const defaultForces: Forces = { charge: 360, distance: 106, gravity: 6 }
export interface Point extends SimulationNodeDatum {
  id: string
  x: number
  y: number
  radius: number
}

export interface LayoutInput {
  nodes: Point[]
  links: { source: string; target: string }[]
  forces: Forces
  reduced: boolean
}
export type LayoutChange =
  | { type: 'forces'; forces: Forces }
  | { type: 'pin'; index: number; x: number | null; y: number | null }
export type LayoutMessage = LayoutChange | { type: 'start'; input: LayoutInput }

export interface Layout {
  change: (change: LayoutChange) => void
  stop: () => void
}

// D3 mutates its inputs. Keep IDs, endpoints and all drawing state outside this copy.
export function simulate(input: LayoutInput, frame: (positions: Float32Array) => void): Layout {
  const nodes = input.nodes.map(node => ({ ...node }))
  const links = forceLink<Point, { source: string; target: string }>(input.links.map(link => ({ ...link })))
    .id(node => node.id)
  const charge = forceManyBody<Point>().distanceMin(12).theta(.95)
  const x = forceX<Point>(0)
  const y = forceY<Point>(0)
  const sim = forceSimulation(nodes).stop()
    .force('links', links).force('charge', charge).force('x', x).force('y', y)
    .force('collide', forceCollide<Point>().radius(node => node.radius + 12).strength(.9))
    .velocityDecay(.42).alphaDecay(.055)
  function send() {
    const output = new Float32Array(nodes.length * 2)
    for (let i = 0; i < nodes.length; i++) {
      output[i * 2] = nodes[i]!.x
      output[i * 2 + 1] = nodes[i]!.y
    }
    frame(output)
  }
  function apply(forces: Forces) {
    charge.strength(-forces.charge)
    links.distance(forces.distance)
    x.strength(forces.gravity / 100)
    y.strength(forces.gravity / 100)
  }
  function resume(alpha: number) {
    sim.alpha(Math.max(sim.alpha(), alpha))
    if (input.reduced) {
      sim.tick(96)
      send()
    } else sim.restart()
  }
  apply(input.forces)
  sim.on('tick', send)
  if (!input.reduced) {
    sim.tick(nodes.length > 180 ? 3 : 12)
    send()
  }
  resume(.45)
  return {
    stop: () => sim.stop(),
    change(change) {
      if (change.type === 'forces') apply(change.forces)
      else {
        const node = nodes[change.index]
        if (!node) return
        node.fx = change.x
        node.fy = change.y
      }
      resume(change.type === 'pin' ? .22 : .55)
    }
  }
}
