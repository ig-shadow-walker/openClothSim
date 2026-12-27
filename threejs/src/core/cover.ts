import { weld } from './cell-table.ts'
import { facesOf } from './faces.ts'
import type { ClothRig } from './rig.ts'
import { heightOver, PLANE, sideOf, TIES, type SurfaceTies } from './surface.ts'

/**
 * THE LAST PASS, OVER WHAT IS DRAWN. The solver keeps a garment's HANDLES out of the skin, and they are
 * centimetres apart: between them a knee would still come through, and what the bones hold (a collar under
 * a hood, a robe under a belt) no handle moves at all. So each point about to be drawn is looked at against
 * the real skin (`surface.ts`), and one that is under it is lifted to just above it. One that has come
 * through a belt or a cape is put back under that. The solver never hears of it: it is millimetres.
 *
 * BETWEEN THE POINTS TOO: a garment is flat between them and a knee is round, so skin comes through the
 * middle of a triangle whose corners are all well over it. The long edges are looked at along their length,
 * and both ends lifted by what is missing there.
 *
 * A LINING STAYS INSIDE ITS CLOTH: how near the skin a point may come grows with how far from it it was
 * made, and the two faces of thick cloth are lifted by the same, whichever of them had to be (`together`).
 * A SEAM STAYS SHUT: points at one place are one point here. A LIFT COMES AT ONCE AND GOES GENTLY: a point
 * right at the skin would tremble.
 *
 * WHAT IT COSTS: one look at the skin for each patch of about a centimetre, for no more than `patches` of
 * them, and one to three for each long edge that is near the skin, for no more than `edges` looks.
 */

/** A patch is this wide (metres) or wider, for no more than so many of them; an edge is looked at once for each such length. */
const PATCH = 0.01
const EDGE = 0.025
/** `every`: worked out in one frame of so many. */
export type CoverLimits = { patches: number; edges: number; every: number }
export const COVER_FULL: CoverLimits = { patches: 5000, edges: 6000, every: 1 }
/** On a phone: every second frame, and what was lifted stays lifted in between. */
export const COVER_LIGHT: CoverLimits = { patches: 1800, edges: 1500, every: 2 }
/** How far off the skin a drawn point is kept (metres): made right on it, and made well off it. */
const ON_SKIN = 0.0018
const OFF_SKIN = 0.007
/**
 * A point this deep (metres) is lifted whole; twice as deep, not at all. What the solver leaves is about a
 * centimetre: a point deeper than that is asked about the wrong fold, and lifting it would crumple cloth
 * that lies well.
 */
const DEEPEST = 0.012
/** Past the skin's edge is not over it: this many spacings aside still is, and from there to the second less and less. */
const ASIDE = 1.3
const BESIDE = 3
/** The same for what lies over the garment: cloth beside a belt stands out past it, as it should. */
const ASIDE_OVER = 0.6
const BESIDE_OVER = 1.4
/** Spacings off the skin past which a patch is not under it anywhere. */
const CLEAR_OF = 2.5
/** Passes in which a point's neighbours come up with it, so what is lifted is a swell and not a spike. */
const SWELL = 2
/** Seconds a lift takes to come, and to go again. */
const COMES = 0.012
const GOES = 0.08

/** How near the skin a point may come, by how far off it was made. `rise`: how much of that is only what stands out round there. */
function nearest(off: number, rise: number, metre: number): number {
  if (off <= 0) return Math.max(off, -rise) + ON_SKIN * metre
  return ON_SKIN * metre + OFF_SKIN * metre * (1 - Math.exp(-off / (OFF_SKIN * metre)))
}

/** The garment over one surface. TIES numbers for each patch, point or place along an edge, one for each limb. */
type Layer = {
  ties: SurfaceTies
  /** The patches, and the places along edges, with some of this surface under them. */
  patchesOver: Int32Array[]
  edgesOver: Int32Array[]
  /** How near the surface each point may come, and each place along an edge. */
  least: Float32Array
  leastBetween: Float32Array
  /** The surface under each patch, how much the patch is over it (0 to 1), and how high (scene units). */
  planes: Float32Array
  now: Float32Array
  high: Float32Array
  /** The surface point each patch was last over. */
  last: Int32Array
  /** 1 where it was looked for in the frame before: it is only carried along in this one. And where it was then. */
  known: Uint8Array
  stood: Float32Array
  /** The same for each place along an edge: which way it was lifted, and how far. */
  felt: Uint8Array
  found: Float32Array
}

