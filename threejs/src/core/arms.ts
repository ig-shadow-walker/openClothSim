import type { BoneSet } from './bones.ts'
import { CARRIED, type ClothRig } from './rig.ts'

/**
 * HANDS STAY OUT OF THE CLOTH.
 *
 * Cloth found inside a solid goes out by the side it came in by, or the nearest. That is right for a
 * thigh, which cloth lies on. For a hand it is a toss-up: a hand resting on a robe has the cloth on one
 * side of it, and the moment the bones carry that cloth past the middle of the palm it is put out OVER
 * the hand and held there. And only the handles meet a solid, centimetres apart, so a finger goes
 * between them.
 *
 * But an arm is always OUTSIDE a robe, a skirt or a coat's tails: the cloth is between it and the body.
 * So there is no side to work out. The arms are a few PROBES (the forearm, the palm, each finger's
 * knuckle and tip), each with the way out of the body where it is, and cloth near one is kept on the
 * body's side of it (`solver.ts`).
 *
 * Not a sleeve, which the arm itself carries, and nothing of a garment worn OVER the arm, such as a
 * closed cloak. Those keep the arm's solids.
 *
 * All read off the skeleton's bone names and places. Works with Mixamo, Unity Humanoid, Unreal and
 * similar names.
 */

/** Numbers a probe is each frame: its place (3), the way out of the body there (3), how thick the arm is there (1). */
export const PROBE = 7

const HAND = /hand|wrist/i
const FINGER = /index|middle|mid\d|ring|pinky|little|thumb|finger/i
const TWIST = /twist|roll|share|helper/i
const HEAD = /head/i
const HEAD_END = /top|end|tip/i
const FOOT = /foot|ankle/i
const TOE = /toe|ball/i
/** Half as thick as each is on an adult of 1.8 m (metres). */
const PALM = 0.018
const TIP = 0.01
const WRIST = 0.03
const ELBOW = 0.042
/** Cloth this much an arm's is its sleeve. */
const SLEEVE = 0.2
/** A garment lies over an arm when this share of its cloth beside the forearm is on the far side from the body. */
const OVER = 0.5

/** A place between two bones (or past the first, away from its parent, when `to` is -1), and how thick the arm is there. */
type Probe = { from: number; to: number; along: number; radius: number }

export type Arm = { upper: number; lower: number; hand: number; bones: Set<number>; probes: Probe[] }

export type Arms = {
  arms: Arm[]
  /** The body's core, that "out" is measured from: pairs of bones (each thigh, each shin, hips to head last). */
  core: Array<[number, number]>
  parents: ReadonlyArray<number>
  /** Probes in all. */
  count: number
}

