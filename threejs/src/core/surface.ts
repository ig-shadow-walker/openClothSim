import { CellTable } from './cell-table.ts'
import type { Numbers } from './matrix.ts'

/**
 * THE REAL SKIN UNDER A GARMENT, AS THE CLOTH MEETS IT.
 *
 * A bone's solid is the convex hull of the skin it carries. It is rigid, so it misses the skin where a
 * joint bends it. It is fuller than the body in every hollow. And nothing thin can be said with it: with
 * a shirt tail under a coat, the thigh's hull is so wide that the coat is made inside it, and cloth made
 * inside a solid is left alone.
 *
 * So the body itself is met too: a light copy of its surface, a point and its normal for about every
 * centimetre and a half of skin, moved each frame by the bones that move the skin.
 *
 * WHICH SIDE IS OUT IS REMEMBERED, NOT GUESSED. A point deep in a thigh is as near its back as its front.
 * So every handle keeps the skin point it was made over, and from frame to frame only WALKS from there to
 * a nearer one beside it: it slides round a leg as cloth does. While it is inside, it walks from the place
 * it will be put out at, so it never comes out of the other side. It keeps one such place for each of the
 * two limbs nearest it: the middle of a skirt has both legs to stay out of.
 *
 * WHAT LIES OVER the garment (a belt, a cape: `layers.ts`) is a surface of its own, turned inside out.
 */

/** Surface points each one is beside, at most. */
const BESIDE = 12
/** Two points are beside each other within this many spacings, when they face alike by this much (a cosine). */
const BESIDE_WITHIN = 1.9
const FACING = 0.25
/** Skin shut in on nearly every side within this many spacings (the leg inside a boot) meets no cloth. */
const SHUT_IN = 4
/** How far round a handle nearer skin is looked for each frame, and how near its face it must be, in spacings. */
const SEEK = 4
const TOUCH = 1

/** Where a garment that is cloth itself was last drawn, in the scene. */
export type DrawnCloth = { at: Float32Array; normal: Float32Array | null }

/** A mesh a surface is made of, in the bones' bind space. */
export type SurfacePart = {
  points: Float32Array
  normals: Float32Array
  /** Three point numbers a triangle; null when every three points are one. */
  index: ArrayLike<number> | null
  skinIndex: ArrayLike<number>
  skinWeight: ArrayLike<number>
  /** The limb each point is part of, 0 for the trunk (`carriersOf`). */
  limb: Int32Array
  /** 1 for each point left out; null for none. */
  skip: Uint8Array | null
  /** For a garment that is cloth: it is met where it is drawn, not where the bones have it. */
  drawn: DrawnCloth | null
}

/** Numbers a plane is: a place on the skin (3), the way out there (3), how much each moves over the frame (6), and how high the skin round there stands out of it (1): a cuff, a fold of trousers. */
export const PLANE = 13

export class Surface {
  readonly count: number
  /** How far apart its points are, about, in bind space. */
  readonly spacing: number
  /** Each point and its normal, as bound. */
  readonly rest: Float32Array
  readonly restNormal: Float32Array
  /** The same in the scene, now and the frame before. */
  readonly at: Float32Array
  readonly normal: Float32Array
  readonly atBefore: Float32Array
  readonly normalBefore: Float32Array
  /** The limb each point is part of: 0 for the trunk. */
  readonly limb: Int32Array
  /** The points beside point i: `beside[start[i]]` to `beside[start[i + 1]]`. */
  readonly start: Int32Array
  readonly beside: Int32Array
  /** The points where they are now: filled by `seekSurface`. */
  readonly table: CellTable
  /** The bones it is moved by. */
  readonly bones: number[]
  private readonly way: number
  /** The corners of the meshes that are used, a mesh after another; each point lies between three of them. */
  private readonly ranges: Array<{ from: number; to: number; drawn: DrawnCloth | null }>
  private readonly cornerPoint: Int32Array
  private readonly cornerRest: Float32Array
  private readonly cornerBone: Int32Array
  private readonly cornerShare: Float32Array
  private readonly cornerAt: Float32Array
  private readonly between: Int32Array
  private readonly share: Float32Array
  /** The points whose normal each corner turns: those it is the first of. */
  private readonly turnStart: Int32Array
  private readonly turned: Int32Array
  /** How much of a say each point beside the one asked about has. */
  private readonly say = new Float32Array(BESIDE)