export class Cover {
  private readonly drawn: number
  private readonly total: number
  /** Which place each drawn point is at, the first point at each place, and the handle each place is drawn by. */
  private readonly ids: Int32Array
  private readonly first: Int32Array
  private readonly own: Int32Array
  /** The patches: the point each is asked by, and all of its points. */
  private readonly leaders: Int32Array
  private readonly patch: Int32Array
  private readonly patchStart: Int32Array
  private readonly patchPoint: Int32Array
  /** The places looked at along the long edges: the edge's two ends, and how far along. */
  private readonly ends: Int32Array
  private readonly along: Float32Array
  private readonly layers: Layer[]
  /** What each point is joined to. */
  private readonly joinStart: Int32Array
  private readonly joinedTo: Int32Array
  /** The points with the cloth's other face behind them, the three corners of the triangle there, and how much of each. */
  private readonly backed: Int32Array
  private readonly behind: Int32Array
  private readonly share: Float32Array
  private readonly pressed: Uint8Array
  private readonly metre: number
  private readonly every: number

  private readonly at: Float32Array
  private readonly before: Float32Array
  private readonly wanted: Float32Array
  private readonly swell: Float32Array
  private readonly met: Uint8Array
  private readonly meets: Int32Array
  private readonly plane = new Float32Array(PLANE)
  /** What each point was lifted by the last time, in the scene; and whether that still holds. */
  private readonly lift: Float32Array
  private settled = false
  /** Seconds, and frames, since it was last worked out. */
  private waited = 0
  private since = 0
  /** Which half of the patches and edges goes by what was found in the last frame. */
  private turn = 0

