import { describe, expect, it } from 'vitest'
import {
  Cover, COVER_FULL, COVER_LIGHT, createClothSim, facesOf, lyingOver, seekSurface, Surface, tieTo, TIES,
  type ClothFeel, type ClothRig, type LayerMesh, type SurfacePart,
} from '../src/core/index.ts'

/*
 * THE SKIN UNDER THE CLOTH (`surface.ts`), what the solver makes of it, the last pass over the drawn garment
 * (`cover.ts`), and what lies over a garment (`layers.ts`), on a LEG: a tube standing on the origin, as wide as
 * a thigh, a metre high, all of it carried by bone 0.
 */
const LEG = 0.08
const NOBODY = new Uint8Array(1024)
const NO_ARMS = new Uint8Array(8)
const HERE = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
const at = (x: number, y: number, z: number) => Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1])
const EVERYWHERE = Float32Array.from([0, 0.5, 0, 0, 0, 0, 0, 1, 0])

/** A tube about a line up through (x, 0, z), carried by `bone`. */
function tube(radius: number, { bone = 0, z = 0, low = 0, high = 1, rowsEach = 0.04, round = 24 } = {}) {
  const rows = Math.max(2, Math.round((high - low) / rowsEach))
  const points: number[] = []
  const normals: number[] = []
  const index: number[] = []
  for (let r = 0; r <= rows; r += 1) {
    for (let c = 0; c < round; c += 1) {
      const a = (c / round) * 2 * Math.PI
      points.push(radius * Math.cos(a), low + ((high - low) * r) / rows, z + radius * Math.sin(a))
      normals.push(Math.cos(a), 0, Math.sin(a))
      if (r === rows) continue
      const n = r * round + c
      const next = r * round + ((c + 1) % round)
      index.push(n, n + round, next, next, n + round, next + round)
    }
  }
  const count = points.length / 3
  const skinIndex = new Uint32Array(count * 4).fill(bone)
  const skinWeight = new Float32Array(count * 4)
  for (let i = 0; i < count; i += 1) skinWeight[i * 4] = 1
  return {
    points: Float32Array.from(points),
    normals: Float32Array.from(normals),
    index,
    skinIndex,
    skinWeight,
    limb: new Int32Array(count).fill(1),
    skip: null,
    drawn: null,
  } satisfies SurfacePart
}

function surfaceOf(parts: SurfacePart[], outerOver: Surface | null = null, matrices = HERE) {
  const surface = Surface.create(parts, 0.015, EVERYWHERE, 2, outerOver)
  if (!surface) throw new Error('no surface')
  surface.pose(matrices, true)
  return surface
}

describe('the skin under a garment', () => {
  it('goes where its bone carries it, and remembers where it was', () => {
    const skin = surfaceOf([tube(LEG)])
    skin.pose(at(0.2, 0, 0), false)
    for (let i = 0; i < skin.count; i += 1) {
      expect(skin.at[i * 3] - skin.atBefore[i * 3]).toBeCloseTo(0.2, 5)
      expect(skin.atBefore[i * 3]).toBeCloseTo(skin.rest[i * 3], 5)
    }
  })

  it('knows how far off it each point was made, and leaves alone what is far from it', () => {
    const skin = surfaceOf([tube(LEG)])
    const ties = tieTo(skin, Float32Array.from([LEG + 0.02, 0.5, 0, 0.6, 0.5, 0]), 0.1, NOBODY, NO_ARMS)
    expect(ties.made[0]).toBeGreaterThanOrEqual(0)
    expect(ties.off[0]).toBeGreaterThan(0.015)
    expect(ties.off[0]).toBeLessThan(0.024)
    expect(ties.made[TIES]).toBe(-1)
  })

  it('finds the calf that folds up against the cloth, which no walk along the skin would reach', () => {
    const pose = new Float32Array(32)
    const put = (z: number) => {
      pose.set(HERE, 0)
      pose.set(at(0, 0, z), 16)
      return pose
    }
    const skin = surfaceOf([tube(LEG), tube(LEG, { bone: 1, z: -0.6 })], null, put(0))
    const cloth = Float32Array.from([0, 0.5, -LEG - 0.03])
    const ties = tieTo(skin, cloth, 0.1, NOBODY, NO_ARMS)
    const before = ties.now[0]
    seekSurface(ties, cloth, cloth, cloth, 1)
    expect(ties.now[0]).toBe(before)
    // Its near face comes to within a hair of the cloth, from behind it.
    skin.pose(put(0.4), false)
    seekSurface(ties, cloth, cloth, cloth, 1)
    expect(skin.rest[ties.now[0] * 3 + 2]).toBeLessThan(-0.4)
  })
})