  /**
   * The surface of `parts`, a point about every `spacing`. What is further than `reach` from every one of
   * `near` (the garment's points) is left out: cloth never gets there. Null when nothing is left.
   * `outerOver`: for what lies over the garment, the surface it lies over. Only its outer face is taken.
   */
  static create(parts: ReadonlyArray<SurfacePart>, spacing: number, near: Float32Array, reach: number, outerOver: Surface | null = null): Surface | null {
    const way = outerOver ? -1 : 1
    /* EVERY CORNER, and more inside each triangle too large to be known by its corners: up to three corners and their shares. */
    const place: number[] = []
    const facing: number[] = []
    const from: number[] = []
    const shares: number[] = []
    const whose: number[] = []
    const close = nearCells(near, reach)
    parts.forEach((part, s) => {
      const { points, normals, index, skip } = part
      const total = points.length / 3
      const corners = index ? index.length : total
      const taken = new Uint8Array(total)
      const add = (a: number, b: number, c: number, u: number, v: number, w: number) => {
        const x = points[a * 3] * u + points[b * 3] * v + points[c * 3] * w
        const y = points[a * 3 + 1] * u + points[b * 3 + 1] * v + points[c * 3 + 1] * w
        const z = points[a * 3 + 2] * u + points[b * 3 + 2] * v + points[c * 3 + 2] * w
        if (!close(x, y, z)) return
        const nx = normals[a * 3] * u + normals[b * 3] * v + normals[c * 3] * w
        const ny = normals[a * 3 + 1] * u + normals[b * 3 + 1] * v + normals[c * 3 + 1] * w
        const nz = normals[a * 3 + 2] * u + normals[b * 3 + 2] * v + normals[c * 3 + 2] * w
        const long = Math.sqrt(nx * nx + ny * ny + nz * nz)
        if (!(long > 1e-6)) return
        place.push(x, y, z)
        facing.push((way * nx) / long, (way * ny) / long, (way * nz) / long)
        from.push(a, b, c)
        shares.push(u, v, w)
        whose.push(s)
      }
      for (let f = 0; f + 2 < corners; f += 3) {
        const a = index ? index[f] : f
        const b = index ? index[f + 1] : f + 1
        const c = index ? index[f + 2] : f + 2
        if (skip && (skip[a] || skip[b] || skip[c])) continue
        for (let k = 0; k < 3; k += 1) {
          const i = k === 0 ? a : k === 1 ? b : c
          if (taken[i]) continue
          taken[i] = 1
          add(i, i, i, 1, 0, 0)
        }
        const longest = Math.max(sideOf(points, a, b), sideOf(points, b, c), sideOf(points, a, c))
        const steps = Math.min(48, Math.ceil(longest / spacing))
        for (let i = 0; steps > 1 && i <= steps; i += 1) {
          for (let j = 0; j <= steps - i; j += 1) {
            const k = steps - i - j
            if (i === steps || j === steps || k === steps) continue
            add(a, b, c, i / steps, j / steps, k / steps)
          }
        }
      }
    })
    const many = whose.length
    if (many === 0) return null

    /*
     * ONE FOR EACH CELL AND EACH WAY SKIN FACES IN IT: the two faces of a shirt tail are millimetres apart
     * and must not become one. The point kept is the one furthest out, so no skin of the cell stands
     * outside the surface. Its normal is the cell's.
     */
    const spots = Float32Array.from(place)
    const low = lowest(spots)
    const groups = new Map<number, number>()
    const group = new Int32Array(many)
    const sum: number[] = []
    for (let i = 0; i < many; i += 1) {
      const nx = facing[i * 3]
      const ny = facing[i * 3 + 1]
      const nz = facing[i * 3 + 2]
      const ax = Math.abs(nx)
      const ay = Math.abs(ny)
      const az = Math.abs(nz)
      const facet = ax >= ay && ax >= az ? (nx > 0 ? 0 : 1) : ay >= az ? (ny > 0 ? 2 : 3) : nz > 0 ? 4 : 5
      const cx = Math.floor((spots[i * 3] - low[0]) / spacing)
      const cy = Math.floor((spots[i * 3 + 1] - low[1]) / spacing)
      const cz = Math.floor((spots[i * 3 + 2] - low[2]) / spacing)
      const key = ((cx * 8192 + cy) * 8192 + cz) * 6 + facet
      let g = groups.get(key)
      if (g === undefined) {
        g = groups.size
        groups.set(key, g)
        sum.push(0, 0, 0)
      }
      group[i] = g
      sum[g * 3] += nx
      sum[g * 3 + 1] += ny
      sum[g * 3 + 2] += nz
    }
    const cells = groups.size
    const best = new Int32Array(cells).fill(-1)
    const far = new Float64Array(cells).fill(-Infinity)
    for (let i = 0; i < many; i += 1) {
      const g = group[i]
      const out = spots[i * 3] * sum[g * 3] + spots[i * 3 + 1] * sum[g * 3 + 1] + spots[i * 3 + 2] * sum[g * 3 + 2]
      if (out > far[g]) {
        far[g] = out
        best[g] = i
      }
    }
    const first = new Float32Array(cells * 3)
    const firstNormal = new Float32Array(cells * 3)
    for (let g = 0; g < cells; g += 1) {
      const long = Math.sqrt(sum[g * 3] * sum[g * 3] + sum[g * 3 + 1] * sum[g * 3 + 1] + sum[g * 3 + 2] * sum[g * 3 + 2]) || 1
      for (let k = 0; k < 3; k += 1) {
        first[g * 3 + k] = spots[best[g] * 3 + k]
        firstNormal[g * 3 + k] = sum[g * 3 + k] / long
      }
    }
    const open = outerOver ? outerFace(first, firstNormal, outerOver) : openToCloth(first, firstNormal, spacing)
    const kept: number[] = []
    for (let g = 0; g < cells; g += 1) if (open[g]) kept.push(best[g], g)
    return kept.length === 0 ? null : new Surface(parts, spacing, way, first, firstNormal, kept, from, shares, whose)
  }

