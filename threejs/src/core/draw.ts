import type { Numbers } from './matrix.ts'
import { type ClothRig } from './rig.ts'

/**
 * DRAWING A GARMENT FROM ITS HANDLES. Each point is tied to the TRIANGLES of handles under it (where in
 * the triangle it lies and how far off it) and put back there each frame, as Unreal's Chaos Cloth draws
 * a render mesh from a simulation mesh. Skinned to its nearest handles instead, cloth creases wherever
 * two neighbours' guessed turns differ, and the handles show as dents.
 *
 * A point takes up to three triangles, blended by how near. One with no triangle near (a strap the net
 * is only a line along) follows its handles' own turns.
 */

/** Triangles a point is drawn from, at most. */
const TRIANGLES = 3

/** A triangle with a corner sharper than this (degrees) is not used: it turns too much. */
const SHARPEST = 18

/** A triangle is near a point within this many spacings of its edge. */
const NEAR_WITHIN = 0.75

export type SmoothDraw = {

  /** The drawn points and normals, written by `update`. */
  position: Float32Array
  normal: Float32Array | null

  /** The same in the scene, before they are taken to the space to draw in. */
  scene: Float32Array
  sceneNormal: Float32Array | null

  /** How many points are tied to triangles. */
  tied: number

  /**
   * Writes every point. `at`: each handle now. `handles`: each handle's rest-to-scene matrix. `into`: scene to
   * the space to draw in. `settle`: given every point in the scene first, to move the ones it must (`cover.ts`).
   */
  update: (at: ArrayLike<number>, handles: ArrayLike<number>, into: Numbers, settle?: ((scene: Float32Array) => void) | null) => void
}

/** Triangles of the net: three handles each joined to the other two, well shaped. */
export function netTriangles(rig: ClothRig): Uint32Array {
  const linked: Array<Set<number>> = Array.from({ length: rig.count }, () => new Set())
  for (let e = 0; e < rig.edges.length; e += 2) {
    linked[rig.edges[e]].add(rig.edges[e + 1])
    linked[rig.edges[e + 1]].add(rig.edges[e])
  }
  const r = rig.rest
  const cosSharpest = Math.cos((SHARPEST * Math.PI) / 180)
  const corner = (a: number, b: number, c: number) => {
    const ux = r[b * 3] - r[a * 3]
    const uy = r[b * 3 + 1] - r[a * 3 + 1]
    const uz = r[b * 3 + 2] - r[a * 3 + 2]
    const vx = r[c * 3] - r[a * 3]
    const vy = r[c * 3 + 1] - r[a * 3 + 1]
    const vz = r[c * 3 + 2] - r[a * 3 + 2]
    const lu = Math.sqrt(ux * ux + uy * uy + uz * uz)
    const lv = Math.sqrt(vx * vx + vy * vy + vz * vz)
    return lu > 1e-12 && lv > 1e-12 ? (ux * vx + uy * vy + uz * vz) / (lu * lv) : 1
  }
  const out: Array<number> = []
  for (let a = 0; a < rig.count; a += 1) {
    for (const b of linked[a]) {
      if (b <= a) continue
      for (const c of linked[b]) {
        if (c <= b || !linked[a].has(c)) continue
        if (corner(a, b, c) > cosSharpest || corner(b, c, a) > cosSharpest || corner(c, a, b) > cosSharpest) continue
        out.push(a, b, c)
      }
    }
  }
  return Uint32Array.from(out)
}