  /**
   * `made`: the garment's points as bound, and its triangles (`index`). `surfaces`: what its handles are tied
   * to, the one with the last word last. `metre`: bind space units in a metre. `pressed`: 1 for each handle a
   * hand presses now: what is under a hand is not lifted through it.
   */
  constructor(rig: ClothRig, made: Float32Array, index: ArrayLike<number> | null, surfaces: ReadonlyArray<SurfaceTies>, metre: number, pressed: Uint8Array, limits: CoverLimits = COVER_FULL) {
    const drawn = made.length / 3
    this.drawn = drawn
    this.pressed = pressed
    this.metre = metre
    this.every = limits.every

    /* ONE POINT FOR EACH PLACE. */
    const { ids, count: total } = weld(made, 1e-5 * metre)
    this.ids = ids
    this.total = total
    const own = new Int32Array(total)
    const points = new Float32Array(total * 3)
    const first = new Int32Array(total).fill(-1)
    for (let i = 0; i < drawn; i += 1) {
      const w = ids[i]
      if (first[w] >= 0) continue
      first[w] = i
      own[w] = rig.own[i]
      for (let k = 0; k < 3; k += 1) points[w * 3 + k] = made[i * 3 + k]
    }
    this.first = first
    this.own = own

    /* THE PATCHES: points close together that are drawn by the same handle. */
    const low = [Infinity, Infinity, Infinity]
    for (let i = 0; i < total; i += 1) for (let k = 0; k < 3; k += 1) low[k] = Math.min(low[k], points[i * 3 + k])
    let leaders: number[] = []
    const patch = new Int32Array(total)
    for (let size = PATCH * metre; ; size *= 1.35) {
      const cells = new Map<number, number>()
      leaders = []
      for (let i = 0; i < total; i += 1) {
        const cx = Math.floor((points[i * 3] - low[0]) / size)
        const cy = Math.floor((points[i * 3 + 1] - low[1]) / size)
        const cz = Math.floor((points[i * 3 + 2] - low[2]) / size)
        const key = ((cx * 8192 + cy) * 8192 + cz) * rig.count + own[i]
        let cell = cells.get(key)
        if (cell === undefined) {
          cell = leaders.length
          cells.set(key, cell)
          leaders.push(i)
        }
        patch[i] = cell
      }
      if (leaders.length <= Math.max(limits.patches, rig.count)) break
    }
    const count = leaders.length
    this.leaders = Int32Array.from(leaders)
    this.patch = patch
    this.patchStart = new Int32Array(count + 1)
    for (let i = 0; i < total; i += 1) this.patchStart[patch[i] + 1] += 1
    for (let l = 0; l < count; l += 1) this.patchStart[l + 1] += this.patchStart[l]
    this.patchPoint = new Int32Array(total)
    const filled = this.patchStart.slice()
    for (let i = 0; i < total; i += 1) {
      this.patchPoint[filled[patch[i]]] = i
      filled[patch[i]] += 1
    }

    /* THE EDGES, each once. */
    const edges: number[] = []
    const seen = new Set<number>()
    const corners = index ? index.length : drawn
    for (let f = 0; f + 2 < corners; f += 3) {
      for (let k = 0; k < 3; k += 1) {
        const p = ids[index ? index[f + k] : f + k]
        const q = ids[index ? index[f + ((k + 1) % 3)] : f + ((k + 1) % 3)]
        if (p === q) continue
        const a = Math.min(p, q)
        const b = Math.max(p, q)
        if (seen.has(a * total + b)) continue
        seen.add(a * total + b)
        edges.push(a, b)
      }
    }
    this.joinStart = new Int32Array(total + 1)
    for (const i of edges) this.joinStart[i + 1] += 1
    for (let i = 0; i < total; i += 1) this.joinStart[i + 1] += this.joinStart[i]
    this.joinedTo = new Int32Array(edges.length)
    const joined = this.joinStart.slice()
    for (let e = 0; e < edges.length; e += 2) {
      this.joinedTo[joined[edges[e]]] = edges[e + 1]
      joined[edges[e]] += 1
      this.joinedTo[joined[edges[e + 1]]] = edges[e]
      joined[edges[e + 1]] += 1
    }

    const faces = facesOf(points, ids, index, metre)
    this.backed = faces.backed
    this.behind = faces.behind
    this.share = faces.share

    /* THE PLACES ALONG THE LONG ONES, the longest first. */
    const long: Array<{ a: number; b: number; size: number }> = []
    for (let e = 0; e < edges.length; e += 2) {
      const size = sideOf(points, edges[e], edges[e + 1])
      if (size >= EDGE * metre) long.push({ a: edges[e], b: edges[e + 1], size })
    }
    long.sort((p, q) => q.size - p.size || p.a - q.a || p.b - q.b)
    const ends: number[] = []
    const along: number[] = []
    for (const { a, b, size } of long) {
      const times = Math.min(3, Math.max(1, Math.floor(size / (EDGE * metre) + 0.5) - 1))
      if (along.length + times > limits.edges) break
      for (let k = 1; k <= times; k += 1) {
        ends.push(a, b)
        along.push(k / (times + 1))
      }
    }
    this.ends = Int32Array.from(ends)
    this.along = Float32Array.from(along)

    this.layers = surfaces.map((ties) => this.layerOf(rig, points, ties))
    this.at = new Float32Array(total * 3)
    this.before = new Float32Array(total * 3)
    this.wanted = new Float32Array(total * 3)
    this.swell = new Float32Array(total * 3)
    this.met = new Uint8Array(total)
    this.meets = new Int32Array(total)
    this.lift = new Float32Array(total * 3)
  }