  /** `kept`: for each point, the place it was taken from and its cell. `from`, `shares`, `whose`: each place's corners, their shares, and its part. */
  private constructor(
    parts: ReadonlyArray<SurfacePart>,
    spacing: number,
    way: number,
    first: Float32Array,
    firstNormal: Float32Array,
    kept: ReadonlyArray<number>,
    from: ReadonlyArray<number>,
    shares: ReadonlyArray<number>,
    whose: ReadonlyArray<number>,
  ) {
    const count = kept.length / 2
    this.count = count
    this.spacing = spacing
    this.way = way
    const rest = new Float32Array(count * 3)
    const restNormal = new Float32Array(count * 3)
    for (let i = 0; i < count; i += 1) {
      for (let k = 0; k < 3; k += 1) {
        rest[i * 3 + k] = first[kept[i * 2 + 1] * 3 + k]
        restNormal[i * 3 + k] = firstNormal[kept[i * 2 + 1] * 3 + k]
      }
    }
    this.rest = rest
    this.restNormal = restNormal

    /* WHAT IS BESIDE WHAT: near, and facing alike. So a walk goes along the skin and never to its other face, or to the other leg. */
    const reach = BESIDE_WITHIN * spacing
    const table = new CellTable(rest, count, reach)
    const start = new Int32Array(count + 1)
    const beside: number[] = []
    const near = new Int32Array(BESIDE)
    const nearApart = new Float64Array(BESIDE)
    for (let i = 0; i < count; i += 1) {
      const found = table.round(rest[i * 3], rest[i * 3 + 1], rest[i * 3 + 2], reach)
      let have = 0
      for (let f = 0; f < found; f += 1) {
        const j = table.found[f]
        if (j === i) continue
        const alike = restNormal[i * 3] * restNormal[j * 3] + restNormal[i * 3 + 1] * restNormal[j * 3 + 1] + restNormal[i * 3 + 2] * restNormal[j * 3 + 2]
        if (!(alike > FACING)) continue
        // Kept in order, nearest first; of two as near, the lower number.
        const apart = table.apart[f]
        let slot = have
        while (slot > 0 && (nearApart[slot - 1] > apart || (nearApart[slot - 1] === apart && near[slot - 1] > j))) slot -= 1
        if (slot >= BESIDE) continue
        for (let k = Math.min(have, BESIDE - 1); k > slot; k -= 1) {
          near[k] = near[k - 1]
          nearApart[k] = nearApart[k - 1]
        }
        near[slot] = j
        nearApart[slot] = apart
        if (have < BESIDE) have += 1
      }
      for (let k = 0; k < have; k += 1) beside.push(near[k])
      start[i + 1] = beside.length
    }
    this.start = start
    this.beside = Int32Array.from(beside)

    /* WHAT MOVES EACH POINT: the corners that are used, posed once each, and the points put between them. */
    this.limb = new Int32Array(count)
    this.between = new Int32Array(count * 3)
    this.share = new Float32Array(count * 3)
    this.ranges = []
    const cornerPoint: number[] = []
    const cornerRest: number[] = []
    const cornerBone: number[] = []
    const cornerShare: number[] = []
    const isUsed: number[] = []
    parts.forEach((part, s) => {
      const known = new Int32Array(part.points.length / 3).fill(-1)
      const begin = cornerPoint.length
      for (let i = 0; i < count; i += 1) {
        const p = kept[i * 2]
        if (whose[p] !== s) continue
        this.limb[i] = part.limb[from[p * 3]]
        for (let k = 0; k < 3; k += 1) {
          const corner = from[p * 3 + k]
          if (known[corner] < 0) {
            known[corner] = cornerPoint.length
            cornerPoint.push(corner)
            for (let c = 0; c < 3; c += 1) cornerRest.push(part.points[corner * 3 + c])
            for (let c = corner * 4; c < corner * 4 + 4; c += 1) {
              const weight = part.drawn ? 0 : part.skinWeight[c]
              cornerBone.push(weight > 0 ? part.skinIndex[c] : 0)
              cornerShare.push(weight)
              if (weight > 0) isUsed[part.skinIndex[c]] = 1
            }
          }
          this.between[i * 3 + k] = known[corner]
          this.share[i * 3 + k] = shares[p * 3 + k]
        }
      }
      if (cornerPoint.length > begin) this.ranges.push({ from: begin, to: cornerPoint.length, drawn: part.drawn })
    })
    const corners = cornerPoint.length
    this.cornerPoint = Int32Array.from(cornerPoint)
    this.cornerRest = Float32Array.from(cornerRest)
    this.cornerBone = Int32Array.from(cornerBone)
    this.cornerShare = Float32Array.from(cornerShare)
    this.cornerAt = new Float32Array(corners * 3)
    this.bones = []
    for (let b = 0; b < isUsed.length; b += 1) if (isUsed[b]) this.bones.push(b)
    this.turnStart = new Int32Array(corners + 1)
    for (let i = 0; i < count; i += 1) this.turnStart[this.between[i * 3] + 1] += 1
    for (let c = 0; c < corners; c += 1) this.turnStart[c + 1] += this.turnStart[c]
    this.turned = new Int32Array(count)
    const filled = this.turnStart.slice()
    for (let i = 0; i < count; i += 1) {
      const c = this.between[i * 3]
      this.turned[filled[c]] = i
      filled[c] += 1
    }

    this.at = new Float32Array(count * 3)
    this.normal = new Float32Array(count * 3)
    this.atBefore = new Float32Array(count * 3)
    this.normalBefore = new Float32Array(count * 3)
    this.table = new CellTable(this.at, count, SEEK * spacing)
  }