/** A curtain of handles in the x-y plane at `z`, its top row held. */
function curtain(z: number, gap = 0.036, across = 9, down = 15): ClothRig {
  const count = across * down
  const rest = new Float32Array(count * 3)
  const held = new Uint8Array(count)
  const along = new Float32Array(count)
  const anchor = new Int32Array(count).fill(-1)
  const edges: number[] = []
  for (let row = 0; row < down; row += 1) {
    for (let col = 0; col < across; col += 1) {
      const n = row * across + col
      rest.set([(col - (across - 1) / 2) * gap, 0.95 - row * gap, z], n * 3)
      held[n] = row === 0 ? 1 : 0
      along[n] = row * gap
      if (row > 0) {
        anchor[n] = col
        edges.push(n, n - across)
      }
      if (col > 0) edges.push(n, n - 1)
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
    own: Uint32Array.from({ length: count }, (_, i) => i),
    near: new Uint32Array(0),
    weights: new Float32Array(0),
    spacing: gap,
  }
}

const FEEL: ClothFeel = { metre: 1, stiffness: 0.9, bending: 0.2, damping: 0.3, friction: 0.5, gravity: 1, g: 9.81, maxDistance: 0 }

describe('cloth over the skin', () => {
  it('is pushed along by a leg that swings into it, and ends on the side it was made on', () => {
    const run = (withSkin: boolean) => {
      const skin = surfaceOf([tube(LEG)])
      const rig = curtain(LEG + 0.02)
      const ties = tieTo(skin, rig.rest, 0.15, NOBODY, NO_ARMS)
      const none = new Float32Array(0)
      const sim = createClothSim(rig, FEEL, [], 1, null, null, withSkin ? { ties: [ties], solids: new Uint8Array(0) } : null)
      sim.reset(rig.rest, none)
      let worst = Infinity
      for (let frame = 1; frame <= 40; frame += 1) {
        const z = Math.min(0.18, frame * 0.012)
        skin.pose(at(0, 0, z), false)
        sim.step(1 / 60, rig.rest, none)
        // Down the middle, below where it is held: how far out of the leg's middle.
        for (let n = 0; n < rig.count; n += 1) if (Math.abs(sim.at[n * 3]) < LEG * 0.5 && rig.along[n] > 0.3) worst = Math.min(worst, sim.at[n * 3 + 2] - z)
      }
      return worst
    }
    expect(run(false)).toBeLessThan(0)
    expect(run(true)).toBeGreaterThan(LEG * 0.7)
  })
})

describe('the last pass over the drawn garment', () => {
  const STEP = 1 / 60
  const free = (count: number) => new Uint8Array(count)
  /** One wide square of two triangles in front of the leg, each corner its own handle. */
  const square = (z: number, half = 0.07) => {
    const points = Float32Array.from([-half, 0.43, z, half, 0.43, z, half, 0.57, z, -half, 0.57, z])
    const rig: ClothRig = { ...curtain(z, 0.036, 2, 2), rest: points, held: new Uint8Array(4) }
    return { points, rig, index: [0, 1, 2, 0, 2, 3] }
  }
  const middle = (points: Float32Array) => (points[2] + points[8]) / 2
  const sinkInto = (points: Float32Array) => points.map((v, i) => (i % 3 === 2 ? LEG - 0.006 : v))

  it('lifts the ends of an edge the round of the leg comes through, and nothing that lies well', () => {
    const skin = surfaceOf([tube(LEG)])
    const { points, rig, index } = square(LEG + 0.01)
    const cover = new Cover(rig, points, index, [tieTo(skin, points, 0.15, NOBODY, NO_ARMS)], 1, free(4), COVER_FULL)
    const well = points.slice()
    cover.settle(well, 1, STEP)
    expect(Math.max(...well.map((v, i) => Math.abs(v - points[i])))).toBeLessThan(0.001)

    cover.forget()
    const sunk = sinkInto(points)
    cover.settle(sunk, 1, STEP)
    expect(middle(sunk)).toBeGreaterThan(LEG - 0.001)
    // Four corners, none of them flung off.
    expect(Math.max(sunk[2], sunk[5], sunk[8], sunk[11])).toBeLessThan(LEG + 0.03)
  })

  it.each([COVER_FULL, COVER_LIGHT])('lifts a lining and its cloth by the same, however far off the leg they were made', (limits) => {
    const skin = surfaceOf([tube(LEG)])
    const THICK = 0.005
    const lining = square(LEG + 0.1, 0.02)
    const points = Float32Array.from([...lining.points, ...square(LEG + 0.1 + THICK, 0.02).points])
    const rig: ClothRig = { ...curtain(LEG, 0.036, 2, 4), rest: points, held: new Uint8Array(8) }
    const index = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7]
    const cover = new Cover(rig, points, index, [tieTo(skin, points, 0.15, NOBODY, NO_ARMS)], 1, free(8), limits)
    // Pressed onto the leg: the lining just under its skin.
    const now = points.map((v, i) => (i % 3 === 2 ? v - 0.1 - 0.004 : v))
    cover.settle(now, 1, STEP)
    for (let i = 0; i < 4; i += 1) {
      expect(Math.hypot(now[i * 3], now[i * 3 + 2])).toBeGreaterThan(LEG)
      expect(now[(4 + i) * 3 + 2] - now[i * 3 + 2]).toBeGreaterThan(THICK * 0.9)
    }
  })

  it('leaves cloth under a hand where the hand put it', () => {
    const skin = surfaceOf([tube(LEG)])
    const { points, rig } = square(LEG + 0.01)
    const cover = new Cover(rig, points, null, [tieTo(skin, points, 0.15, NOBODY, NO_ARMS)], 1, new Uint8Array(4).fill(1), COVER_FULL)
    const sunk = sinkInto(points)
    const was = [...sunk]
    cover.settle(sunk, 1, STEP)
    expect([...sunk]).toEqual(was)
  })

  it('tucks a garment under the belt that lies over it', () => {
    const body = surfaceOf([tube(LEG)])
    const belt = surfaceOf([tube(LEG + 0.03, { low: 0.3, high: 0.7 })], body)
    const points = new Float32Array(12)
    for (let i = 0; i < 4; i += 1) points.set([(LEG + 0.015) * Math.cos(i * 0.1), 0.5, (LEG + 0.015) * Math.sin(i * 0.1)], i * 3)
    const rig: ClothRig = { ...curtain(0, 0.036, 2, 2), rest: points, held: new Uint8Array(4) }
    const ties = [tieTo(belt, points, 0.05, NOBODY, NO_ARMS), tieTo(body, points, 0.15, NOBODY, NO_ARMS)]
    const cover = new Cover(rig, points, null, ties, 1, free(4), COVER_FULL)
    const through = points.map((v, i) => (i % 3 === 1 ? v : (v * (LEG + 0.036)) / (LEG + 0.015)))
    cover.settle(through, 1, STEP)
    for (let i = 0; i < 4; i += 1) {
      const far = Math.hypot(through[i * 3], through[i * 3 + 2])
      expect(far).toBeLessThan(LEG + 0.031)
      expect(far).toBeGreaterThan(LEG)
    }
  })

  it('holds what it lifted in the frames the light setting skips', () => {
    const skin = surfaceOf([tube(LEG)])
    const { points, rig, index } = square(LEG + 0.01)
    const cover = new Cover(rig, points, index, [tieTo(skin, points, 0.15, NOBODY, NO_ARMS)], 1, free(4), COVER_LIGHT)
    const heights = [0, 1, 2, 3].map(() => {
      const now = sinkInto(points)
      cover.settle(now, 1, STEP)
      return middle(now)
    })
    for (const height of heights) expect(height).toBeCloseTo(heights[0], 3)
  })
})

