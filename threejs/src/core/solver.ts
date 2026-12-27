import { PROBE } from './arms.ts'
import { netTriangles } from './draw.ts'
import { freedomPull } from './hold.ts'
import { scaleOf } from './matrix.ts'
import type { ClothRig } from './rig.ts'
import type { Solid } from './solids.ts'
import { PLANE, seekSurface, TIES, type SurfaceTies } from './surface.ts'

/**
 * THE CLOTH'S MOTION: extended position-based dynamics (XPBD) on a garment's handles. Every handle is a
 * small mass that falls, swings and is held by the cloth round it, several small steps a frame:
 *
 *  - STRETCH: neighbours keep their length. They may come closer: cloth buckles, it does not squash.
 *  - BEND: pairs two apart keep their length both ways, softly.
 *  - TETHER: no handle further from the one that holds it than the cloth between is long.
 *  - ANCHOR: no handle further from where the bones would carry it than a reach that grows down the
 *    cloth. It swings about that shape and can never fly off into a spike.
 *  - HANDS: cloth near an arm stays on the body's side of it (`arms.ts`).
 *  - SOLIDS: no handle inside the body, with a little friction, nor the middle of three joined ones: a
 *    lifted knee would come out between them.
 *  - THE REAL SKIN after them (`surface.ts`): each handle knows which skin it lies over and stays on the
 *    outside of it, as it is bent now, and on the inside of what lies over the garment. Where a handle has
 *    skin under it, the solids are only a backstop.
 *
 * Small steps rather than many passes: steadier for the same work (Macklin et al., "Small Steps in
 * Physics Simulation", 2019). Flat arrays of plain numbers, and no allocation while it runs, so the C#
 * and C++ solvers are the same code. Keep the three the same: `conformance/` checks that they are.
 */

/** How a cloth behaves, in the scene's measure. */
export type ClothFeel = {
  /** Scene units in a metre. */
  metre: number
  /** 0 stretches freely, 1 does not stretch at all. */
  stiffness: number
  /** 0 folds freely, 1 holds its shape like card. */
  bending: number
  /** 0 swings on and on, 1 settles at once. */
  damping: number
  /** 0 slides over the body, 1 grips it. */
  friction: number
  /** 1 is normal gravity, 0 floats. */
  gravity: number
  /** Metres per second squared. */
  g: number
  /** How far (scene units) any handle may swing from where the bones carry it; 0 for no limit but the cloth's own. */
  maxDistance: number
}

export type ClothSim = {
  /** Where each handle is, in the scene. */
  readonly at: Float32Array
  /** How each handle has turned from where the body carries it: a quaternion each (x, y, z, w). */
  readonly turn: Float32Array
  /** How many handles are simulated. */
  readonly free: number
  /** 1 for each handle a hand pressed in the last step. */
  readonly pressed: Uint8Array
  /** Where the handles were, in solid `solid`'s own space, as the garment was made. Once for each solid. */
  fit: (solid: number, places: Float32Array) => void
  /**
   * Advances the cloth `dt` seconds. `base`: where the bones carry each handle now. `solids`: each
   * solid's own-space-to-scene matrix now. `ground`: the ground's height, if there is one. `arms`: the
   * arms' probes now, if the cloth was made with them. The surfaces it is tied to are posed before it.
   */
  step: (dt: number, base: Float32Array, solids: Float32Array, ground?: number, arms?: Float32Array) => void
  /** Puts the cloth on the body, hanging and still. */
  reset: (base: Float32Array, solids: Float32Array, ground?: number, arms?: Float32Array) => void
}

/** Seconds a step, and the most steps a frame (a slower frame takes longer steps). */
const STEP = 1 / 240
const STEPS_MOST = 8

/** A frame longer than this (a stalled tab) is simulated as this long. */
const LONGEST_FRAME = 0.1

/** Stretch and bend compliance at stiffness and bending 0 and 1. */
const STRETCH_SOFT = 4e-6
const STRETCH_STIFF = 0
const BEND_SOFT = 4e-4
const BEND_STIFF = 2e-6

/** How much shorter than it was made a neighbour pair may come before it pushes back. */
const BUCKLE = 0.8

/** A tether may be this many times as long as the cloth between. */
const TETHER = 1

/** The reach from where the bones carry a handle, per length of cloth between it and where it is held. */
const FREE = 0.9

/** Damping of motion against the body's, per second, at damping 0 and 1; and the air's, of all motion. */
const DRAG_LEAST = 0.6
const DRAG_MOST = 9
const AIR = 0.15

/** How far outside a solid cloth stays (metres), and how much of its sliding a touch takes at friction 1. */
const CLEAR = 0.012
const GRIP = 0.6

/** Cloth further out of the body than an arm by this much (metres) is not what lies under it. */
const ARM_BEYOND = 0.15

/** The most an arm moves cloth in one small step (metres): it comes under over a frame or two, never in a jump. */
const ARM_PUSH = 0.01

/** A hand may press cloth this far (metres) into a solid: a hull is fuller than the body in its hollows. */
const ARM_GIVE = 0.02

/** How far off the real skin cloth stays (metres), less where it was made nearer, and no less than the second. Closer than off a solid: skin has no hollows a hull would bridge. */
const SKIN_CLEAR = 0.008
const SKIN_LEAST = 0.002

/** The most the skin moves cloth that is under it in one small step (metres). */
const SKIN_PUSH = 0.02

/** Skin whose nearest place is this many spacings aside of a handle is under it all the same; from there to the second, less and less. */
const SKIN_ASIDE = 1.5
const SKIN_BESIDE = 4

/** The same for what lies over the garment: cloth beside a belt stands out past it, as it should. */
const OVER_ASIDE = 0.8
const OVER_BESIDE = 2

/** How far into a solid (metres) cloth over known skin may be. Without that much between them, the solid and the skin push by turns and slow cloth trembles. */
const SOLID_SPARE = 0.008

/** A frame in which the body jumps further than this (metres) starts the cloth again: a cut, not motion. */
const JUMP = 0.75