  /** Puts every point where the bones carry it now. `matrices`: each bone's bind-to-scene matrix. `anew`: nothing was before. */
  pose(matrices: Numbers, anew: boolean): void {
    const { count, way, restNormal, at, normal, cornerPoint, cornerRest, cornerBone, cornerShare, cornerAt, between, share, turnStart, turned } = this
    if (!anew) {
      this.atBefore.set(at)
      this.normalBefore.set(normal)
    }
    for (const { from, to, drawn } of this.ranges) {
      if (drawn) {
        for (let c = from; c < to; c += 1) {
          const v = cornerPoint[c] * 3
          for (let k = 0; k < 3; k += 1) cornerAt[c * 3 + k] = drawn.at[v + k]
          for (let q = turnStart[c]; q < turnStart[c + 1]; q += 1) {
            const i = turned[q] * 3
            const from = drawn.normal
            const size = from ? Math.sqrt(from[v] * from[v] + from[v + 1] * from[v + 1] + from[v + 2] * from[v + 2]) || 1 : 1
            for (let k = 0; k < 3; k += 1) normal[i + k] = from ? (way * from[v + k]) / size : restNormal[i + k]
          }
        }
        continue
      }
      for (let c = from; c < to; c += 1) {
        const x = cornerRest[c * 3]
        const y = cornerRest[c * 3 + 1]
        const z = cornerRest[c * 3 + 2]
        let m0 = 0
        let m1 = 0
        let m2 = 0
        let m4 = 0
        let m5 = 0
        let m6 = 0
        let m8 = 0
        let m9 = 0
        let m10 = 0
        let m12 = 0
        let m13 = 0
        let m14 = 0
        for (let k = c * 4; k < c * 4 + 4; k += 1) {
          const w = cornerShare[k]
          if (!(w > 0)) continue
          const b = cornerBone[k] * 16
          m0 += w * matrices[b]
          m1 += w * matrices[b + 1]
          m2 += w * matrices[b + 2]
          m4 += w * matrices[b + 4]
          m5 += w * matrices[b + 5]
          m6 += w * matrices[b + 6]
          m8 += w * matrices[b + 8]
          m9 += w * matrices[b + 9]
          m10 += w * matrices[b + 10]
          m12 += w * matrices[b + 12]
          m13 += w * matrices[b + 13]
          m14 += w * matrices[b + 14]
        }
        cornerAt[c * 3] = m0 * x + m4 * y + m8 * z + m12
        cornerAt[c * 3 + 1] = m1 * x + m5 * y + m9 * z + m13
        cornerAt[c * 3 + 2] = m2 * x + m6 * y + m10 * z + m14
        for (let q = turnStart[c]; q < turnStart[c + 1]; q += 1) {
          const i = turned[q] * 3
          const nx = restNormal[i]
          const ny = restNormal[i + 1]
          const nz = restNormal[i + 2]
          const tx = m0 * nx + m4 * ny + m8 * nz
          const ty = m1 * nx + m5 * ny + m9 * nz
          const tz = m2 * nx + m6 * ny + m10 * nz
          const size = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1
          normal[i] = tx / size
          normal[i + 1] = ty / size
          normal[i + 2] = tz / size
        }
      }
    }
    for (let i = 0; i < count; i += 1) {
      const a = between[i * 3] * 3
      const b = between[i * 3 + 1] * 3
      const c = between[i * 3 + 2] * 3
      const u = share[i * 3]
      const v = share[i * 3 + 1]
      const w = share[i * 3 + 2]
      for (let k = 0; k < 3; k += 1) at[i * 3 + k] = cornerAt[a + k] * u + cornerAt[b + k] * v + cornerAt[c + k] * w
    }
    if (anew) {
      this.atBefore.set(at)
      this.normalBefore.set(normal)
    }
  }