describe('the two faces of thick cloth', () => {
  const THICK = 0.006
  /** A tube with another inside it, the lining's points between the cloth's. */
  const shell = (turned: boolean) => {
    const out = tube(LEG + THICK)
    const lining = tube(LEG, { rowsEach: 0.03, round: 30 })
    const count = out.points.length / 3
    const index = [...out.index, ...lining.index.map((_, k) => lining.index[k - (k % 3) + [0, 2, 1][k % 3]] + count)]
    const points = Float32Array.from([...out.points, ...lining.points])
    return { points, count, index: turned ? index.map((_, k) => index[k - (k % 3) + [0, 2, 1][k % 3]]) : index, ids: Int32Array.from({ length: points.length / 3 }, (_, i) => i) }
  }

  it.each([false, true])('finds the lining behind the cloth and the cloth behind the lining: wound the other way %s', (turned) => {
    const { points, count, index, ids } = shell(turned)
    const { backed, behind, share } = facesOf(points, ids, index, 1)
    // All but some along the two rims.
    expect(backed.length).toBeGreaterThan(ids.length * 0.95)
    for (let q = 0; q < backed.length; q += 1) {
      let far = 0
      for (let r = 0; r < 3; r += 1) {
        let there = 0
        for (let k = 0; k < 3; k += 1) there += points[behind[q * 3 + k] * 3 + r] * share[q * 3 + k]
        far += (there - points[backed[q] * 3 + r]) ** 2
      }
      expect(Math.sqrt(far)).toBeLessThan(THICK * 1.4)
      for (let k = 0; k < 3; k += 1) expect(behind[q * 3 + k] < count).toBe(backed[q] >= count)
    }
  })

  it('finds none in cloth that is one sheet', () => {
    const { points, index } = tube(LEG)
    expect(facesOf(points, Int32Array.from({ length: points.length / 3 }, (_, i) => i), index, 1).backed).toHaveLength(0)
  })
})

