import { describe, expect, it } from 'vitest'
import { createClothSim, type ClothFeel, type ClothRig, type Solid } from '../src/core/index.ts'

/*
 * THE SOLVER on a sheet of 7 x 7 handles 0.1 apart, made hanging straight down in the x-y plane, its top
 * row held: what any garment is to it.
 */
const SIDE = 7
const GAP = 0.1

function sheet(): ClothRig {
  const count = SIDE * SIDE
  const rest = new Float32Array(count * 3)
  const held = new Uint8Array(count)
  const along = new Float32Array(count)
  const anchor = new Int32Array(count)
  const edges: Array<number> = []
  for (let row = 0; row < SIDE; row += 1) {
    for (let col = 0; col < SIDE; col += 1) {
      const n = row * SIDE + col
      rest.set([col * GAP, 1 - row * GAP, 0], n * 3)
      held[n] = row === 0 ? 1 : 0
      along[n] = row * GAP
      anchor[n] = row === 0 ? -1 : col
      if (col + 1 < SIDE) edges.push(n, n + 1)
      if (row + 1 < SIDE) edges.push(n, n + SIDE)
    }
  }
  return {
    count,
    rest,
    bones: new Uint32Array(count * 4),
    shares: new Float32Array(count * 4),
    held,
    edges: Uint32Array.from(edges),
    along,
    anchor,
    depth: new Float32Array(count),
    own: new Uint32Array(0),
    near: new Uint32Array(0),
    weights: new Float32Array(0),
    spacing: GAP,
  }
}

const FEEL: ClothFeel = { metre: 1, stiffness: 0.9, bending: 0.2, damping: 0.3, friction: 0.5, gravity: 1, g: 9.81, maxDistance: 0 }
const SAME = new Float32Array(0)

/** A box, its half sizes along x, y and z, in its own space. */
function box(hx: number, hy: number, hz: number): Solid {
  return {
    directions: Float32Array.from([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1]),
    reach: Float32Array.from([hx, hx, hy, hy, hz, hz]),
    centre: [0, 0, 0],
    radius: Math.hypot(hx, hy, hz),
  }
}

/** A solid's own-space-to-scene matrix: moved to (x, y, z). */
const at = (x: number, y: number, z: number) => Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1])

const distance = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number) =>
  Math.hypot(a[i * 3] - b[j * 3], a[i * 3 + 1] - b[j * 3 + 1], a[i * 3 + 2] - b[j * 3 + 2])