  /** How far from a surface each point was made, as the handle it is drawn by knows it. */
  private layerOf(rig: ClothRig, points: Float32Array, ties: SurfaceTies): Layer {
    const { leaders, patch, ends, along, own, total, metre, plane } = this
    const { surface } = ties
    const { rest, restNormal } = surface
    const count = leaders.length
    const over = new Uint8Array(count * TIES)
    const least = new Float32Array(total * TIES)
    const leastBetween = new Float32Array(along.length * TIES)
    const planes = new Float32Array(count * TIES * PLANE)
    const last = new Int32Array(count * TIES).fill(-1)
    const patchesOver: Int32Array[] = []
    const edgesOver: Int32Array[] = []
    for (let slot = 0; slot < TIES; slot += 1) {
      const mine: number[] = []
      for (let l = 0; l < count; l += 1) {
        const i = leaders[l]
        const o = own[i] * TIES + slot
        // What the bones hold moves with the skin nearest it, and is asked about that alone.
        if (ties.made[o] < 0 || (slot > 0 && rig.held[own[i]])) continue
        const k = l * TIES + slot
        last[k] = surface.underNow(rest, restNormal, ties.made[o], ties.limb[o], 0, 1, points[i * 3], points[i * 3 + 1], points[i * 3 + 2], 12, planes, k * PLANE)
        over[k] = 1
        mine.push(l)
      }
      patchesOver.push(Int32Array.from(mine))
      for (let i = 0; i < total; i += 1) {
        const k = patch[i] * TIES + slot
        if (!over[k]) continue
        const p = k * PLANE
        least[i * TIES + slot] = nearest(heightOver(planes, p, points[i * 3], points[i * 3 + 1], points[i * 3 + 2]), planes[p + 12], metre)
      }
      const places: number[] = []
      for (let e = 0; e < along.length; e += 1) {
        const a = ends[e * 2]
        const b = ends[e * 2 + 1]
        const k = patch[a] * TIES + slot
        if (over[k] || over[patch[b] * TIES + slot]) places.push(e)
        if (!over[k]) continue
        const t = along[e]
        const x = points[a * 3] + (points[b * 3] - points[a * 3]) * t
        const y = points[a * 3 + 1] + (points[b * 3 + 1] - points[a * 3 + 1]) * t
        const z = points[a * 3 + 2] + (points[b * 3 + 2] - points[a * 3 + 2]) * t
        surface.underNow(rest, restNormal, last[k], ties.limb[own[a] * TIES + slot], 0, 1, x, y, z, 8, plane, 0)
        leastBetween[e * TIES + slot] = nearest(heightOver(plane, 0, x, y, z), plane[12], metre)
      }
      edgesOver.push(Int32Array.from(places))
    }
    return {
      ties,
      patchesOver,
      edgesOver,
      least,
      leastBetween,
      planes,
      now: new Float32Array(count * TIES),
      high: new Float32Array(count * TIES).fill(Infinity),
      last,
      known: new Uint8Array(count * TIES),
      stood: new Float32Array(count * TIES * 6),
      felt: new Uint8Array(along.length * TIES),
      found: new Float32Array(along.length * TIES * 4),
    }
  }

  /** The cloth starts again: what each patch was over no longer holds. */
  forget(): void {
    this.settled = false
    for (const { last, known, felt } of this.layers) {
      last.fill(-1)
      known.fill(0)
      felt.fill(0)
    }
  }

  /**
   * Moves the points of `scene` (every drawn point there) that are under the skin or through what lies over
   * them. `scale`: scene units in one of bind space. `dt`: seconds since the last time.
   */
  settle(scene: Float32Array, scale: number, dt: number): void {
    this.waited += dt
    this.since += 1
    if (this.settled && this.since < this.every) {
      this.raise(scene)
      return
    }
    const { total, first, at, before } = this
    for (let w = 0; w < total; w += 1) {
      const i = first[w] * 3
      at[w * 3] = scene[i]
      at[w * 3 + 1] = scene[i + 1]
      at[w * 3 + 2] = scene[i + 2]
    }
    before.set(at)
    this.turn = 1 - this.turn
    for (let c = 0; c < this.layers.length; c += 1) {
      for (let slot = 0; slot < TIES; slot += 1) {
        this.lookUnder(this.layers[c], slot, c === this.layers.length - 1, scale)
        this.lookBetween(this.layers[c], slot, c === this.layers.length - 1, scale)
      }
    }
    this.ease(this.waited)
    this.waited = 0
    this.since = 0
    this.raise(scene)
  }

