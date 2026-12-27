import { cellHash } from './cell-table.ts'

/**
 * THE TWO FACES OF THICK CLOTH. A garment made as a shell has a lining some millimetres inside it, with points
 * of its own. Moved each by itself, the lining would come out through the cloth, so the last pass moves the
 * two together (`cover.ts`), and here is which goes with which: for each point, the triangle of the other
 * face straight behind it. Cloth that is one sheet has none of these.
 */

/** Two faces no further apart than this (metres) are the two sides of one cloth, and how nearly they must face away from each other. */
const THICK = 0.025
const FACING = 0.3
/** So much past a triangle's side is still in it (shares): a lining is often made point behind point, and no line may pass between two. */
const LOOSE = 1e-4

/**
 * For each point with the cloth's other face behind it (`backed`): the three corners of the triangle there
 * (`behind`), and how much of each (`share`). `points`: one for each place. `ids`: which of them each corner
 * of the mesh is. `metre`: their units in a metre.
 */
export function facesOf(points: Float32Array, ids: Int32Array, index: ArrayLike<number> | null, metre: number): { backed: Int32Array; behind: Int32Array; share: Float32Array } {
  const thick = THICK * metre
  const total = points.length / 3
  const corners = index ? index.length : ids.length
  const count = Math.floor(corners / 3)
  const tri = new Int32Array(count * 3)
  const facing = new Float64Array(count * 3)
  const normal = new Float64Array(total * 3)
  for (let f = 0; f < count; f += 1) {
    for (let k = 0; k < 3; k += 1) tri[f * 3 + k] = ids[index ? index[f * 3 + k] : f * 3 + k]
    const a = tri[f * 3] * 3
    const b = tri[f * 3 + 1] * 3
    const c = tri[f * 3 + 2] * 3
    const ux = points[b] - points[a]
    const uy = points[b + 1] - points[a + 1]
    const uz = points[b + 2] - points[a + 2]
    const vx = points[c] - points[a]
    const vy = points[c + 1] - points[a + 1]
    const vz = points[c + 2] - points[a + 2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    facing[f * 3] = nx
    facing[f * 3 + 1] = ny
    facing[f * 3 + 2] = nz
    for (let k = 0; k < 3; k += 1) {
      const w = tri[f * 3 + k] * 3
      normal[w] += nx
      normal[w + 1] += ny
      normal[w + 2] += nz
    }
  }

  /* THE TRIANGLES BY THE CELLS THEY REACH INTO, a cell as wide as most of them. */
  const low = (f: number, k: number) => Math.min(points[tri[f * 3] * 3 + k], points[tri[f * 3 + 1] * 3 + k], points[tri[f * 3 + 2] * 3 + k])
  const high = (f: number, k: number) => Math.max(points[tri[f * 3] * 3 + k], points[tri[f * 3 + 1] * 3 + k], points[tri[f * 3 + 2] * 3 + k])
  let widths = 0
  for (let f = 0; f < count; f += 1) widths += Math.max(high(f, 0) - low(f, 0), high(f, 1) - low(f, 1), high(f, 2) - low(f, 2))
  const cell = Math.max(thick, widths / Math.max(1, count))
  let size = 64
  while (size < count * 2) size *= 2
  const head = new Int32Array(size).fill(-1)
  const next: number[] = []
  const held: number[] = []
  for (let f = 0; f < count; f += 1) {
    const x1 = Math.floor(high(f, 0) / cell)
    const y1 = Math.floor(high(f, 1) / cell)
    const z1 = Math.floor(high(f, 2) / cell)
    for (let x = Math.floor(low(f, 0) / cell); x <= x1; x += 1) {
      for (let y = Math.floor(low(f, 1) / cell); y <= y1; y += 1) {
        for (let z = Math.floor(low(f, 2) / cell); z <= z1; z += 1) {
          const slot = cellHash(x, y, z) & (size - 1)
          next.push(head[slot])
          head[slot] = held.length
          held.push(f)
        }
      }
    }
  }

  /** The nearest face behind point i, `way` along its normal: the triangle, and the shares of its second and third corner. -1: none. */
  let u = 0
  let v = 0
  const look = (i: number, way: number): number => {
    const long = Math.sqrt(normal[i * 3] * normal[i * 3] + normal[i * 3 + 1] * normal[i * 3 + 1] + normal[i * 3 + 2] * normal[i * 3 + 2])
    if (long === 0) return -1
    const dx = (normal[i * 3] / long) * way
    const dy = (normal[i * 3 + 1] / long) * way
    const dz = (normal[i * 3 + 2] / long) * way
    const x = points[i * 3]
    const y = points[i * 3 + 1]
    const z = points[i * 3 + 2]
    let nearest = thick
    let found = -1
    const x1 = Math.floor(Math.max(x, x + dx * thick) / cell)
    const y1 = Math.floor(Math.max(y, y + dy * thick) / cell)
    const z1 = Math.floor(Math.max(z, z + dz * thick) / cell)
    for (let cx = Math.floor(Math.min(x, x + dx * thick) / cell); cx <= x1; cx += 1) {
      for (let cy = Math.floor(Math.min(y, y + dy * thick) / cell); cy <= y1; cy += 1) {
        for (let cz = Math.floor(Math.min(z, z + dz * thick) / cell); cz <= z1; cz += 1) {
          for (let e = head[cellHash(cx, cy, cz) & (size - 1)]; e >= 0; e = next[e]) {
            const f = held[e]
            if (tri[f * 3] === i || tri[f * 3 + 1] === i || tri[f * 3 + 2] === i) continue
            const nx = facing[f * 3]
            const ny = facing[f * 3 + 1]
            const nz = facing[f * 3 + 2]
            const whole = nx * nx + ny * ny + nz * nz
            const all = nx * dx + ny * dy + nz * dz
            // Come out of, not into: it is the far side of the same cloth.
            if (all * -way <= FACING * Math.sqrt(whole)) continue
            const a = tri[f * 3] * 3
            const b = tri[f * 3 + 1] * 3
            const c = tri[f * 3 + 2] * 3
            const ax = points[a] - x
            const ay = points[a + 1] - y
            const az = points[a + 2] - z
            const far = (ax * nx + ay * ny + az * nz) / all
            if (far <= 0 || far > nearest || (far === nearest && f > found)) continue
            // Where it goes through.
            const px = dx * far - ax
            const py = dy * far - ay
            const pz = dz * far - az
            const ex = points[b] - points[a]
            const ey = points[b + 1] - points[a + 1]
            const ez = points[b + 2] - points[a + 2]
            const gx = points[c] - points[a]
            const gy = points[c + 1] - points[a + 1]
            const gz = points[c + 2] - points[a + 2]
            const second = ((py * gz - pz * gy) * nx + (pz * gx - px * gz) * ny + (px * gy - py * gx) * nz) / whole
            const third = ((ey * pz - ez * py) * nx + (ez * px - ex * pz) * ny + (ex * py - ey * px) * nz) / whole
            if (second < -LOOSE || third < -LOOSE || second + third > 1 + LOOSE) continue
            nearest = far
            found = f
            u = second
            v = third
          }
        }
      }
    }
    return found
  }

  // Which way in is, by where a few hundred of the points find one: a mesh may be wound either way.
  const each = Math.max(1, Math.floor(total / 500))
  let against = 0
  for (let i = 0; i < total; i += each) against += (look(i, -1) >= 0 ? 1 : 0) - (look(i, 1) >= 0 ? 1 : 0)
  const way = against >= 0 ? -1 : 1

  const backed: number[] = []
  const behind: number[] = []
  const share: number[] = []
  for (let i = 0; i < total; i += 1) {
    const f = look(i, way)
    if (f < 0) continue
    backed.push(i)
    behind.push(tri[f * 3], tri[f * 3 + 1], tri[f * 3 + 2])
    share.push(1 - u - v, u, v)
  }
  return { backed: Int32Array.from(backed), behind: Int32Array.from(behind), share: Float32Array.from(share) }
}