describe('the solver', () => {
  it('swings when the body moves and settles again without stretching or flying off', () => {
    const rig = sheet()
    const sim = createClothSim(rig, FEEL, [], 1)
    const base = rig.rest.slice()
    sim.reset(base, SAME)
    // The body steps 0.3 to the side over a fifth of a second, then stands.
    for (let frame = 0; frame < 120; frame += 1) {
      const shift = Math.min(1, frame / 12) * 0.3
      for (let n = 0; n < rig.count; n += 1) base[n * 3] = rig.rest[n * 3] + shift
      sim.step(1 / 60, base, SAME)
      expect(sim.at.every(Number.isFinite)).toBe(true)
    }
    expect(sim.free).toBe(rig.count - SIDE)
    // Held handles are where the body carries them.
    for (let n = 0; n < SIDE; n += 1) expect(distance(sim.at, n, base, n)).toBeLessThan(1e-6)
    // No neighbours further apart than a little over how they were made.
    for (let e = 0; e < rig.edges.length; e += 2) expect(distance(sim.at, rig.edges[e], sim.at, rig.edges[e + 1])).toBeLessThan(GAP * 1.1)
    // Settled back near the garment's own shape, where the body now carries it.
    let off = 0
    for (let n = 0; n < rig.count; n += 1) off = Math.max(off, distance(sim.at, n, base, n))
    expect(off).toBeLessThan(0.1)
  })

  it('never lets a handle further from where the bones carry it than the cloth above it is long', () => {
    const rig = sheet()
    const sim = createClothSim(rig, FEEL, [], 1)
    const base = rig.rest.slice()
    sim.reset(base, SAME)
    // A violent shake, back and forth every frame.
    for (let frame = 0; frame < 60; frame += 1) {
      const shift = frame % 2 === 0 ? 0.25 : -0.25
      for (let n = 0; n < rig.count; n += 1) base[n * 3 + 2] = shift
      sim.step(1 / 60, base, SAME)
      for (let n = SIDE; n < rig.count; n += 1) expect(distance(sim.at, n, base, n)).toBeLessThanOrEqual(rig.along[n] * 0.9 + 1e-4)
    }
  })

  it('keeps the cloth outside a solid that moves into it, but leaves one it was made inside as deep as it was', () => {
    const rig = sheet()
    const solids = [box(0.15, 0.15, 0.15)]
    const sim = createClothSim(rig, FEEL, solids, 1)
    // Made with the box far away: nothing of the sheet inside it.
    sim.fit(
      0,
      Float32Array.from(rig.rest, (v, i) => (i % 3 === 2 ? v - 5 : v)),
    )
    const base = rig.rest.slice()
    sim.reset(base, at(0.3, 0.5, -5))
    // A knee comes forward through the middle of the sheet.
    for (let frame = 0; frame <= 30; frame += 1) {
      const z = -0.5 + (frame / 30) * 0.55
      sim.step(1 / 60, base, at(0.3, 0.55, z))
    }
    const z = 0.05
    for (let n = SIDE; n < rig.count; n += 1) {
      const x = sim.at[n * 3] - 0.3
      const y = sim.at[n * 3 + 1] - 0.55
      const inside = Math.abs(x) < 0.15 && Math.abs(y) < 0.15 && Math.abs(sim.at[n * 3 + 2] - z) < 0.15
      expect(inside).toBe(false)
    }
  })

  it('keeps the cloth in front of a thin leg that sweeps through it in one step', () => {
    // A high knee on a slow frame (0.1 s: eight steps of 1/80 s). The leg goes further in a
    // step than half its thickness; pushed out by the nearest face, the cloth would come out behind it.
    // It goes out by the face it came in by.
    const rig = sheet()
    const sim = createClothSim(rig, FEEL, [box(0.5, 0.1, 0.01)], 1)
    sim.fit(
      0,
      Float32Array.from(rig.rest, (v, i) => (i % 3 === 2 ? v - 5 : v)),
    )
    const base = rig.rest.slice()
    sim.reset(base, at(0.3, 0.55, -0.2))
    let z = -0.2
    for (let frame = 0; frame < 20; frame += 1) {
      z = Math.min(0.1, z + 0.24)
      sim.step(0.1, base, at(0.3, 0.55, z))
    }
    // Rows 4 and 5 hang across the leg: in front of it, none behind it or in it.
    for (const row of [4, 5]) {
      for (let col = 1; col < SIDE - 1; col += 1) expect(sim.at[(row * SIDE + col) * 3 + 2]).toBeGreaterThan(z + 0.01)
    }
  })

  it('turns each handle with the cloth around it', () => {
    const rig = sheet()
    const sim = createClothSim(rig, { ...FEEL, gravity: 0 }, [], 1)
    const base = rig.rest.slice()
    sim.reset(base, SAME)
    sim.step(1 / 60, base, SAME)
    // Hanging as it was made: no handle has turned.
    for (let n = 0; n < rig.count; n += 1) expect(Math.abs(sim.turn[n * 4 + 3])).toBeCloseTo(1, 3)
  })
})

describe('painted freedom', () => {
  /** How far, on average over a second, the cloth trails a body swaying side to side. */
  function trail(freedom: number): number {
    const rig = sheet()
    const sim = createClothSim(rig, FEEL, [], 1, new Float32Array(rig.count).fill(freedom))
    sim.reset(rig.rest.slice(), SAME)
    const moved = rig.rest.slice()
    let sum = 0
    for (let frame = 1; frame <= 60; frame += 1) {
      const sway = 0.3 * Math.sin((frame / 60) * 2 * Math.PI * 2)
      for (let n = 0; n < rig.count; n += 1) moved[n * 3] = rig.rest[n * 3] + sway
      sim.step(1 / 60, moved, SAME)
      for (let n = 0; n < rig.count; n += 1) sum += distance(sim.at, n, moved, n)
    }
    return sum / (60 * rig.count)
  }

  it('keeps the cloth nearer the body the less free it is painted', () => {
    const free = trail(1)
    const some = trail(0.7)
    const little = trail(0.3)
    expect(some).toBeLessThan(free)
    expect(little).toBeLessThan(some)
  })
})

/** One arm's probe in front of the sheet, "out" being +z. */
const probe = (x: number, y: number, z: number, radius = 0.02) => Float32Array.from([x, y, z, 0, 0, 1, radius])
const ALL = SIDE * SIDE