  private raise(scene: Float32Array): void {
    const { drawn, ids, lift } = this
    for (let i = 0; i < drawn; i += 1) {
      const w = ids[i] * 3
      scene[i * 3] += lift[w]
      scene[i * 3 + 1] += lift[w + 1]
      scene[i * 3 + 2] += lift[w + 2]
    }
  }

  /** Each patch: the skin under the point it is asked by, and each of its points off that. */
  private lookUnder(layer: Layer, slot: number, body: boolean, scale: number): void {
    const { at, own, leaders, patchStart, patchPoint, pressed, turn } = this
    const { ties, planes, now, high, known, stood, least, last } = layer
    const { surface } = ties
    const deepest = DEEPEST * this.metre * scale
    const wide = surface.spacing * scale
    const over = layer.patchesOver[slot]
    for (let q = 0; q < over.length; q += 1) {
      const l = over[q]
      const k = l * TIES + slot
      now[k] = 0
      high[k] = Infinity
      const i = leaders[l]
      if (pressed[own[i]]) continue
      const o = own[i] * TIES + slot
      const x = at[i * 3]
      const y = at[i * 3 + 1]
      const z = at[i * 3 + 2]
      // From where its handle is, or from where it was itself: whichever is nearer.
      let from = ties.now[o]
      if (last[k] >= 0 && last[k] !== from && farFrom(surface.at, last[k], x, y, z) < farFrom(surface.at, from, x, y, z)) from = last[k]
      const h = from * 3
      const off = (x - surface.at[h]) * surface.normal[h] + (y - surface.at[h + 1]) * surface.normal[h + 1] + (z - surface.at[h + 2]) * surface.normal[h + 2]
      if (off > CLEAR_OF * wide) {
        last[k] = from
        known[k] = 0
        continue
      }
      const p = k * PLANE
      if (known[k] && (l & 1) === turn && last[k] === from) {
        // Looked for in the last frame: what was found then has moved with the skin.
        for (let c = 0; c < 3; c += 1) {
          planes[p + c] += surface.at[h + c] - stood[k * 6 + c]
          planes[p + 3 + c] += surface.normal[h + c] - stood[k * 6 + 3 + c]
        }
        known[k] = 0
      } else {
        last[k] = surface.underNow(surface.at, surface.normal, from, ties.limb[o], least[i * TIES + slot] * scale, scale, x, y, z, 8, planes, p)
        known[k] = 1
        const to = last[k] * 3
        for (let c = 0; c < 3; c += 1) {
          stood[k * 6 + c] = surface.at[to + c]
          stood[k * 6 + 3 + c] = surface.normal[to + c]
        }
      }
      const dx = x - planes[p]
      const dy = y - planes[p + 1]
      const dz = z - planes[p + 2]
      const out = dx * planes[p + 3] + dy * planes[p + 4] + dz * planes[p + 5]
      const whole = dx * dx + dy * dy + dz * dz
      high[k] = Math.max(out - planes[p + 12], 0)
      now[k] = out - planes[p + 12] < 2 * wide ? overOf(whole - out * out, wide, body) : 0
      if (now[k] === 0) {
        high[k] = Math.sqrt(whole)
        continue
      }
      for (let n = patchStart[l]; n < patchStart[l + 1]; n += 1) {
        const w = patchPoint[n]
        const v = w * 3
        const need = least[w * TIES + slot] * scale - heightOver(planes, p, at[v], at[v + 1], at[v + 2])
        if (need <= 0) continue
        const up = now[k] * liftFor(need, deepest)
        at[v] += planes[p + 3] * up
        at[v + 1] += planes[p + 4] * up
        at[v + 2] += planes[p + 5] * up
      }
    }
  }

