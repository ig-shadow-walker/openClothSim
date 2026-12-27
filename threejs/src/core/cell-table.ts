/** Points in a table by the cell they are in, for finding the ones round a place. */
export class CellTable {
  /** What `round` found: the points, and how far off each is (squared). */
  readonly found: Int32Array
  readonly apart: Float64Array
  private readonly points: Float32Array
  private readonly count: number
  private readonly cell: number
  private readonly head: Int32Array
  private readonly next: Int32Array
  private readonly mask: number
  private wide = 1

  /** `points`: three numbers each. `cell`: how wide a cell is, the furthest `round` can look. */
  constructor(points: Float32Array, count: number, cell: number) {
    let size = 64
    while (size < count * 2) size *= 2
    this.points = points
    this.count = count
    this.cell = cell
    this.head = new Int32Array(size)
    this.next = new Int32Array(count)
    this.mask = size - 1
    this.found = new Int32Array(count)
    this.apart = new Float64Array(count)
    this.fill(1)
  }

  private slot(x: number, y: number, z: number): number {
    return cellHash(x, y, z) & this.mask
  }

  /** Reads the points again, where they are now. `scale`: how much larger the cells are than they were made. */
  fill(scale: number): void {
    const { points: p, head, next } = this
    const wide = this.cell * scale
    this.wide = wide
    head.fill(-1)
    for (let i = 0; i < this.count; i += 1) {
      const s = this.slot(Math.floor(p[i * 3] / wide), Math.floor(p[i * 3 + 1] / wide), Math.floor(p[i * 3 + 2] / wide))
      next[i] = head[s]
      head[s] = i
    }
  }

  /** Finds every point within `within` (a cell at most) of a place. Returns how many. */
  round(x: number, y: number, z: number, within: number): number {
    const { points: p, wide, found, apart } = this
    const most = within * within
    const x1 = Math.floor((x + within) / wide)
    const y1 = Math.floor((y + within) / wide)
    const z1 = Math.floor((z + within) / wide)
    let count = 0
    for (let cx = Math.floor((x - within) / wide); cx <= x1; cx += 1) {
      for (let cy = Math.floor((y - within) / wide); cy <= y1; cy += 1) {
        for (let cz = Math.floor((z - within) / wide); cz <= z1; cz += 1) {
          for (let i = this.head[this.slot(cx, cy, cz)]; i >= 0; i = this.next[i]) {
            const px = p[i * 3]
            const py = p[i * 3 + 1]
            const pz = p[i * 3 + 2]
            // Two cells may share a slot: a point is answered for its own.
            if (Math.floor(px / wide) !== cx || Math.floor(py / wide) !== cy || Math.floor(pz / wide) !== cz) continue
            const dx = px - x
            const dy = py - y
            const dz = pz - z
            const far = dx * dx + dy * dy + dz * dz
            if (far > most) continue
            found[count] = i
            apart[count] = far
            count += 1
          }
        }
      }
    }
    return count
  }
}

/** A number for a cell, to find it in a table by. */
export function cellHash(x: number, y: number, z: number): number {
  return Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)
}

/**
 * Which points of a mesh are one point: a UV seam splits a corner into several. `ids[i]` is point i's
 * place, numbered in the order they are first met. `within`: how near counts as the same.
 */
export function weld(points: Float32Array, within: number): { ids: Int32Array; count: number } {
  const total = points.length / 3
  const ids = new Int32Array(total)
  let size = 16
  while (size < total * 2) size *= 2
  const table = new Int32Array(size).fill(-1)
  const near = (v: number) => Math.floor(v / within + 0.5)
  let count = 0
  for (let i = 0; i < total; i += 1) {
    const x = near(points[i * 3])
    const y = near(points[i * 3 + 1])
    const z = near(points[i * 3 + 2])
    let slot = cellHash(x, y, z) & (size - 1)
    for (;;) {
      const first = table[slot]
      if (first < 0) {
        table[slot] = i
        ids[i] = count
        count += 1
        break
      }
      if (near(points[first * 3]) === x && near(points[first * 3 + 1]) === y && near(points[first * 3 + 2]) === z) {
        ids[i] = ids[first]
        break
      }
      slot = (slot + 1) & (size - 1)
    }
  }
  return { ids, count }
}