  /**
   * THE SKIN UNDER A PLACE, AS A PLANE. From point `from`, a walk along the trunk and `limb` to the point
   * nearest (x, y, z), `t` of the way from the last frame to this one, `most` steps at most. Then the
   * surface there, its points blended by how near they are, so cloth sliding over it feels no steps.
   * Written to `out` at `o` (`PLANE`). Returns the point walked to.
   *
   * `least`: how far out the cloth is to be. A place nearer than that, or inside, is looked for from where
   * it will be put out at. `scale`: how much larger the points are than in bind space.
   */
  under(from: number, limb: number, least: number, scale: number, x: number, y: number, z: number, t: number, most: number, out: Float32Array, o: number): number {
    const { at, atBefore, normal, normalBefore, start, beside, limb: limbs } = this
    const u = 1 - t
    let here = from
    let qx = x
    let qy = y
    let qz = z
    for (let step = 0; step < most; step += 1) {
      const h = here * 3
      const hx = atBefore[h] * u + at[h] * t
      const hy = atBefore[h + 1] * u + at[h + 1] * t
      const hz = atBefore[h + 2] * u + at[h + 2] * t
      const nx = normalBefore[h] * u + normal[h] * t
      const ny = normalBefore[h + 1] * u + normal[h + 1] * t
      const nz = normalBefore[h + 2] * u + normal[h + 2] * t
      const lift = Math.max(0, least - ((x - hx) * nx + (y - hy) * ny + (z - hz) * nz))
      qx = x + nx * lift
      qy = y + ny * lift
      qz = z + nz * lift
      let near = (hx - qx) * (hx - qx) + (hy - qy) * (hy - qy) + (hz - qz) * (hz - qz)
      let next = -1
      for (let k = start[here]; k < start[here + 1]; k += 1) {
        const to = beside[k]
        if (limbs[to] !== 0 && limbs[to] !== limb) continue
        const j = to * 3
        const dx = atBefore[j] * u + at[j] * t - qx
        const dy = atBefore[j + 1] * u + at[j + 1] * t - qy
        const dz = atBefore[j + 2] * u + at[j + 2] * t - qz
        const apart = dx * dx + dy * dy + dz * dz
        if (apart < near) {
          near = apart
          next = to
        }
      }
      if (next < 0) break
      here = next
    }

    /* The surface round there: each point's say falls to nothing two spacings off, past the nearest's own distance. */
    const h = here * 3
    const first = start[here]
    const end = start[here + 1]
    const reach = 2 * this.spacing * scale
    const { say } = this
    let nearest = 0
    let sum = 0
    let px = 0
    let py = 0
    let pz = 0
    let nx = 0
    let ny = 0
    let nz = 0
    let mx = 0
    let my = 0
    let mz = 0
    let rx = 0
    let ry = 0
    let rz = 0
    for (let k = first - 1; k < end; k += 1) {
      // The point itself first.
      const j = k < first ? h : beside[k] * 3
      const jx = atBefore[j] * u + at[j] * t
      const jy = atBefore[j + 1] * u + at[j + 1] * t
      const jz = atBefore[j + 2] * u + at[j + 2] * t
      const apart = Math.sqrt((jx - qx) * (jx - qx) + (jy - qy) * (jy - qy) + (jz - qz) * (jz - qz))
      if (k < first) nearest = apart
      const near = 1 - Math.max(0, apart - nearest) / reach
      if (k >= first) say[k - first] = near
      if (near <= 0) continue
      const w = near * near * near
      sum += w
      px += w * jx
      py += w * jy
      pz += w * jz
      nx += w * (normalBefore[j] * u + normal[j] * t)
      ny += w * (normalBefore[j + 1] * u + normal[j + 1] * t)
      nz += w * (normalBefore[j + 2] * u + normal[j + 2] * t)
      mx += w * (at[j] - atBefore[j])
      my += w * (at[j + 1] - atBefore[j + 1])
      mz += w * (at[j + 2] - atBefore[j + 2])
      rx += w * (normal[j] - normalBefore[j])
      ry += w * (normal[j + 1] - normalBefore[j + 1])
      rz += w * (normal[j + 2] - normalBefore[j + 2])
    }
    px /= sum
    py /= sum
    pz /= sum
    const size = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    nx /= size
    ny /= size
    nz /= size
    let rise = 0
    for (let k = first - 1; k < end; k += 1) {
      const near = k < first ? 1 : say[k - first]
      if (near <= 0) continue
      const j = k < first ? h : beside[k] * 3
      const high =
        ((atBefore[j] * u + at[j] * t - px) * nx + (atBefore[j + 1] * u + at[j + 1] * t - py) * ny + (atBefore[j + 2] * u + at[j + 2] * t - pz) * nz) * near
      if (high > rise) rise = high
    }
    out[o] = px
    out[o + 1] = py
    out[o + 2] = pz
    out[o + 3] = nx
    out[o + 4] = ny
    out[o + 5] = nz
    out[o + 6] = mx / sum
    out[o + 7] = my / sum
    out[o + 8] = mz / sum
    out[o + 9] = rx / size
    out[o + 10] = ry / size
    out[o + 11] = rz / size
    out[o + 12] = rise
    return here
  }

  /**
   * `under` with the points at `at` and `normal` (the end of the frame, or as bound), without what moves: a
   * third of the work, for what is asked of thousands of points.
   */
  underNow(at: Float32Array, normal: Float32Array, from: number, limb: number, least: number, scale: number, x: number, y: number, z: number, most: number, out: Float32Array, o: number): number {
    const { start, beside, limb: limbs, say } = this
    let here = from
    let qx = x
    let qy = y
    let qz = z
    for (let step = 0; ; step += 1) {
      const h = here * 3
      const lift = Math.max(0, least - ((x - at[h]) * normal[h] + (y - at[h + 1]) * normal[h + 1] + (z - at[h + 2]) * normal[h + 2]))
      qx = x + normal[h] * lift
      qy = y + normal[h + 1] * lift
      qz = z + normal[h + 2] * lift
      if (step >= most) break
      let near = (at[h] - qx) * (at[h] - qx) + (at[h + 1] - qy) * (at[h + 1] - qy) + (at[h + 2] - qz) * (at[h + 2] - qz)
      let next = -1
      for (let k = start[here]; k < start[here + 1]; k += 1) {
        const to = beside[k]
        const dx = at[to * 3] - qx
        const dy = at[to * 3 + 1] - qy
        const dz = at[to * 3 + 2] - qz
        const apart = dx * dx + dy * dy + dz * dz
        if (apart < near && (limbs[to] === 0 || limbs[to] === limb)) {
          near = apart
          next = to
        }
      }
      if (next < 0) break
      here = next
    }
    const h = here * 3
    const first = start[here]
    const end = start[here + 1]
    const reach = 2 * this.spacing * scale
    const nearest = Math.sqrt((at[h] - qx) * (at[h] - qx) + (at[h + 1] - qy) * (at[h + 1] - qy) + (at[h + 2] - qz) * (at[h + 2] - qz))
    let sum = 1
    let px = at[h]
    let py = at[h + 1]
    let pz = at[h + 2]
    let nx = normal[h]
    let ny = normal[h + 1]
    let nz = normal[h + 2]
    for (let k = first; k < end; k += 1) {
      const j = beside[k] * 3
      const dx = at[j] - qx
      const dy = at[j + 1] - qy
      const dz = at[j + 2] - qz
      const near = 1 - Math.max(0, Math.sqrt(dx * dx + dy * dy + dz * dz) - nearest) / reach
      say[k - first] = near
      if (near <= 0) continue
      const w = near * near * near
      sum += w
      px += w * at[j]
      py += w * at[j + 1]
      pz += w * at[j + 2]
      nx += w * normal[j]
      ny += w * normal[j + 1]
      nz += w * normal[j + 2]
    }
    px /= sum
    py /= sum
    pz /= sum
    const size = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    nx /= size
    ny /= size
    nz /= size
    let rise = Math.max(0, (at[h] - px) * nx + (at[h + 1] - py) * ny + (at[h + 2] - pz) * nz)
    for (let k = first; k < end; k += 1) {
      const near = say[k - first]
      if (near <= 0) continue
      const j = beside[k] * 3
      const high = ((at[j] - px) * nx + (at[j + 1] - py) * ny + (at[j + 2] - pz) * nz) * near
      if (high > rise) rise = high
    }
    out[o] = px
    out[o + 1] = py
    out[o + 2] = pz
    out[o + 3] = nx
    out[o + 4] = ny
    out[o + 5] = nz
    out[o + 12] = rise
    return here
  }
}