  /** Between the points: each place along a long edge, both ends lifted by what is missing there. */
  private lookBetween(layer: Layer, slot: number, body: boolean, scale: number): void {
    const { at, own, ends, along, patch, plane, turn } = this
    const { ties, planes, high, leastBetween, last, felt, found } = layer
    const { surface } = ties
    const deepest = DEEPEST * this.metre * scale
    const wide = surface.spacing * scale
    const over = layer.edgesOver[slot]
    for (let q = 0; q < over.length; q += 1) {
      const e = over[q]
      const a = ends[e * 2]
      const b = ends[e * 2 + 1]
      const m = e * TIES + slot
      const t = along[e]
      if (felt[m] && (e & 1) === turn) {
        // Looked at in the last frame: the same again, and looked at anew in the next.
        felt[m] = 0
        const more = found[m * 4 + 3]
        if (more === 0) continue
        for (let c = 0; c < 3; c += 1) {
          at[a * 3 + c] += found[m * 4 + c] * more * (1 - t)
          at[b * 3 + c] += found[m * 4 + c] * more * t
        }
        continue
      }
      felt[m] = 1
      found[m * 4 + 3] = 0
      const ka = patch[a] * TIES + slot
      const kb = patch[b] * TIES + slot
      const k = high[ka] <= high[kb] ? ka : kb
      if (high[k] === Infinity) continue
      const va = a * 3
      const vb = b * 3
      const ex = at[vb] - at[va]
      const ey = at[vb + 1] - at[va + 1]
      const ez = at[vb + 2] - at[va + 2]
      // The nearer end is further off than half its length: no skin reaches the middle.
      if (high[k] * high[k] > 0.25 * (ex * ex + ey * ey + ez * ez)) continue
      const x = at[va] + ex * t
      const y = at[va + 1] + ey * t
      const z = at[va + 2] + ez * t
      const need = leastBetween[m] * scale
      // Well off the plane its nearer end is over, and a limb only falls away from that.
      if (heightOver(planes, k * PLANE, x, y, z) > need + 0.5 * wide) continue
      surface.underNow(surface.at, surface.normal, last[k], ties.limb[own[k === ka ? a : b] * TIES + slot], need, scale, x, y, z, 4, plane, 0)
      const out = heightOver(plane, 0, x, y, z)
      if (out >= need) continue
      const dx = x - plane[0]
      const dy = y - plane[1]
      const dz = z - plane[2]
      const up = out + plane[12]
      const more = (overOf(dx * dx + dy * dy + dz * dz - up * up, wide, body) * liftFor(need - out, deepest)) / ((1 - t) * (1 - t) + t * t)
      if (more === 0) continue
      found[m * 4] = plane[3]
      found[m * 4 + 1] = plane[4]
      found[m * 4 + 2] = plane[5]
      found[m * 4 + 3] = more
      for (let c = 0; c < 3; c += 1) {
        at[va + c] += plane[3 + c] * more * (1 - t)
        at[vb + c] += plane[3 + c] * more * t
      }
    }
  }

  /** The two faces of thick cloth by the same: each point at least as the face behind it, and the corners there at least as the point. */
  private together(): void {
    const { wanted, swell, backed, behind, share, met, meets } = this
    let round = 0
    const least = (i: number, x: number, y: number, z: number) => {
      const w = i * 3
      if (!met[i]) {
        met[i] = 1
        meets[round] = i
        round += 1
        swell[w] = wanted[w]
        swell[w + 1] = wanted[w + 1]
        swell[w + 2] = wanted[w + 2]
      }
      if (x * x + y * y + z * z <= swell[w] * swell[w] + swell[w + 1] * swell[w + 1] + swell[w + 2] * swell[w + 2]) return
      swell[w] = x
      swell[w + 1] = y
      swell[w + 2] = z
    }
    for (let q = 0; q < backed.length; q += 1) {
      const i = backed[q]
      const x = wanted[i * 3]
      const y = wanted[i * 3 + 1]
      const z = wanted[i * 3 + 2]
      const a = behind[q * 3] * 3
      const b = behind[q * 3 + 1] * 3
      const c = behind[q * 3 + 2] * 3
      const u = share[q * 3]
      const v = share[q * 3 + 1]
      const w = share[q * 3 + 2]
      const bx = wanted[a] * u + wanted[b] * v + wanted[c] * w
      const by = wanted[a + 1] * u + wanted[b + 1] * v + wanted[c + 1] * w
      const bz = wanted[a + 2] * u + wanted[b + 2] * v + wanted[c + 2] * w
      if (bx !== 0 || by !== 0 || bz !== 0) least(i, bx, by, bz)
      if (x === 0 && y === 0 && z === 0) continue
      for (let k = 0; k < 3; k += 1) {
        const of = Math.min(1, 3 * share[q * 3 + k])
        if (of > 0) least(behind[q * 3 + k], x * of, y * of, z * of)
      }
    }
    for (let k = 0; k < round; k += 1) {
      const i = meets[k]
      const w = i * 3
      met[i] = 0
      wanted[w] = swell[w]
      wanted[w + 1] = swell[w + 1]
      wanted[w + 2] = swell[w + 2]
      swell[w] = 0
      swell[w + 1] = 0
      swell[w + 2] = 0
    }
  }