/** Passes finding each handle's turn from its neighbours. */
const TURN_PASSES = 3

/**
 * `unit`: scene units in one of the rig's. `freedom`: each handle's, 0 to 1, or null. `arms`: the handles the
 * arms stay outside of, and which solids are the arms' own (those handles then leave them alone).
 * `surfaces`: what the cloth stays on the outside of, the one with the last word last, and which solids stand
 * for that skin.
 */
export function createClothSim(
  rig: ClothRig,
  feel: ClothFeel,
  shapes: ReadonlyArray<Solid>,
  unit: number,

  freedom: Float32Array | null = null,

  arms: { under: Uint8Array; solids: Uint8Array; count: number } | null = null,

  surfaces: { ties: ReadonlyArray<SurfaceTies>; solids: Uint8Array } | null = null,
): ClothSim {
  const count = rig.count
  const metre = feel.metre
  const at = new Float32Array(count * 3)
  const turn = new Float32Array(count * 4)
  for (let n = 0; n < count; n += 1) turn[n * 4 + 3] = 1
  const prev = new Float32Array(count * 3)
  const speed = new Float32Array(count * 3)
  const baseBefore = new Float32Array(count * 3)
  const baseNow = new Float32Array(count * 3)
  const baseStepBefore = new Float32Array(count * 3)
  const touched = new Uint8Array(count)
  const pressed = new Uint8Array(count)

  const moved = new Float32Array(count)
  let started = false

  const held = rig.held
  let free = 0
  for (let n = 0; n < count; n += 1) if (!held[n]) free += 1

  const restOf = (a: number, b: number) =>
    Math.sqrt(
      (rig.rest[a * 3] - rig.rest[b * 3]) ** 2 + (rig.rest[a * 3 + 1] - rig.rest[b * 3 + 1]) ** 2 + (rig.rest[a * 3 + 2] - rig.rest[b * 3 + 2]) ** 2,
    )
  /* THE NET: neighbours (stretch), pairs two apart (bend), and each handle's neighbours for its turn. */
  const edgeCount = rig.edges.length / 2
  const edgeRest = new Float32Array(edgeCount)
  const linked: Array<Array<number>> = Array.from({ length: count }, () => [])
  for (let e = 0; e < edgeCount; e += 1) {
    const a = rig.edges[e * 2]
    const b = rig.edges[e * 2 + 1]
    edgeRest[e] = restOf(a, b)
    linked[a].push(b)
    linked[b].push(a)
  }
  const near = new Set<number>()
  for (let e = 0; e < edgeCount; e += 1)
    near.add(Math.min(rig.edges[e * 2], rig.edges[e * 2 + 1]) * count + Math.max(rig.edges[e * 2], rig.edges[e * 2 + 1]))
  const bendPairs: Array<number> = []
  const seen = new Set<number>()
  for (let b = 0; b < count; b += 1) {
    const around = linked[b]
    for (let i = 0; i < around.length; i += 1) {
      for (let j = i + 1; j < around.length; j += 1) {
        const a = Math.min(around[i], around[j])
        const c = Math.max(around[i], around[j])
        const key = a * count + c
        if (near.has(key) || seen.has(key)) continue
        seen.add(key)
        bendPairs.push(a, c)
      }
    }
  }
  const bends = Uint32Array.from(bendPairs)
  const bendRest = new Float32Array(bends.length / 2)
  for (let k = 0; k < bendRest.length; k += 1) bendRest[k] = restOf(bends[k * 2], bends[k * 2 + 1])
  const neighbourStart = new Uint32Array(count + 1)
  for (let n = 0; n < count; n += 1) neighbourStart[n + 1] = neighbourStart[n] + linked[n].length
  const neighbourList = Uint32Array.from(linked.flat())

  const stretchAlpha = STRETCH_SOFT + (STRETCH_STIFF - STRETCH_SOFT) * clamp01(feel.stiffness)
  const bendAlpha = BEND_SOFT + (BEND_STIFF - BEND_SOFT) * clamp01(feel.bending)
  const drag = DRAG_LEAST + (DRAG_MOST - DRAG_LEAST) * clamp01(feel.damping)
  const grip = GRIP * clamp01(feel.friction)
  const fall = feel.g * feel.gravity * metre

  const solidCount = shapes.length

  /* THE CLOTH BETWEEN THE HANDLES: the net's triangles, but those held all round. */
  const triangles = netTriangles(rig).filter((_, k, all) => !(held[all[k - (k % 3)]] && held[all[k - (k % 3) + 1]] && held[all[k - (k % 3) + 2]]))
  const triCount = triangles.length / 3
  const middle = new Float64Array(triCount * 3)
  /** The triangles round each handle: those of handle n are `round[roundStart[n]]` to `round[roundStart[n + 1]]`. */
  const roundStart = new Uint32Array(count + 1)
  for (const n of triangles) roundStart[n + 1] += 1
  for (let n = 0; n < count; n += 1) roundStart[n + 1] += roundStart[n]
  const round = new Uint32Array(triangles.length)
  const filled = roundStart.slice()
  triangles.forEach((n, k) => {
    round[filled[n]] = (k - (k % 3)) / 3
    filled[n] += 1
  })

  const findMiddle = (t: number) => {
    const i = triangles[t * 3] * 3
    const j = triangles[t * 3 + 1] * 3
    const k = triangles[t * 3 + 2] * 3
    middle[t * 3] = (at[i] + at[j] + at[k]) / 3
    middle[t * 3 + 1] = (at[i + 1] + at[j + 1] + at[k + 1]) / 3
    middle[t * 3 + 2] = (at[i + 2] + at[j + 2] + at[k + 2]) / 3
  }
  /** Handle n was moved: so were the middles round it. */
  const findMiddlesRound = (n: number) => {
    for (let r = roundStart[n]; r < roundStart[n + 1]; r += 1) findMiddle(round[r])
  }

  /** 1 for a handle some skin is known under, and for a triangle with such a corner: cloth may be a little inside the solids that stand for that skin. */
  const onSkin = new Uint8Array(count)
  const middleOnSkin = new Uint8Array(triCount)
  const skinTies = surfaces && surfaces.ties.length > 0 ? surfaces.ties[surfaces.ties.length - 1] : null
  if (skinTies) for (let n = 0; n < count; n += 1) if (skinTies.made[n * TIES] >= 0) onSkin[n] = 1
  for (let t = 0; t < triCount; t += 1) if (onSkin[triangles[t * 3]] || onSkin[triangles[t * 3 + 1]] || onSkin[triangles[t * 3 + 2]]) middleOnSkin[t] = 1

  /* THE SOLIDS slide from last frame to this one over the small steps, as the bones do. Put at the end of the frame for all of them, a swinging calf shoves the hem in the first step and the cloth shivers at the frame rate. */
  const solidsBefore = new Float32Array(solidCount * 16)
  const solidsStep = new Float32Array(solidCount * 16)
  const solidsStepBefore = new Float32Array(solidCount * 16)
  /** How far outside each solid each handle was made: one made inside may stay as deep as it was. */
  const madeOutside = new Float32Array(solidCount * count).fill(Infinity)
  const middleMadeOutside = new Float32Array(solidCount * triCount).fill(Infinity)
  /** The side of each solid each triangle's middle was last outside of: tried first, as it nearly always still is. */
  const middleSide = new Uint8Array(solidCount * triCount)
  const solidScene = new Float32Array(solidCount * 4)

  let scale = unit

  const outsideOf = (solid: Solid, x: number, y: number, z: number, side: Int32Array) => {
    const { directions, reach } = solid
    let most = -Infinity
    let which = 0
    for (let s = 0; s < reach.length; s += 1) {
      const value = x * directions[s * 3] + y * directions[s * 3 + 1] + z * directions[s * 3 + 2] - reach[s]
      if (value > most) {
        most = value
        which = s
      }
    }
    side[0] = which
    return most
  }
  const side = new Int32Array(1)

  /**
   * The face by which the path from a to b (the solid's own space) came into it, standing `least` off it;
   * -1 when it did not, or started inside. With `through`, only a path that went right through counts.
   */
  const entryFace = (solid: Solid, ax: number, ay: number, az: number, bx: number, by: number, bz: number, least: number, through: boolean) => {
    const { directions, reach } = solid
    let enter = -Infinity
    let leave = Infinity
    let inFace = -1
    let outFace = -1
    for (let f = 0; f < reach.length; f += 1) {
      const fx = directions[f * 3]
      const fy = directions[f * 3 + 1]
      const fz = directions[f * 3 + 2]
      const va = ax * fx + ay * fy + az * fz - reach[f] - least
      const vb = bx * fx + by * fy + bz * fz - reach[f] - least
      if (va >= 0) {
        if (vb >= 0) return -1
        const t = va / (va - vb)
        if (t > enter) {
          enter = t
          inFace = f
        }
      } else if (vb >= 0) {
        const t = va / (va - vb)
        if (t < leave) {
          leave = t
          outFace = f
        }
      }
    }
    if (inFace < 0 || enter > leave) return -1
    if (through) {
      if (outFace < 0) return -1
      const i = inFace * 3
      const o = outFace * 3
      if (directions[i] * directions[o] + directions[i + 1] * directions[o + 1] + directions[i + 2] * directions[o + 2] >= 0) return -1
    }
    return inFace
  }

  /** Rig units to scene units now, read off the net itself. */
  const scaleNow = (base: Float32Array) => {
    let made = 0
    let now = 0
    for (let e = 0; e < edgeCount; e += 4) {
      const a = rig.edges[e * 2] * 3
      const b = rig.edges[e * 2 + 1] * 3
      made += edgeRest[e]
      now += Math.sqrt((base[a] - base[b]) ** 2 + (base[a + 1] - base[b + 1]) ** 2 + (base[a + 2] - base[b + 2]) ** 2)
    }
    return made > 1e-12 ? now / made : unit
  }

  /*
   * OUT BY THE SIDE IT CAME IN BY. Pushed out by the nearest face instead, cloth that a lifting knee
   * carried past the middle of the thigh came out behind it, and the leg showed through the front.
   *
   * `first`: the first time in a small step, or at a reset. Handles over known skin are asked only then.
   */
  const pushOutOfSolids = (solids: Float32Array, before: Float32Array | null, ground: number | undefined, first: boolean, middles: boolean) => {
    if (middles) for (let t = 0; t < triCount; t += 1) findMiddle(t)
    if (before) {
      for (let n = 0; n < count; n += 1) {
        const i = n * 3
        moved[n] = Math.sqrt((at[i] - prev[i]) ** 2 + (at[i + 1] - prev[i + 1]) ** 2 + (at[i + 2] - prev[i + 2]) ** 2)
      }
    }
    for (let c = 0; c < solidCount; c += 1) {
      const m = c * 16
      const s = scaleOf(solids, m)
      if (!(s > 1e-12)) continue
      const sb = before ? scaleOf(before, m) : 0
      const from = before ?? solids
      const came = before !== null && sb > 1e-12
      const invBefore = came ? 1 / (sb * sb) : 0
      const shape = shapes[c]
      const [cx, cy, cz] = shape.centre
      solidScene[c * 4] = solids[m] * cx + solids[m + 4] * cy + solids[m + 8] * cz + solids[m + 12]
      solidScene[c * 4 + 1] = solids[m + 1] * cx + solids[m + 5] * cy + solids[m + 9] * cz + solids[m + 13]
      solidScene[c * 4 + 2] = solids[m + 2] * cx + solids[m + 6] * cy + solids[m + 10] * cz + solids[m + 14]
      const clear = (CLEAR * metre) / s
      const ball = (shape.radius + clear) * s
      const inv = 1 / (s * s)
      const ofArm = arms !== null && arms.solids[c] === 1
      const ofSkin = surfaces !== null && surfaces.solids[c] === 1
      const spare = (SOLID_SPARE * metre) / s
      for (let n = 0; n < count; n += 1) {
        if (held[n] || (ofArm && arms.under[n])) continue
        const spared = ofSkin && onSkin[n] === 1
        if (spared && !first) continue
        const px = at[n * 3]
        const py = at[n * 3 + 1]
        const pz = at[n * 3 + 2]
        const dx = px - solidScene[c * 4]
        const dy = py - solidScene[c * 4 + 1]
        const dz = pz - solidScene[c * 4 + 2]
        const far = dx * dx + dy * dy + dz * dz
        if (far > ball * ball) {
          // Not near it now; but a handle that went clean past it this step was near it on the way.
          if (!came || far > (ball + moved[n]) ** 2) continue
          const ex = px - prev[n * 3]
          const ey = py - prev[n * 3 + 1]
          const ez = pz - prev[n * 3 + 2]
          const long = ex * ex + ey * ey + ez * ez
          if (long < 1e-12) continue
          const t = Math.min(1, Math.max(0, -(dx * ex + dy * ey + dz * ez) / long + 1))
          const cx = dx - ex * (1 - t)
          const cy = dy - ey * (1 - t)
          const cz = dz - ez * (1 - t)
          if (cx * cx + cy * cy + cz * cz > ball * ball) continue
        }
        const ox = px - solids[m + 12]
        const oy = py - solids[m + 13]
        const oz = pz - solids[m + 14]
        const lx = (solids[m] * ox + solids[m + 1] * oy + solids[m + 2] * oz) * inv
        const ly = (solids[m + 4] * ox + solids[m + 5] * oy + solids[m + 6] * oz) * inv
        const lz = (solids[m + 8] * ox + solids[m + 9] * oy + solids[m + 10] * oz) * inv
        const value = outsideOf(shape, lx, ly, lz, side)
        // A handle made inside the solid may stay as deep as it was made.
        const least = Math.min(clear, madeOutside[c * count + n] - clear) - (spared ? spare : 0)
        let face = -1
        if (came) {
          const qx = prev[n * 3] - from[m + 12]
          const qy = prev[n * 3 + 1] - from[m + 13]
          const qz = prev[n * 3 + 2] - from[m + 14]
          face = entryFace(
            shape,
            (from[m] * qx + from[m + 1] * qy + from[m + 2] * qz) * invBefore,
            (from[m + 4] * qx + from[m + 5] * qy + from[m + 6] * qz) * invBefore,
            (from[m + 8] * qx + from[m + 9] * qy + from[m + 10] * qz) * invBefore,
            lx,
            ly,
            lz,
            least,
            value >= least,
          )
        }
        if (face < 0) {
          if (value >= least) continue
          face = side[0]
        }
        const d = face * 3
        const push = least - (lx * shape.directions[d] + ly * shape.directions[d + 1] + lz * shape.directions[d + 2] - shape.reach[face])
        if (!(push > 0)) continue
        const wx = shape.directions[d] * push
        const wy = shape.directions[d + 1] * push
        const wz = shape.directions[d + 2] * push
        at[n * 3] += solids[m] * wx + solids[m + 4] * wy + solids[m + 8] * wz
        at[n * 3 + 1] += solids[m + 1] * wx + solids[m + 5] * wy + solids[m + 9] * wz
        at[n * 3 + 2] += solids[m + 2] * wx + solids[m + 6] * wy + solids[m + 10] * wz
        touched[n] = 1
        if (middles) findMiddlesRound(n)
      }
      if (!middles) continue
      // THE CLOTH BETWEEN: a triangle's middle found inside takes its three handles out with it.
      const { directions, reach } = shape
      for (let t = 0; t < triCount; t += 1) {
        const px = middle[t * 3]
        const py = middle[t * 3 + 1]
        const pz = middle[t * 3 + 2]
        const dx = px - solidScene[c * 4]
        const dy = py - solidScene[c * 4 + 1]
        const dz = pz - solidScene[c * 4 + 2]
        if (dx * dx + dy * dy + dz * dz > ball * ball) continue
        const a = triangles[t * 3]
        const b = triangles[t * 3 + 1]
        const e = triangles[t * 3 + 2]
        if (ofArm && (arms.under[a] || arms.under[b] || arms.under[e])) continue
        const ox = px - solids[m + 12]
        const oy = py - solids[m + 13]
        const oz = pz - solids[m + 14]
        const lx = (solids[m] * ox + solids[m + 1] * oy + solids[m + 2] * oz) * inv
        const ly = (solids[m + 4] * ox + solids[m + 5] * oy + solids[m + 6] * oz) * inv
        const lz = (solids[m + 8] * ox + solids[m + 9] * oy + solids[m + 10] * oz) * inv
        const own = c * triCount + t
        const least = Math.min(clear, middleMadeOutside[own] - clear) - (ofSkin && middleOnSkin[t] === 1 ? spare : 0)
        const last = middleSide[own]
        if (lx * directions[last * 3] + ly * directions[last * 3 + 1] + lz * directions[last * 3 + 2] - reach[last] >= least) continue
        const value = outsideOf(shape, lx, ly, lz, side)
        let face = side[0]
        if (value >= least) {
          middleSide[own] = face
          continue
        }
        // Only cloth lying along that side: a fold with its corners on different sides of the solid is left alone.
        let along = true
        for (let q = t * 3; q < t * 3 + 3 && along; q += 1) {
          const n = triangles[q] * 3
          const hx = at[n] - solids[m + 12]
          const hy = at[n + 1] - solids[m + 13]
          const hz = at[n + 2] - solids[m + 14]
          outsideOf(
            shape,
            (solids[m] * hx + solids[m + 1] * hy + solids[m + 2] * hz) * inv,
            (solids[m + 4] * hx + solids[m + 5] * hy + solids[m + 6] * hz) * inv,
            (solids[m + 8] * hx + solids[m + 9] * hy + solids[m + 10] * hz) * inv,
            side,
          )
          const u = side[0] * 3
          const f = face * 3
          along = directions[u] * directions[f] + directions[u + 1] * directions[f + 1] + directions[u + 2] * directions[f + 2] > 0.3
        }
        if (!along) continue
        if (came) {
          const i = a * 3
          const j = b * 3
          const k = e * 3
          const qx = (prev[i] + prev[j] + prev[k]) / 3 - from[m + 12]
          const qy = (prev[i + 1] + prev[j + 1] + prev[k + 1]) / 3 - from[m + 13]
          const qz = (prev[i + 2] + prev[j + 2] + prev[k + 2]) / 3 - from[m + 14]
          const entry = entryFace(
            shape,
            (from[m] * qx + from[m + 1] * qy + from[m + 2] * qz) * invBefore,
            (from[m + 4] * qx + from[m + 5] * qy + from[m + 6] * qz) * invBefore,
            (from[m + 8] * qx + from[m + 9] * qy + from[m + 10] * qz) * invBefore,
            lx,
            ly,
            lz,
            least,
            false,
          )
          if (entry >= 0) face = entry
        }
        const d = face * 3
        const push = least - (lx * directions[d] + ly * directions[d + 1] + lz * directions[d + 2] - reach[face])
        const wx = directions[d] * push
        const wy = directions[d + 1] * push
        const wz = directions[d + 2] * push
        const x = solids[m] * wx + solids[m + 4] * wy + solids[m + 8] * wz
        const y = solids[m + 1] * wx + solids[m + 5] * wy + solids[m + 9] * wz
        const z = solids[m + 2] * wx + solids[m + 6] * wy + solids[m + 10] * wz
        for (let q = t * 3; q < t * 3 + 3; q += 1) {
          const n = triangles[q]
          if (held[n]) continue
          at[n * 3] += x
          at[n * 3 + 1] += y
          at[n * 3 + 2] += z
          touched[n] = 1
          findMiddlesRound(n)
        }
      }
    }
    if (ground !== undefined && Number.isFinite(ground)) {
      const floor = ground + CLEAR * metre
      for (let n = 0; n < count; n += 1) {
        if (!held[n] && at[n * 3 + 1] < floor) {
          at[n * 3 + 1] = floor
          touched[n] = 1
        }
      }
    }
  }

  /*
   * THE ARMS: cloth near a probe is no further out of the body than the probe's inner side. The bound is
   * a bowl round the way out, lowest at the probe, as wide as the handles are apart: it takes hold of
   * nothing suddenly and no finger fits between two handles.
   */
  const probes = arms ? arms.count : 0
  const armsBefore = new Float32Array(probes * PROBE)
  const armsStep = new Float32Array(probes * PROBE)
  const underArms = arms ? Uint32Array.from({ length: count }, (_, n) => n).filter((n) => arms.under[n] === 1 && !held[n]) : new Uint32Array(0)
  const keepUnderArms = (push: number) => {
    const wide = rig.spacing * scale
    const beyond = ARM_BEYOND * metre
    for (let c = 0; c < probes; c += 1) {
      const o = c * PROBE
      const px = armsStep[o]
      const py = armsStep[o + 1]
      const pz = armsStep[o + 2]
      const dx = armsStep[o + 3]
      const dy = armsStep[o + 4]
      const dz = armsStep[o + 5]
      const least = armsStep[o + 6] + CLEAR * metre
      for (let u = 0; u < underArms.length; u += 1) {
        const i = underArms[u] * 3
        const vx = at[i] - px
        const vy = at[i + 1] - py
        const vz = at[i + 2] - pz
        const out = vx * dx + vy * dy + vz * dz
        const thick = least + rig.depth[underArms[u]] * scale
        if (out <= -thick || out > beyond) continue
        const aside = vx * vx + vy * vy + vz * vz - out * out
        const most = aside / (2 * Math.max(thick, wide)) - thick
        if (out <= most) continue
        const back = Math.min(push, out - most)
        at[i] -= dx * back
        at[i + 1] -= dy * back
        at[i + 2] -= dz * back
        touched[underArms[u]] = 1
        pressed[underArms[u]] = 1
      }
    }
  }

  /*
   * THE SKIN (`surface.ts`). Looked up once or twice a frame for each handle, as a plane that moves with the
   * skin; in the small steps between only the plane is asked.
   */
  const hugs = (surfaces ? surfaces.ties : []).map((ties) => {
    const least = new Float32Array(count * TIES)
    const most = (SKIN_CLEAR * metre) / unit
    const few = (SKIN_LEAST * metre) / unit
    for (let o = 0; o < count * TIES; o += 1) least[o] = Math.max(few - ties.rise[o], Math.min(most, ties.off[o]))
    return {
      ties,
      least,
      planes: new Float32Array(count * TIES * PLANE),
      /** How much the skin is under the handle, not beside it, 0 to 1; negative before the first look. */
      over: new Float32Array(count * TIES).fill(-1),
    }
  })
  const old = new Float32Array(PLANE)

  /**
   * Finds the skin under every handle, `t` of the way through the frame. `since`: how much of a frame ago it
   * was last looked for; negative: never. What is found is met half way from what was known: a handle at the
   * edge between two folds would be over one and the other by turns, and tremble.
   */
  const findSkin = (t: number, most: number, since: number) => {
    for (const { ties, least, planes, over } of hugs) {
      const wide = ties.surface.spacing * scale
      const all = ties === skinTies ? SKIN_ASIDE : OVER_ASIDE
      const none = ties === skinTies ? SKIN_BESIDE : OVER_BESIDE
      for (let o = 0; o < count * TIES; o += 1) {
        if (ties.now[o] < 0) continue
        const p = o * PLANE
        const i = ((o - (o % TIES)) / TIES) * 3
        const x = at[i]
        const y = at[i + 1]
        const z = at[i + 2]
        const known = since >= 0 && over[o] >= 0
        if (known) for (let c = 0; c < 6; c += 1) old[c] = planes[p + c] + planes[p + c + 6] * since
        ties.now[o] = ties.surface.under(ties.now[o], ties.limb[o], least[o] * scale, scale, x, y, z, t, most, planes, p)
        const dx = x - planes[p]
        const dy = y - planes[p + 1]
        const dz = z - planes[p + 2]
        let nx = planes[p + 3]
        let ny = planes[p + 4]
        let nz = planes[p + 5]
        let high = dx * nx + dy * ny + dz * nz
        const aside = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - high * high)) / wide
        const share = Math.min(1, Math.max(0, (none - aside) / (none - all)))
        over[o] = known ? (over[o] + share) / 2 : share
        high -= planes[p + 12]
        if (known) {
          const size = Math.sqrt(old[3] * old[3] + old[4] * old[4] + old[5] * old[5]) || 1
          const ox = old[3] / size
          const oy = old[4] / size
          const oz = old[5] / size
          const was = (x - old[0]) * ox + (y - old[1]) * oy + (z - old[2]) * oz
          if (nx * ox + ny * oy + nz * oz > 0.5 && Math.abs(was - high) < SKIN_PUSH * metre) {
            nx += ox
            ny += oy
            nz += oz
            const both = Math.sqrt(nx * nx + ny * ny + nz * nz)
            nx /= both
            ny /= both
            nz /= both
            high = (high + was) / 2
          }
        }
        // The plane by that way out and that height, as it was at the start of the frame.
        planes[p] = x - nx * high - planes[p + 6] * t
        planes[p + 1] = y - ny * high - planes[p + 7] * t
        planes[p + 2] = z - nz * high - planes[p + 8] * t
        planes[p + 3] = nx - planes[p + 9] * t
        planes[p + 4] = ny - planes[p + 10] * t
        planes[p + 5] = nz - planes[p + 11] * t
      }
    }
  }

  /**
   * Puts every handle that is under its skin back outside it, `t` of the way through the frame, `part` of
   * which is this small step. The skin stops what comes at it and carries what it runs into, and no more: a
   * push that gave the cloth speed of its own would have it trembling over skin it should lie on.
   */
  const keepOffSkin = (t: number, part: number, most: number) => {
    for (const { least, planes, over } of hugs) {
      for (let o = 0; o < count * TIES; o += 1) {
        const n = (o - (o % TIES)) / TIES
        if (over[o] <= 0 || held[n]) continue
        const i = n * 3
        const p = o * PLANE
        const dx = at[i] - planes[p] - planes[p + 6] * t
        const dy = at[i + 1] - planes[p + 1] - planes[p + 7] * t
        const dz = at[i + 2] - planes[p + 2] - planes[p + 8] * t
        const nx = planes[p + 3] + planes[p + 9] * t
        const ny = planes[p + 4] + planes[p + 10] * t
        const nz = planes[p + 5] + planes[p + 11] * t
        const long = Math.sqrt(nx * nx + ny * ny + nz * nz)
        if (long < 1e-6) continue
        const need = least[o] * scale - (dx * nx + dy * ny + dz * nz) / long
        if (need <= 0) continue
        const push = (over[o] * Math.min(need, most)) / long
        // How fast it came at the skin over this step, over what the skin did itself.
        const into =
          -((at[i] - prev[i] - planes[p + 6] * part) * nx + (at[i + 1] - prev[i + 1] - planes[p + 7] * part) * ny + (at[i + 2] - prev[i + 2] - planes[p + 8] * part) * nz) /
          (long * long)
        const quiet = push - Math.min(push, Math.max(0, into))
        at[i] += nx * push
        at[i + 1] += ny * push
        at[i + 2] += nz * push
        prev[i] += nx * quiet
        prev[i + 1] += ny * quiet
        prev[i + 2] += nz * quiet
        touched[n] = 1
      }
    }
  }

  /** One small step, the body moving from `fromBase` to `toBase` over it, to `t` of the frame; `part` of the frame is this step. */
  const substep = (
    h: number,
    fromBase: Float32Array,
    toBase: Float32Array,
    solidsFrom: Float32Array,
    solids: Float32Array,
    ground: number | undefined,
    t: number,
    part: number,
  ) => {
    const h2 = h * h
    const keepBody = Math.exp(-drag * h)
    const keepAir = Math.exp(-AIR * h)
    for (let n = 0; n < count; n += 1) {
      const i = n * 3
      if (held[n]) {
        prev[i] = at[i]
        prev[i + 1] = at[i + 1]
        prev[i + 2] = at[i + 2]
        at[i] = toBase[i]
        at[i + 1] = toBase[i + 1]
        at[i + 2] = toBase[i + 2]
        continue
      }
      const bx = (toBase[i] - fromBase[i]) / h
      const by = (toBase[i + 1] - fromBase[i + 1]) / h
      const bz = (toBase[i + 2] - fromBase[i + 2]) / h
      const vx = (bx + (speed[i] - bx) * keepBody) * keepAir
      const vy = (by + (speed[i + 1] - by) * keepBody) * keepAir - fall * h
      const vz = (bz + (speed[i + 2] - bz) * keepBody) * keepAir
      prev[i] = at[i]
      prev[i + 1] = at[i + 1]
      prev[i + 2] = at[i + 2]
      at[i] += vx * h
      at[i + 1] += vy * h
      at[i + 2] += vz * h
    }
    pushOutOfSolids(solids, solidsFrom, ground, true, false)
    keepOffSkin(t, part, SKIN_PUSH * metre)
    // STRETCH and BEND.
    const pair = (a: number, b: number, rest: number, alpha: number, buckle: boolean) => {
      const wa = held[a] ? 0 : 1
      const wb = held[b] ? 0 : 1
      if (wa + wb === 0) return
      const ia = a * 3
      const ib = b * 3
      const dx = at[ia] - at[ib]
      const dy = at[ia + 1] - at[ib + 1]
      const dz = at[ia + 2] - at[ib + 2]
      const long = Math.sqrt(dx * dx + dy * dy + dz * dz)
      if (long < 1e-12) return
      let c = long - rest
      if (buckle && c < 0) {
        c = long - rest * BUCKLE
        if (c >= 0) return
      }
      const lambda = -c / (wa + wb + alpha / h2)
      const k = lambda / long
      at[ia] += wa * k * dx
      at[ia + 1] += wa * k * dy
      at[ia + 2] += wa * k * dz
      at[ib] -= wb * k * dx
      at[ib + 1] -= wb * k * dy
      at[ib + 2] -= wb * k * dz
    }
    for (let e = 0; e < edgeCount; e += 1) pair(rig.edges[e * 2], rig.edges[e * 2 + 1], edgeRest[e] * scale, stretchAlpha, true)
    for (let k = 0; k < bendRest.length; k += 1) pair(bends[k * 2], bends[k * 2 + 1], bendRest[k] * scale, bendAlpha, false)
    // TETHER to the handle that holds it, and ANCHOR near where the bones carry it.
    const cap = feel.maxDistance > 0 ? feel.maxDistance : Infinity
    for (let n = 0; n < count; n += 1) {
      if (held[n]) continue
      const i = n * 3
      const along = rig.along[n] * scale
      const anchor = rig.anchor[n]
      if (anchor >= 0 && Number.isFinite(along)) {
        const j = anchor * 3
        clampWithin(at, i, at[j], at[j + 1], at[j + 2], along * TETHER)
      }
      if (freedom && freedom[n] < 1) {
        const pull = freedomPull(freedom[n], h)
        at[i] += (toBase[i] - at[i]) * pull
        at[i + 1] += (toBase[i + 1] - at[i + 1]) * pull
        at[i + 2] += (toBase[i + 2] - at[i + 2]) * pull
      }
      const reach = Math.min(cap, Number.isFinite(along) ? along * FREE : cap) * (freedom ? freedom[n] : 1)
      if (Number.isFinite(reach)) clampWithin(at, i, toBase[i], toBase[i + 1], toBase[i + 2], reach)
    }
    // THE ARMS, then the SOLIDS and the SKIN, then the arms again a little: cloth pressed by a hand stops at the skin.
    touched.fill(0)
    if (probes > 0) keepUnderArms(ARM_PUSH * metre)
    pushOutOfSolids(solids, solidsFrom, ground, false, true)
    keepOffSkin(t, part, SKIN_PUSH * metre)
    if (probes > 0) keepUnderArms(ARM_GIVE * metre)
    for (let n = 0; n < count; n += 1) {
      const i = n * 3
      speed[i] = (at[i] - prev[i]) / h
      speed[i + 1] = (at[i + 1] - prev[i + 1]) / h
      speed[i + 2] = (at[i + 2] - prev[i + 2]) / h
      if (touched[n] && grip > 0) {
        const bx = (toBase[i] - fromBase[i]) / h
        const by = (toBase[i + 1] - fromBase[i + 1]) / h
        const bz = (toBase[i + 2] - fromBase[i + 2]) / h
        speed[i] = bx + (speed[i] - bx) * (1 - grip)
        speed[i + 1] = by + (speed[i + 1] - by) * (1 - grip)
        speed[i + 2] = bz + (speed[i + 2] - bz) * (1 - grip)
      }
    }
  }

  /** Each handle's turn: the rotation that best takes its neighbours from where the bones carry them to where they are (Mueller et al., 2016). */
  const turnAll = (base: Float32Array) => {
    for (let n = 0; n < count; n += 1) {
      const q = n * 4
      if (held[n]) {
        turn[q] = 0
        turn[q + 1] = 0
        turn[q + 2] = 0
        turn[q + 3] = 1
        continue
      }
      let a00 = 0
      let a01 = 0
      let a02 = 0
      let a10 = 0
      let a11 = 0
      let a12 = 0
      let a20 = 0
      let a21 = 0
      let a22 = 0
      const i = n * 3
      for (let k = neighbourStart[n]; k < neighbourStart[n + 1]; k += 1) {
        const j = neighbourList[k] * 3
        const cx = at[j] - at[i]
        const cy = at[j + 1] - at[i + 1]
        const cz = at[j + 2] - at[i + 2]
        const bx = base[j] - base[i]
        const by = base[j + 1] - base[i + 1]
        const bz = base[j + 2] - base[i + 2]
        a00 += cx * bx
        a01 += cx * by
        a02 += cx * bz
        a10 += cy * bx
        a11 += cy * by
        a12 += cy * bz
        a20 += cz * bx
        a21 += cz * by
        a22 += cz * bz
      }
      let x = turn[q]
      let y = turn[q + 1]
      let z = turn[q + 2]
      let w = turn[q + 3]
      for (let pass = 0; pass < TURN_PASSES; pass += 1) {
        const r00 = 1 - 2 * (y * y + z * z)
        const r10 = 2 * (x * y + w * z)
        const r20 = 2 * (x * z - w * y)
        const r01 = 2 * (x * y - w * z)
        const r11 = 1 - 2 * (x * x + z * z)
        const r21 = 2 * (y * z + w * x)
        const r02 = 2 * (x * z + w * y)
        const r12 = 2 * (y * z - w * x)
        const r22 = 1 - 2 * (x * x + y * y)
        const ox = r10 * a20 - r20 * a10 + (r11 * a21 - r21 * a11) + (r12 * a22 - r22 * a12)
        const oy = r20 * a00 - r00 * a20 + (r21 * a01 - r01 * a21) + (r22 * a02 - r02 * a22)
        const oz = r00 * a10 - r10 * a00 + (r01 * a11 - r11 * a01) + (r02 * a12 - r12 * a02)
        const dot = Math.abs(r00 * a00 + r10 * a10 + r20 * a20 + r01 * a01 + r11 * a11 + r21 * a21 + r02 * a02 + r12 * a12 + r22 * a22)
        const wx = ox / (dot + 1e-20)
        const wy = oy / (dot + 1e-20)
        const wz = oz / (dot + 1e-20)
        const angle = Math.sqrt(wx * wx + wy * wy + wz * wz)
        if (angle < 1e-7) break
        const half = Math.min(angle, Math.PI / 2) / 2
        const s = Math.sin(half) / angle
        const dx = wx * s
        const dy = wy * s
        const dz = wz * s
        const dw = Math.cos(half)
        const nx = dw * x + dx * w + dy * z - dz * y
        const ny = dw * y + dy * w + dz * x - dx * z
        const nz = dw * z + dz * w + dx * y - dy * x
        const nw = dw * w - dx * x - dy * y - dz * z
        const size = Math.sqrt(nx * nx + ny * ny + nz * nz + nw * nw) || 1
        x = nx / size
        y = ny / size
        z = nz / size
        w = nw / size
      }
      turn[q] = x
      turn[q + 1] = y
      turn[q + 2] = z
      turn[q + 3] = w
    }
  }

  const reset = (base: Float32Array, solids: Float32Array, ground?: number, armsNow?: Float32Array) => {
    scale = scaleNow(base)
    at.set(base)
    prev.set(base)
    speed.fill(0)
    baseBefore.set(base)
    solidsBefore.set(solids.subarray(0, solidCount * 16))
    for (let n = 0; n < count; n += 1) {
      turn[n * 4] = 0
      turn[n * 4 + 1] = 0
      turn[n * 4 + 2] = 0
      turn[n * 4 + 3] = 1
    }
    pressed.fill(0)
    if (armsNow && probes > 0) {
      armsBefore.set(armsNow)
      armsStep.set(armsNow)
      keepUnderArms(Infinity)
    }
    pushOutOfSolids(solids, null, ground, true, true)
    // Over the skin it was made over, wherever that is in this pose.
    for (const { ties } of hugs) ties.now.set(ties.made)
    for (let pass = 0; pass < 3 && hugs.length > 0; pass += 1) {
      findSkin(1, 24, -1)
      keepOffSkin(1, 0, Infinity)
    }
    if (armsNow && probes > 0) keepUnderArms(ARM_GIVE * metre)
    // Where it is put is where it starts: no speed from being put there.
    if (hugs.length > 0 || (armsNow && probes > 0)) prev.set(at)
    started = true
  }

  const step = (dt: number, base: Float32Array, solids: Float32Array, ground?: number, armsNow?: Float32Array) => {
    if (!started) {
      reset(base, solids, ground, armsNow)
      return
    }
    if (!(dt > 0)) return
    let jumped = 0
    for (let i = 0; i < count * 3; i += 3) {
      jumped = Math.max(jumped, (base[i] - baseBefore[i]) ** 2 + (base[i + 1] - baseBefore[i + 1]) ** 2 + (base[i + 2] - baseBefore[i + 2]) ** 2)
    }
    if (Math.sqrt(jumped) > JUMP * metre) {
      reset(base, solids, ground, armsNow)
      return
    }
    scale = scaleNow(base)
    const span = Math.min(dt, LONGEST_FRAME)
    const steps = Math.min(STEPS_MOST, Math.max(1, Math.ceil(span / STEP - 1e-6)))
    const h = span / steps
    pressed.fill(0)
    for (const { ties } of hugs) seekSurface(ties, at, base, baseBefore, scale)
    for (let k = 1; k <= steps; k += 1) {
      const t = k / steps
      baseStepBefore.set(baseNow)
      for (let i = 0; i < count * 3; i += 1) baseNow[i] = baseBefore[i] + (base[i] - baseBefore[i]) * t
      if (k === 1) baseStepBefore.set(baseBefore)
      solidsStepBefore.set(k === 1 ? solidsBefore : solidsStep)
      for (let i = 0; i < solidCount * 16; i += 1) solidsStep[i] = solidsBefore[i] + (solids[i] - solidsBefore[i]) * t
      if (armsNow) for (let i = 0; i < probes * PROBE; i += 1) armsStep[i] = armsBefore[i] + (armsNow[i] - armsBefore[i]) * t
      // The skin under each handle: at the start of the frame, and again half way through a long one.
      if (hugs.length > 0 && (k === 1 || (steps >= 6 && k === (steps >> 1) + 1))) findSkin((k - 1) / steps, 8, k === 1 ? 1 : (k - 1) / steps)
      substep(h, baseStepBefore, baseNow, solidsStepBefore, solidsStep, ground, t, 1 / steps)
    }
    baseBefore.set(base)
    solidsBefore.set(solids.subarray(0, solidCount * 16))
    if (armsNow) armsBefore.set(armsNow)
    turnAll(base)
  }

  const fit = (solid: number, places: Float32Array) => {
    const shape = shapes[solid]
    if (!shape) return
    for (let n = 0; n < count; n += 1) {
      madeOutside[solid * count + n] = outsideOf(shape, places[n * 3], places[n * 3 + 1], places[n * 3 + 2], side)
    }
    for (let t = 0; t < triCount; t += 1) {
      const i = triangles[t * 3] * 3
      const j = triangles[t * 3 + 1] * 3
      const k = triangles[t * 3 + 2] * 3
      middleMadeOutside[solid * triCount + t] = outsideOf(
        shape,
        (places[i] + places[j] + places[k]) / 3,
        (places[i + 1] + places[j + 1] + places[k + 1]) / 3,
        (places[i + 2] + places[j + 2] + places[k + 2]) / 3,
        side,
      )
    }
  }

  return { at, turn, free, pressed, fit, step, reset }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0))
}

function clampWithin(at: Float32Array, i: number, x: number, y: number, z: number, most: number) {
  const dx = at[i] - x
  const dy = at[i + 1] - y
  const dz = at[i + 2] - z
  const long = Math.sqrt(dx * dx + dy * dy + dz * dz)
  if (long <= most || long < 1e-12) return
  const k = most / long
  at[i] = x + dx * k
  at[i + 1] = y + dy * k
  at[i + 2] = z + dz * k
}