/** How far a place is out of the plane at `o`, off what stands highest round there. */
export function heightOver(plane: Float32Array, o: number, x: number, y: number, z: number): number {
  return (x - plane[o]) * plane[o + 3] + (y - plane[o + 1]) * plane[o + 4] + (z - plane[o + 2]) * plane[o + 5] - plane[o + 12]
}

/** The places a handle keeps on a surface: one for each of the two limbs nearest it. */
export const TIES = 2

/** Where each handle of a garment is over a surface, TIES places each. */
export type SurfaceTies = {
  surface: Surface
  /** The surface point under each handle as it was made, and now: -1 for none. */
  made: Int32Array
  now: Int32Array
  /** The limb each may walk along, with the trunk. */
  limb: Int32Array
  /** How far out of the skin each was made (negative: inside it), in bind space, off what stands highest round there. */
  off: Float32Array
  /** And how high that stood: a handle made lower than it, but over the skin itself, is let be. */
  rise: Float32Array
}

/**
 * WHERE EACH HANDLE WAS MADE OVER THE SURFACE, none further than `within` from it. `points`: the handles as
 * bound. `outside`: 1 for each that is not kept out of the limbs in `arms` (an arm, for a robe).
 *
 * The nearest that FACES the handle, not the nearest: cloth lying on a thin sleeve is as near its inner
 * face, and tied to that one it would belong inside the arm.
 */
export function tieTo(surface: Surface, points: ArrayLike<number>, within: number, outside: Uint8Array | null = null, arms: Uint8Array | null = null): SurfaceTies {
  const count = points.length / 3
  const { rest, restNormal, spacing } = surface
  const made = new Int32Array(count * TIES).fill(-1)
  const limb = new Int32Array(count * TIES)
  const off = new Float32Array(count * TIES)
  const rise = new Float32Array(count * TIES)
  const plane = new Float32Array(PLANE)
  // Looked for near by first, and further off only where nothing was found.
  const steps: number[] = []
  for (const step of [2 * spacing, Math.min(within, 7 * spacing), within]) if (steps.length === 0 || step > steps[steps.length - 1]) steps.push(step)
  const tables = steps.map((step) => new CellTable(rest, surface.count, step))
  let limbs = 1
  for (let j = 0; j < surface.count; j += 1) limbs = Math.max(limbs, surface.limb[j] + 1)
  /** For each limb: the nearest that faces the handle and the nearest of any, and how far (squared). */
  const facing = new Int32Array(limbs)
  const facingApart = new Float64Array(limbs)
  const any = new Int32Array(limbs)
  const anyApart = new Float64Array(limbs)
  for (let i = 0; i < count; i += 1) {
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    facing.fill(-1)
    facingApart.fill(Infinity)
    any.fill(-1)
    anyApart.fill(Infinity)
    for (let t = 0; t < steps.length; t += 1) {
      const table = tables[t]
      const found = table.round(x, y, z, steps[t])
      for (let f = 0; f < found; f += 1) {
        const j = table.found[f]
        const apart = table.apart[f]
        const l = surface.limb[j]
        if (apart >= facingApart[l] && apart >= anyApart[l]) continue
        if (outside && arms && outside[i] && arms[l]) continue
        if (apart < anyApart[l]) {
          anyApart[l] = apart
          any[l] = j
        }
        const out = (x - rest[j * 3]) * restNormal[j * 3] + (y - rest[j * 3 + 1]) * restNormal[j * 3 + 1] + (z - rest[j * 3 + 2]) * restNormal[j * 3 + 2]
        // Straight out of it, more or less: not one it only stands beside.
        if (out <= 0 || out * out < 0.25 * apart || apart >= facingApart[l]) continue
        facingApart[l] = apart
        facing[l] = j
      }
      let known = 0
      for (let l = 1; l < limbs; l += 1) if (facing[l] >= 0) known += 1
      if (known >= TIES) break
    }
    let last = -1
    for (let slot = 0; slot < TIES; slot += 1) {
      let l = -1
      for (let next = 1; next < limbs; next += 1) if (next !== last && any[next] >= 0 && (l < 0 || anyApart[next] < anyApart[l])) l = next
      if (l < 0) {
        // No limb near: the trunk alone.
        if (slot > 0) break
        l = 0
      }
      // The place on the trunk or on the limb, whichever is nearer.
      const f = l > 0 && facingApart[l] < facingApart[0] ? l : 0
      const a = l > 0 && anyApart[l] < anyApart[0] ? l : 0
      let j = facing[f]
      // Skin it lies just inside of, much nearer than any that faces it: there it was made.
      if (any[a] >= 0 && (j < 0 || anyApart[a] * 9 < facingApart[f])) j = any[a]
      if (j >= 0) {
        const o = i * TIES + slot
        made[o] = j
        limb[o] = l
        surface.underNow(rest, restNormal, j, l, 0, 1, x, y, z, 0, plane, 0)
        rise[o] = plane[12]
        off[o] = heightOver(plane, 0, x, y, z)
      }
      if (l === 0) break
      last = l
    }
  }
  return { surface, made, now: made.slice(), limb, off, rise }
}