  /** What was lifted as a swell, and over time. */
  private ease(dt: number): void {
    const { total, at, before, wanted, swell, met, meets, joinStart, joinedTo, lift } = this
    const comes = this.settled ? 1 - Math.exp(-dt / COMES) : 1
    const goes = this.settled ? 1 - Math.exp(-dt / GOES) : 1
    this.settled = true
    for (let i = 0; i < total * 3; i += 1) wanted[i] = at[i] - before[i]
    for (let pass = 0; pass < SWELL; pass += 1) {
      // Only round what is lifted: most of a garment is not.
      let round = 0
      for (let i = 0; i < total; i += 1) {
        const x = wanted[i * 3]
        const y = wanted[i * 3 + 1]
        const z = wanted[i * 3 + 2]
        if (x === 0 && y === 0 && z === 0) continue
        for (let k = joinStart[i]; k < joinStart[i + 1]; k += 1) {
          const j = joinedTo[k]
          if (!met[j]) {
            met[j] = 1
            meets[round] = j
            round += 1
          }
          swell[j * 3] += x
          swell[j * 3 + 1] += y
          swell[j * 3 + 2] += z
        }
      }
      for (let k = 0; k < round; k += 1) {
        const i = meets[k]
        const w = i * 3
        const of = joinStart[i + 1] - joinStart[i]
        const x = swell[w] / of
        const y = swell[w + 1] / of
        const z = swell[w + 2] / of
        met[i] = 0
        swell[w] = 0
        swell[w + 1] = 0
        swell[w + 2] = 0
        if (x * x + y * y + z * z <= wanted[w] * wanted[w] + wanted[w + 1] * wanted[w + 1] + wanted[w + 2] * wanted[w + 2]) continue
        wanted[w] = x
        wanted[w + 1] = y
        wanted[w + 2] = z
      }
    }
    this.together()
    for (let w = 0; w < total * 3; w += 3) {
      const x = wanted[w]
      const y = wanted[w + 1]
      const z = wanted[w + 2]
      const share = x * x + y * y + z * z >= lift[w] * lift[w] + lift[w + 1] * lift[w + 1] + lift[w + 2] * lift[w + 2] ? comes : goes
      lift[w] += (x - lift[w]) * share
      lift[w + 1] += (y - lift[w + 1]) * share
      lift[w + 2] += (z - lift[w + 2]) * share
    }
  }
}

/** How far a surface point is from a place, squared. */
function farFrom(at: Float32Array, j: number, x: number, y: number, z: number): number {
  const dx = x - at[j * 3]
  const dy = y - at[j * 3 + 1]
  const dz = z - at[j * 3 + 2]
  return dx * dx + dy * dy + dz * dz
}

/** How much of what is missing is made up. */
function liftFor(need: number, deepest: number): number {
  if (need <= 0 || need >= 2 * deepest) return 0
  return need <= deepest ? need : need * (2 - need / deepest)
}

/** How much a place so far aside of the skin's nearest (squared) is over it, 0 to 1. */
function overOf(aside: number, wide: number, body: boolean): number {
  const all = body ? ASIDE : ASIDE_OVER
  const none = body ? BESIDE : BESIDE_OVER
  return Math.min(1, Math.max(0, (none - Math.sqrt(Math.max(0, aside)) / wide) / (none - all)))
}