/** The arms of a skeleton, `metre` bind space units in a metre. Null where no arm or no core can be read. */
export function findArms(bones: BoneSet, metre: number): Arms | null {
  const { names, parents } = bones
  const places = bones.restPlaces()
  const children: number[][] = names.map(() => [])
  parents.forEach((parent, b) => {
    if (parent >= 0) children[parent].push(b)
  })
  /** The bone above, past the ones that only spread a twist. */
  const above = (bone: number) => {
    let up = parents[bone]
    while (up >= 0 && TWIST.test(names[up])) up = parents[up]
    return up
  }
  /** The bones a pattern names, the top-most of each limb only (a "HandEnd" under a hand is not a second hand). */
  const ends = (pattern: RegExp, not: RegExp) => {
    const is = (b: number) => pattern.test(names[b]) && !not.test(names[b])
    return names.flatMap((name, b) => {
      if (!is(b) || TWIST.test(name)) return []
      for (let up = above(b); up >= 0; up = above(up)) if (is(up)) return []
      return [b]
    })
  }

  const arms: Arm[] = []
  for (const hand of ends(HAND, FINGER)) {
    const lower = above(hand)
    const upper = lower >= 0 ? above(lower) : -1
    if (upper < 0) continue
    const under = new Set<number>()
    const mark = (b: number) => {
      under.add(b)
      children[b].forEach(mark)
    }
    mark(upper)
    // As large as the arm is: a child's hand is not an adult's.
    const forearm = Math.sqrt(
      (places[lower * 3] - places[hand * 3]) ** 2 + (places[lower * 3 + 1] - places[hand * 3 + 1]) ** 2 + (places[lower * 3 + 2] - places[hand * 3 + 2]) ** 2,
    )
    const size = Math.min(1.6, Math.max(0.4, forearm / (0.25 * metre))) * metre
    const probes: Probe[] = []
    const add = (from: number, to: number, along: number, radius: number) => probes.push({ from, to, along, radius: radius * size })
    add(lower, hand, 0.35, ELBOW)
    add(lower, hand, 0.7, 0.5 * (ELBOW + WRIST))
    add(lower, hand, 1, WRIST)
    const roots: number[] = []
    const gather = (b: number) => {
      for (const child of children[b]) {
        if (FINGER.test(names[child])) roots.push(child)
        else gather(child)
      }
    }
    gather(hand)
    for (const root of roots) {
      const chain = [root]
      while (children[chain[chain.length - 1]].length > 0) chain.push(children[chain[chain.length - 1]][0])
      add(hand, root, 0.6, PALM)
      add(chain[Math.min(1, chain.length - 1)], -1, 0, TIP)
      // The last joint is a knuckle short of the tip: as far again past it as half the bone before it.
      add(chain[chain.length - 1], -1, 0.6, TIP)
    }
    // A hand with no fingers: the palm runs on past the wrist, a third of the forearm.
    if (roots.length === 0) {
      add(hand, -1, 0.17, PALM)
      add(hand, -1, 0.34, PALM)
    }
    arms.push({ upper, lower, hand, bones: under, probes })
  }
  if (arms.length === 0) return null

  const core: Array<[number, number]> = []
  let thigh = -1
  for (const foot of ends(FOOT, TOE)) {
    const shin = above(foot)
    const up = shin >= 0 ? above(shin) : -1
    if (up < 0) continue
    core.push([up, shin], [shin, foot])
    if (thigh < 0) thigh = up
  }
  const head = ends(HEAD, HEAD_END)[0]
  const hips = thigh >= 0 ? above(thigh) : -1
  if (head !== undefined && hips >= 0) core.push([hips, head])
  if (core.length === 0) return null
  return { arms, core, parents, count: arms.reduce((sum, arm) => sum + arm.probes.length, 0) }
}

/**
 * Fills PROBE numbers a probe for the pose the bones are in. `world`: each bone's matrix in the scene.
 * `metre`: scene units in a metre. `unit`: scene units in one of bind space.
 */
export function readArms({ arms, core, parents }: Arms, world: ArrayLike<number>, metre: number, unit: number, into: Float32Array): void {
  let o = 0
  for (const arm of arms) {
    for (const probe of arm.probes) {
      const f = probe.from * 16 + 12
      let px = world[f]
      let py = world[f + 1]
      let pz = world[f + 2]
      if (probe.to >= 0) {
        const t = probe.to * 16 + 12
        px += (world[t] - px) * probe.along
        py += (world[t + 1] - py) * probe.along
        pz += (world[t + 2] - pz) * probe.along
      } else if (probe.along > 0 && parents[probe.from] >= 0) {
        const u = parents[probe.from] * 16 + 12
        px += (px - world[u]) * probe.along
        py += (py - world[u + 1]) * probe.along
        pz += (pz - world[u + 2]) * probe.along
      }
      /*
       * OUT: away from the core. Each part of it has a say, the nearest nearly all of it, so the way
       * turns smoothly as a hand passes from the hip to the thigh.
       */
      let sx = 0
      let sy = 0
      let sz = 0
      let nx = 0
      let ny = 0
      let nz = 0
      let least = Infinity
      for (const [a, b] of core) {
        const ax = world[a * 16 + 12]
        const ay = world[a * 16 + 13]
        const az = world[a * 16 + 14]
        const lx = world[b * 16 + 12] - ax
        const ly = world[b * 16 + 13] - ay
        const lz = world[b * 16 + 14] - az
        let ox = px - ax
        let oy = py - ay
        let oz = pz - az
        const t = Math.min(1, Math.max(0, (ox * lx + oy * ly + oz * lz) / Math.max(1e-20, lx * lx + ly * ly + lz * lz)))
        ox -= lx * t
        oy -= ly * t
        oz -= lz * t
        const far = Math.sqrt(ox * ox + oy * oy + oz * oz)
        if (far < 1e-9) continue
        if (far < least) {
          least = far
          nx = ox / far
          ny = oy / far
          nz = oz / far
        }
        const near = far / metre + 0.01
        const say = 1 / (far * (near * near * near * near * near * near))
        sx += ox * say
        sy += oy * say
        sz += oz * say
      }
      const size = Math.sqrt(sx * sx + sy * sy + sz * sz)
      // Between the two legs they cancel out: the nearest alone.
      if (size > 1e-9 && sx * nx + sy * ny + sz * nz > 0.3 * size) {
        nx = sx / size
        ny = sy / size
        nz = sz / size
      }
      into[o] = px
      into[o + 1] = py
      into[o + 2] = pz
      into[o + 3] = nx
      into[o + 4] = ny
      into[o + 5] = nz
      into[o + 6] = probe.radius * unit
      o += PROBE
    }
  }
}