/**
 * SKIN THAT COMES TO THE CLOTH FROM ELSEWHERE. A walk along the skin follows cloth that slides over it, and
 * stays where it is when a leg folds: the calf that swings up under a robe is a hand's breadth away and
 * half a metre along the skin. So once a frame each handle looks round itself for skin that is nearer at
 * the END of the frame than what it is tied to, and that it was on the outside of at the START.
 *
 * Only skin that is about to touch it and is plainly nearer is taken: between two folds as near as each
 * other a handle stays with the one it knows.
 *
 * After `Surface.pose`, before the frame's steps. `at`: the handles. `base` and `baseBefore`: where the
 * bones carry each, now and the frame before. `scale`: scene units in one of bind space.
 */
export function seekSurface(ties: SurfaceTies, at: Float32Array, base: Float32Array, baseBefore: Float32Array, scale: number): void {
  const { surface, now, limb } = ties
  const { at: end, atBefore: from, normal, normalBefore: facing, table, limb: limbs } = surface
  table.fill(scale)
  const furthest = SEEK * surface.spacing * scale
  const touch = TOUCH * surface.spacing * scale
  for (let o = 0; o < now.length; o += 1) {
    if (now[o] < 0) continue
    const i = ((o - (o % TIES)) / TIES) * 3
    const x = at[i]
    const y = at[i + 1]
    const z = at[i + 2]
    const h = now[o] * 3
    // Under the skin it is tied to: it is on its way out there, and nothing else is asked.
    if ((x - from[h]) * facing[h] + (y - from[h + 1]) * facing[h + 1] + (z - from[h + 2]) * facing[h + 2] < 0) continue
    const ex = x + (base[i] - baseBefore[i])
    const ey = y + (base[i + 1] - baseBefore[i + 1])
    const ez = z + (base[i + 2] - baseBefore[i + 2])
    let best = 0.5 * ((ex - end[h]) * (ex - end[h]) + (ey - end[h + 1]) * (ey - end[h + 1]) + (ez - end[h + 2]) * (ez - end[h + 2]))
    const found = table.round(ex, ey, ez, Math.min(furthest, Math.sqrt(best)))
    for (let f = 0; f < found; f += 1) {
      const j = table.found[f]
      if (table.apart[f] >= best || (limbs[j] !== 0 && limbs[j] !== limb[o])) continue
      const v = j * 3
      if ((ex - end[v]) * normal[v] + (ey - end[v + 1]) * normal[v + 1] + (ez - end[v + 2]) * normal[v + 2] > touch) continue
      const dx = x - from[v]
      const dy = y - from[v + 1]
      const dz = z - from[v + 2]
      const out = dx * facing[v] + dy * facing[v + 1] + dz * facing[v + 2]
      if (out <= 0 || out * out < 0.25 * (dx * dx + dy * dy + dz * dz)) continue
      best = table.apart[f]
      now[o] = j
    }
  }
}