describe('arms and cloth', () => {
  const run = (arm: Float32Array, frames: number, from: Float32Array = arm, solids: Array<Solid> = [], places = SAME, ofArm = new Uint8Array(solids.length)) => {
    const rig = sheet()
    const sim = createClothSim(rig, FEEL, solids, 1, null, { under: new Uint8Array(ALL).fill(1), solids: ofArm, count: 1 })
    solids.forEach((_, c) => sim.fit(c, Float32Array.from({ length: ALL * 3 }, () => 9)))
    sim.reset(rig.rest, places, undefined, from)
    const now = new Float32Array(from)
    const seen: Array<number> = []
    for (let f = 1; f <= frames; f += 1) {
      const t = Math.min(1, f / 20)
      for (let i = 0; i < now.length; i += 1) now[i] = from[i] + (arm[i] - from[i]) * t
      const before = Float32Array.from(sim.at)
      sim.step(1 / 60, rig.rest, places, undefined, now)
      seen.push(Math.max(...Array.from({ length: ALL }, (_, n) => distance(sim.at, n, before, n))))
    }
    return { rig, sim, seen }
  }
  /** How far out the sheet is at a place between four handles: where a finger would come through. */
  const between = (at: Float32Array, row: number, col: number) =>
    [0, 1, SIDE, SIDE + 1].reduce((sum, k) => sum + at[(row * SIDE + col + k) * 3 + 2], 0) / 4

  it('keeps the cloth on the body\'s side of a finger that comes in between two handles', () => {
    const { sim } = run(probe(0.35, 0.65, -0.08), 60, probe(0.35, 0.65, 0.1))
    expect(between(sim.at, 3, 3)).toBeLessThan(-0.08)
  })

  it('brings cloth that began over the hand under it', () => {
    const { sim } = run(probe(0.35, 0.65, -0.06), 40)
    expect(between(sim.at, 3, 3)).toBeLessThan(-0.06)
  })

  it('takes hold of cloth without a jump', () => {
    // An arm that is suddenly behind the sheet: under it within a few frames, none of them a leap.
    const rig = sheet()
    const sim = createClothSim(rig, FEEL, [], 1, null, { under: new Uint8Array(ALL).fill(1), solids: new Uint8Array(0), count: 1 })
    sim.reset(rig.rest, SAME, undefined, probe(0.35, 0.65, 1))
    let most = 0
    for (let f = 0; f < 30; f += 1) {
      const before = Float32Array.from(sim.at)
      sim.step(1 / 60, rig.rest, SAME, undefined, probe(0.35, 0.65, -0.08))
      for (let n = 0; n < ALL; n += 1) most = Math.max(most, distance(sim.at, n, before, n))
    }
    expect(between(sim.at, 3, 3)).toBeLessThan(-0.08)
    expect(most).toBeLessThan(0.08)
  })

  it('leaves cloth far out beyond the arm, and cloth beside it, where they are', () => {
    const { rig, sim } = run(probe(0.3, 0.6, -0.4), 30)
    for (let n = 0; n < ALL; n += 1) expect(distance(sim.at, n, rig.rest, n)).toBeLessThan(0.02)
    const beside = run(probe(0.9, 0.6, -0.05), 30)
    for (let n = 0; n < ALL; n += 1) expect(distance(beside.sim.at, n, beside.rig.rest, n)).toBeLessThan(0.02)
  })

  it('presses cloth no more than a little way into the body behind it', () => {
    const { sim } = run(probe(0.35, 0.65, -0.2), 60, probe(0.35, 0.65, 0.05), [box(1, 1, 0.1)], at(0.35, 0.65, -0.13))
    for (let n = SIDE; n < ALL; n += 1) expect(sim.at[n * 3 + 2]).toBeGreaterThan(-0.03 - 0.02 - 1e-4)
  })

  it('does not also push that cloth out of the arm\'s own solids', () => {
    // The arm's solid lies behind the sheet and reaches through it: as a solid it would push the sheet out, over itself.
    const { sim } = run(probe(0.35, 0.65, -0.05), 30, undefined, [box(0.05, 0.05, 0.08)], at(0.35, 0.65, -0.05), Uint8Array.from([1]))
    expect(between(sim.at, 3, 3)).toBeLessThan(-0.05)
  })
})