export function createSmoothDraw(rig: ClothRig, points: Float32Array, normals: Float32Array | null): SmoothDraw | null {
  const triangles = netTriangles(rig)
  const triCount = triangles.length / 3
  if (triCount === 0) return null
  const total = points.length / 3
  const r = rig.rest

  /* EACH TRIANGLE AT REST: its frame and its size. */
  const restFrame = new Float64Array(triCount * 9)
  const restSize = new Float64Array(triCount)
  const byHandle: Array<Array<number>> = Array.from({ length: rig.count }, () => [])
  for (let t = 0; t < triCount; t += 1) {
    const a = triangles[t * 3]
    const b = triangles[t * 3 + 1]
    const c = triangles[t * 3 + 2]
    const frame = frameOf(r[a * 3], r[a * 3 + 1], r[a * 3 + 2], r[b * 3], r[b * 3 + 1], r[b * 3 + 2], r[c * 3], r[c * 3 + 1], r[c * 3 + 2])
    for (let k = 0; k < 9; k += 1) restFrame[t * 9 + k] = frame[k]
    restSize[t] = frame[9]
    byHandle[a].push(t)
    byHandle[b].push(t)
    byHandle[c].push(t)
  }

  /* EACH POINT ON ITS TRIANGLES: where in each, how far off it, and its share. */
  const slots = new Int32Array(total * TRIANGLES).fill(-1)
  const across = new Float32Array(total * TRIANGLES * 3)
  const shares = new Float32Array(total * TRIANGLES)
  const restNormal = normals ? new Float32Array(total * 3) : null
  const near = NEAR_WITHIN * rig.spacing
  /* Scores this close are the same one, but for rounding. */
  const alike = 1e-6 * rig.spacing
  let tied = 0
  const seen = new Set<number>()
  const best: Array<[number, number, number, number, number]> = []
  for (let i = 0; i < total; i += 1) {
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    seen.clear()
    best.length = 0
    const handles = [rig.own[i]]
    for (let k = i * 4; k < i * 4 + 4; k += 1) if (rig.weights[k] > 0) handles.push(rig.near[k])
    for (const h of handles) {
      for (const t of byHandle[h] ?? []) {
        if (seen.has(t)) continue
        seen.add(t)
        const a = triangles[t * 3]
        const b = triangles[t * 3 + 1]
        const c = triangles[t * 3 + 2]
        const placed = placeOn(x, y, z, r, a, b, c)
        if (!placed) continue
        const [u, v, off, outside] = placed
        if (outside > near) continue
        const score = outside + Math.abs(off) * 0.35
        // Kept in order, best first; of two alike (a point that is a triangle's corner touches many), the one found first.
        let at = best.length
        while (at > 0 && best[at - 1][4] > score + alike) at -= 1
        best.splice(at, 0, [t, u, v, off, score])
      }
    }
    if (best.length === 0) continue
    let sum = 0
    const kept = Math.min(TRIANGLES, best.length)
    for (let k = 0; k < kept; k += 1) {
      const [t, u, v, off, score] = best[k]
      const share = 1 / (score + 0.25 * rig.spacing) ** 2
      slots[i * TRIANGLES + k] = t
      across[(i * TRIANGLES + k) * 3] = u
      across[(i * TRIANGLES + k) * 3 + 1] = v
      across[(i * TRIANGLES + k) * 3 + 2] = off / restSize[t]
      shares[i * TRIANGLES + k] = share
      sum += share
    }
    for (let k = 0; k < kept; k += 1) shares[i * TRIANGLES + k] /= sum
    tied += 1
  }
  if (restNormal && normals) restNormal.set(normals)

  /* EACH FRAME: each triangle's corner, sides, normal (as long as it has grown) and turn from rest. */
  const corner = new Float64Array(triCount * 3)
  const sides = new Float64Array(triCount * 6)
  const lift = new Float64Array(triCount * 3)
  const turn = new Float64Array(triCount * 9)
  const position = new Float32Array(total * 3)
  const normal = normals ? new Float32Array(total * 3) : null
  const scene = new Float32Array(total * 3)
  const sceneNormal = normals ? new Float32Array(total * 3) : null

  const update: SmoothDraw['update'] = (at, handleMatrices, into, settle) => {
    const px = (n: number) => at[n * 3]
    const py = (n: number) => at[n * 3 + 1]
    const pz = (n: number) => at[n * 3 + 2]
    for (let t = 0; t < triCount; t += 1) {
      const a = triangles[t * 3]
      const b = triangles[t * 3 + 1]
      const c = triangles[t * 3 + 2]
      const ax = px(a)
      const ay = py(a)
      const az = pz(a)
      const bx = px(b)
      const by = py(b)
      const bz = pz(b)
      const cx = px(c)
      const cy = py(c)
      const cz = pz(c)
      corner[t * 3] = ax
      corner[t * 3 + 1] = ay
      corner[t * 3 + 2] = az
      sides[t * 6] = bx - ax
      sides[t * 6 + 1] = by - ay
      sides[t * 6 + 2] = bz - az
      sides[t * 6 + 3] = cx - ax
      sides[t * 6 + 4] = cy - ay
      sides[t * 6 + 5] = cz - az
      const frame = frameOf(ax, ay, az, bx, by, bz, cx, cy, cz)
      lift[t * 3] = frame[6] * frame[9]
      lift[t * 3 + 1] = frame[7] * frame[9]
      lift[t * 3 + 2] = frame[8] * frame[9]
      if (normal) {
        const q = t * 9
        for (let row = 0; row < 3; row += 1) {
          for (let col = 0; col < 3; col += 1) {
            turn[q + col * 3 + row] =
              frame[row] * restFrame[q + col] + frame[3 + row] * restFrame[q + 3 + col] + frame[6 + row] * restFrame[q + 6 + col]
          }
        }
      }
    }
    for (let i = 0; i < total; i += 1) {
      let x = 0
      let y = 0
      let z = 0
      let nx = 0
      let ny = 0
      let nz = 0
      if (slots[i * TRIANGLES] < 0) {
        const sx = points[i * 3]
        const sy = points[i * 3 + 1]
        const sz = points[i * 3 + 2]
        for (let k = i * 4; k < i * 4 + 4; k += 1) {
          const w = rig.weights[k]
          if (w <= 0) continue
          const o = rig.near[k] * 16
          x += w * (handleMatrices[o] * sx + handleMatrices[o + 4] * sy + handleMatrices[o + 8] * sz + handleMatrices[o + 12])
          y += w * (handleMatrices[o + 1] * sx + handleMatrices[o + 5] * sy + handleMatrices[o + 9] * sz + handleMatrices[o + 13])
          z += w * (handleMatrices[o + 2] * sx + handleMatrices[o + 6] * sy + handleMatrices[o + 10] * sz + handleMatrices[o + 14])
          if (normal && restNormal) {
            const rx = restNormal[i * 3]
            const ry = restNormal[i * 3 + 1]
            const rz = restNormal[i * 3 + 2]
            nx += w * (handleMatrices[o] * rx + handleMatrices[o + 4] * ry + handleMatrices[o + 8] * rz)
            ny += w * (handleMatrices[o + 1] * rx + handleMatrices[o + 5] * ry + handleMatrices[o + 9] * rz)
            nz += w * (handleMatrices[o + 2] * rx + handleMatrices[o + 6] * ry + handleMatrices[o + 10] * rz)
          }
        }
      } else {
        for (let k = 0; k < TRIANGLES; k += 1) {
          const slot = i * TRIANGLES + k
          const t = slots[slot]
          if (t < 0) break
          const w = shares[slot]
          const u = across[slot * 3]
          const v = across[slot * 3 + 1]
          const off = across[slot * 3 + 2]
          x += w * (corner[t * 3] + u * sides[t * 6] + v * sides[t * 6 + 3] + off * lift[t * 3])
          y += w * (corner[t * 3 + 1] + u * sides[t * 6 + 1] + v * sides[t * 6 + 4] + off * lift[t * 3 + 1])
          z += w * (corner[t * 3 + 2] + u * sides[t * 6 + 2] + v * sides[t * 6 + 5] + off * lift[t * 3 + 2])
          if (normal && restNormal) {
            const q = t * 9
            const rx = restNormal[i * 3]
            const ry = restNormal[i * 3 + 1]
            const rz = restNormal[i * 3 + 2]
            nx += w * (turn[q] * rx + turn[q + 3] * ry + turn[q + 6] * rz)
            ny += w * (turn[q + 1] * rx + turn[q + 4] * ry + turn[q + 7] * rz)
            nz += w * (turn[q + 2] * rx + turn[q + 5] * ry + turn[q + 8] * rz)
          }
        }
      }
      scene[i * 3] = x
      scene[i * 3 + 1] = y
      scene[i * 3 + 2] = z
      if (sceneNormal) {
        sceneNormal[i * 3] = nx
        sceneNormal[i * 3 + 1] = ny
        sceneNormal[i * 3 + 2] = nz
      }
    }
    settle?.(scene)
    carryInto(into, scene, sceneNormal, position, normal)
  }

  return { position, normal, scene, sceneNormal, tied, update }
}