/** How far apart two points of a mesh are. */
export function sideOf(points: ArrayLike<number>, a: number, b: number): number {
  const dx = points[a * 3] - points[b * 3]
  const dy = points[a * 3 + 1] - points[b * 3 + 1]
  const dz = points[a * 3 + 2] - points[b * 3 + 2]
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

/** The lowest corner of a cloud of points. */
export function lowest(points: Float32Array): [number, number, number] {
  const low: [number, number, number] = [Infinity, Infinity, Infinity]
  for (let i = 0; i < points.length; i += 3) for (let k = 0; k < 3; k += 1) low[k] = Math.min(low[k], points[i + k])
  return low
}

/** A mesh's normals worked out from its triangles, for one that has none. */
export function normalsOf(points: Float32Array, index: ArrayLike<number> | null): Float32Array {
  const sum = new Float64Array(points.length)
  const corners = index ? index.length : points.length / 3
  for (let f = 0; f + 2 < corners; f += 3) {
    const a = (index ? index[f] : f) * 3
    const b = (index ? index[f + 1] : f + 1) * 3
    const c = (index ? index[f + 2] : f + 2) * 3
    const ux = points[b] - points[a]
    const uy = points[b + 1] - points[a + 1]
    const uz = points[b + 2] - points[a + 2]
    const vx = points[c] - points[a]
    const vy = points[c + 1] - points[a + 1]
    const vz = points[c + 2] - points[a + 2]
    for (const i of [a, b, c]) {
      sum[i] += uy * vz - uz * vy
      sum[i + 1] += uz * vx - ux * vz
      sum[i + 2] += ux * vy - uy * vx
    }
  }
  const out = new Float32Array(points.length)
  for (let i = 0; i < out.length; i += 3) {
    const size = Math.sqrt(sum[i] * sum[i] + sum[i + 1] * sum[i + 1] + sum[i + 2] * sum[i + 2]) || 1
    for (let k = 0; k < 3; k += 1) out[i + k] = sum[i + k] / size
  }
  return out
}

/** Whether a place is within `reach` of any of the points: by cells of that size, near enough. */
function nearCells(points: Float32Array, reach: number): (x: number, y: number, z: number) => boolean {
  const low = lowest(points)
  const key = (x: number, y: number, z: number) => (x * 8192 + y) * 8192 + z
  const cell = (v: number, axis: number) => Math.floor((v - low[axis]) / reach) + 1
  const cells = new Set<number>()
  const wide = new Set<number>()
  for (let i = 0; i < points.length; i += 3) {
    const cx = cell(points[i], 0)
    const cy = cell(points[i + 1], 1)
    const cz = cell(points[i + 2], 2)
    if (cells.has(key(cx, cy, cz))) continue
    cells.add(key(cx, cy, cz))
    for (let x = cx - 1; x <= cx + 1; x += 1) for (let y = cy - 1; y <= cy + 1; y += 1) for (let z = cz - 1; z <= cz + 1; z += 1) wide.add(key(x, y, z))
  }
  return (x, y, z) => {
    const cx = cell(x, 0)
    const cy = cell(y, 1)
    const cz = cell(z, 2)
    return cx >= 0 && cy >= 0 && cz >= 0 && cx < 8192 && cy < 8192 && cz < 8192 && wide.has(key(cx, cy, cz))
  }
}

/**
 * 1 for each point cloth could come to. The leg inside a boot, the wall inside a body where a part was cut
 * out: looking out from there, straight and to four sides, other skin is met at once. A thigh beside the
 * other one still sees out to the front and the back.
 */
function openToCloth(points: Float32Array, normals: Float32Array, spacing: number): Uint8Array {
  const count = points.length / 3
  const open = new Uint8Array(count).fill(1)
  const table = new CellTable(points, count, spacing)
  const within = 0.75 * spacing
  for (let i = 0; i < count; i += 1) {
    const nx = normals[i * 3]
    const ny = normals[i * 3 + 1]
    const nz = normals[i * 3 + 2]
    // Two ways across the normal.
    let ax = Math.abs(nx) < 0.8 ? 1 : 0
    let ay = 1 - ax
    const along = ax * nx + ay * ny
    ax -= along * nx
    ay -= along * ny
    let az = -along * nz
    const long = Math.sqrt(ax * ax + ay * ay + az * az) || 1
    ax /= long
    ay /= long
    az /= long
    const bx = ny * az - nz * ay
    const by = nz * ax - nx * az
    const bz = nx * ay - ny * ax
    let shut = 0
    for (let way = 0; way < 5; way += 1) {
      const u = way === 1 ? 1 : way === 2 ? -1 : 0
      const v = way === 3 ? 1 : way === 4 ? -1 : 0
      const c = way === 0 ? 1 : 0.64
      const s = way === 0 ? 0 : 0.77
      const dx = c * nx + s * (u * ax + v * bx)
      const dy = c * ny + s * (u * ay + v * by)
      const dz = c * nz + s * (u * az + v * bz)
      let met = false
      for (let step = 2; step * 0.75 <= SHUT_IN && !met; step += 1) {
        const far = step * 0.75 * spacing
        const found = table.round(points[i * 3] + dx * far, points[i * 3 + 1] + dy * far, points[i * 3 + 2] + dz * far, within)
        for (let f = 0; f < found && !met; f += 1) {
          const j = table.found[f] * 3
          met = normals[j] * dx + normals[j + 1] * dy + normals[j + 2] * dz < -0.1
        }
      }
      if (met) shut += 1
      // One way open already: it sees out.
      if (way - shut >= 1) break
    }
    if (shut >= 4) open[i] = 0
  }
  return open
}

/** 1 for each point of the outer face of what lies over `body`: the skin under it faces the same way. `inward`: its normals, turned inside out. */
function outerFace(points: Float32Array, inward: Float32Array, body: Surface): Uint8Array {
  const outer = new Uint8Array(points.length / 3)
  const steps = [3 * body.spacing, 12 * body.spacing]
  const tables = steps.map((step) => new CellTable(body.rest, body.count, step))
  for (let i = 0; i < outer.length; i += 1) {
    let best = Infinity
    let under = -1
    for (let t = 0; t < steps.length && under < 0; t += 1) {
      const found = tables[t].round(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], steps[t])
      for (let f = 0; f < found; f += 1) {
        if (tables[t].apart[f] >= best) continue
        best = tables[t].apart[f]
        under = tables[t].found[f]
      }
    }
    if (under < 0) continue
    const u = under * 3
    if (inward[i * 3] * body.restNormal[u] + inward[i * 3 + 1] * body.restNormal[u + 1] + inward[i * 3 + 2] * body.restNormal[u + 2] < -0.2) outer[i] = 1
  }
  return outer
}