/** 1 for each handle the arms stay outside of: none of a sleeve's, and null for a garment worn over an arm. */
export function underArms(rig: ClothRig, bones: BoneSet, arms: Arms): Uint8Array | null {
  const under = new Uint8Array(rig.count)
  let any = false
  for (let n = 0; n < rig.count; n += 1) {
    let sleeve = 0
    for (let k = n * CARRIED; k < n * CARRIED + CARRIED; k += 1) if (rig.shares[k] > 0 && arms.arms.some((arm) => arm.bones.has(rig.bones[k]))) sleeve += rig.shares[k]
    if (sleeve > SLEEVE || rig.held[n]) continue
    under[n] = 1
    any = true
  }
  const places = bones.restPlaces()
  if (!any || arms.arms.some((arm) => covers(rig, under, arm, arms, places))) return null
  return under
}

/** Whether a garment's cloth (not its sleeves) lies over the lower half of an arm as it was made: a closed cloak. */
function covers(rig: ClothRig, under: Uint8Array, arm: Arm, arms: Arms, places: Float64Array): boolean {
  const [ex, ey, ez] = places.subarray(arm.lower * 3, arm.lower * 3 + 3)
  const spine = arms.core[arms.core.length - 1][0] * 3
  const lx = places[arm.hand * 3] - ex
  const ly = places[arm.hand * 3 + 1] - ey
  const lz = places[arm.hand * 3 + 2] - ez
  const sq = lx * lx + ly * ly + lz * lz
  if (sq < 1e-24) return false
  let beside = 0
  let over = 0
  for (let n = 0; n < rig.count; n += 1) {
    if (!under[n]) continue
    const x = rig.rest[n * 3]
    const y = rig.rest[n * 3 + 1]
    const z = rig.rest[n * 3 + 2]
    const t = ((x - ex) * lx + (y - ey) * ly + (z - ez) * lz) / sq
    if (t < 0 || t > 1.2) continue
    const ox = ex + lx * t
    const oy = ey + ly * t
    const oz = ez + lz * t
    const dx = x - ox
    const dy = y - oy
    const dz = z - oz
    if (dx * dx + dy * dy + dz * dz > 0.45 * 0.45 * sq) continue
    beside += 1
    // Out of the body from the arm there: across the forearm, away from the spine.
    let wx = ox - places[spine]
    let wy = oy - places[spine + 1]
    let wz = oz - places[spine + 2]
    const along = (wx * lx + wy * ly + wz * lz) / sq
    wx -= lx * along
    wy -= ly * along
    wz -= lz * along
    if (dx * wx + dy * wy + dz * wz > 0) over += 1
  }
  return beside >= 6 && over > OVER * beside
}

/** Whether a bone is part of an arm below the elbow: the solids that probes stand in for. */
export function isLowerArm({ arms, parents }: Arms, bone: number): boolean {
  return arms.some((arm) => {
    for (let up = bone; up >= 0; up = parents[up]) {
      if (up === arm.lower) return true
      if (up === arm.upper) return false
    }
    return false
  })
}