/** Points and normals taken from the scene into another space. */
export function carryInto(e: Numbers, scene: Float32Array, sceneNormal: Float32Array | null, position: Float32Array, normal: Float32Array | null): void {
  for (let i = 0; i < scene.length; i += 3) {
    const x = scene[i]
    const y = scene[i + 1]
    const z = scene[i + 2]
    position[i] = e[0] * x + e[4] * y + e[8] * z + e[12]
    position[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
    position[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
    if (!normal || !sceneNormal) continue
    const nx = sceneNormal[i]
    const ny = sceneNormal[i + 1]
    const nz = sceneNormal[i + 2]
    const ox = e[0] * nx + e[4] * ny + e[8] * nz
    const oy = e[1] * nx + e[5] * ny + e[9] * nz
    const oz = e[2] * nx + e[6] * ny + e[10] * nz
    const size = Math.sqrt(ox * ox + oy * oy + oz * oz) || 1
    normal[i] = ox / size
    normal[i + 1] = oy / size
    normal[i + 2] = oz / size
  }
}

/** A triangle's frame (first side, across, normal: three columns), and as a tenth number its size, the root of twice its area. */
function frameOf(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): Float64Array {
  const ux = bx - ax
  const uy = by - ay
  const uz = bz - az
  const vx = cx - ax
  const vy = cy - ay
  const vz = cz - az
  let nx = uy * vz - uz * vy
  let ny = uz * vx - ux * vz
  let nz = ux * vy - uy * vx
  const twice = Math.sqrt(nx * nx + ny * ny + nz * nz)
  const out = frame
  if (twice < 1e-20) {
    out.fill(0)
    out[0] = 1
    out[4] = 1
    out[8] = 1
    return out
  }
  nx /= twice
  ny /= twice
  nz /= twice
  const lu = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1
  const tx = ux / lu
  const ty = uy / lu
  const tz = uz / lu
  out[0] = tx
  out[1] = ty
  out[2] = tz
  out[3] = ny * tz - nz * ty
  out[4] = nz * tx - nx * tz
  out[5] = nx * ty - ny * tx
  out[6] = nx
  out[7] = ny
  out[8] = nz
  out[9] = Math.sqrt(twice)
  return out
}
const frame = new Float64Array(10)

/** Where a point lies on triangle a b c: two coordinates along its sides from a, how far off its face, how far outside its edge. Null for a triangle with no area. */
function placeOn(x: number, y: number, z: number, rest: Float32Array, a: number, b: number, c: number): [number, number, number, number] | null {
  const ax = rest[a * 3]
  const ay = rest[a * 3 + 1]
  const az = rest[a * 3 + 2]
  const ux = rest[b * 3] - ax
  const uy = rest[b * 3 + 1] - ay
  const uz = rest[b * 3 + 2] - az
  const vx = rest[c * 3] - ax
  const vy = rest[c * 3 + 1] - ay
  const vz = rest[c * 3 + 2] - az
  let nx = uy * vz - uz * vy
  let ny = uz * vx - ux * vz
  let nz = ux * vy - uy * vx
  const twice = Math.sqrt(nx * nx + ny * ny + nz * nz)
  if (twice < 1e-20) return null
  nx /= twice
  ny /= twice
  nz /= twice
  const px = x - ax
  const py = y - ay
  const pz = z - az
  const off = px * nx + py * ny + pz * nz
  const qx = px - off * nx
  const qy = py - off * ny
  const qz = pz - off * nz
  const uu = ux * ux + uy * uy + uz * uz
  const uv = ux * vx + uy * vy + uz * vz
  const vv = vx * vx + vy * vy + vz * vz
  const qu = qx * ux + qy * uy + qz * uz
  const qv = qx * vx + qy * vy + qz * vz
  const det = uu * vv - uv * uv
  if (Math.abs(det) < 1e-30) return null
  const u = (vv * qu - uv * qv) / det
  const v = (uu * qv - uv * qu) / det
  const w = 1 - u - v
  const outside = Math.max(0, -u, -v, -w) * Math.sqrt(twice)
  return [u, v, off, outside]
}