describe('what lies over a garment', () => {
  const ring = (radius: number, low: number, high: number): LayerMesh => {
    const { points, index } = tube(radius, { low, high, rowsEach: (high - low) / 12, round: 48 })
    return { points, index, bone: new Int32Array(points.length / 3), limb: new Int32Array(points.length / 3) }
  }
  const LINE = Float32Array.from([0, 0, 0, 0, 1, 0])
  const share = (over: Uint8Array | null) => (over ? over.reduce((sum, v) => sum + v, 0) / over.length : 0)
  const robe = ring(0.15, 0.1, 0.9)

  it('is the belt and not the skin', () => {
    const [skin, belt] = lyingOver([ring(0.13, 0, 1), ring(0.165, 0.45, 0.55)], robe, LINE, NO_ARMS, 1)
    expect(share(skin)).toBe(0)
    expect(share(belt)).toBe(1)
  })

  it('is told apart in one mesh too: a body made in one piece with its belt', () => {
    const skin = ring(0.13, 0, 1)
    const belt = ring(0.165, 0.45, 0.55)
    const first = skin.points.length / 3
    const total = first + belt.points.length / 3
    const one: LayerMesh = {
      points: Float32Array.from([...skin.points, ...belt.points]),
      index: [...Array.from(skin.index!), ...Array.from(belt.index!, (i) => i + first)],
      bone: new Int32Array(total),
      limb: new Int32Array(total),
    }
    const [over] = lyingOver([one], robe, LINE, NO_ARMS, 1)
    expect(share(over!.slice(0, first))).toBe(0)
    expect(share(over!.slice(first))).toBe(1)
  })
})
