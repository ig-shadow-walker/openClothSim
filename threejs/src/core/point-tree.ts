const LEAF = 8

/** A k-d tree over points (three numbers each), for the few nearest to a place. */
export class PointTree {
  private readonly points: Float32Array
  private readonly order: Uint32Array
  private readonly from: number[] = []
  private readonly to: number[] = []
  private readonly left: number[] = []
  private readonly right: number[] = []
  private readonly box: number[] = []
  private readonly stack: number[] = []

  /** `use`: the points that may be found; all of them when left out. */
  constructor(points: Float32Array, use?: ArrayLike<number>) {
    this.points = points
    this.order = use ? Uint32Array.from(use) : Uint32Array.from({ length: points.length / 3 }, (_, i) => i)
    if (this.order.length > 0) this.make(0, this.order.length)
  }

  private make(from: number, to: number): number {
    const node = this.from.length
    const { points, order } = this
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (let at = from; at < to; at += 1) {
      for (let axis = 0; axis < 3; axis += 1) {
        const v = points[order[at] * 3 + axis]
        if (v < box[axis]) box[axis] = v
        if (v > box[axis + 3]) box[axis + 3] = v
      }
    }
    this.from.push(from)
    this.to.push(to)
    this.left.push(-1)
    this.right.push(-1)
    this.box.push(...box)
    if (to - from > LEAF) {
      const ex = box[3] - box[0]
      const ey = box[4] - box[1]
      const ez = box[5] - box[2]
      const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2
      const mid = (from + to) >>> 1
      this.split(axis, from, to - 1, mid)
      this.left[node] = this.make(from, mid)
      this.right[node] = this.make(mid, to)
    }
    return node
  }

  /** Reorders `order[l..r]` so that `order[nth]` holds the point that sorts there along `axis`. */
  private split(axis: number, l: number, r: number, nth: number): void {
    const { points, order } = this
    while (r > l) {
      const pivot = points[order[(l + r) >>> 1] * 3 + axis]
      let i = l
      let j = r
      while (i <= j) {
        while (points[order[i] * 3 + axis] < pivot) i += 1
        while (points[order[j] * 3 + axis] > pivot) j -= 1
        if (i <= j) {
          const t = order[i]
          order[i] = order[j]
          order[j] = t
          i += 1
          j -= 1
        }
      }
      if (nth <= j) r = j
      else if (nth >= i) l = i
      else return
    }
  }

  private away(node: number, x: number, y: number, z: number): number {
    const b = node * 6
    const { box } = this
    const dx = Math.max(box[b] - x, 0, x - box[b + 3])
    const dy = Math.max(box[b + 1] - y, 0, y - box[b + 4])
    const dz = Math.max(box[b + 2] - z, 0, z - box[b + 5])
    return dx * dx + dy * dy + dz * dz
  }

  /** The `k` points nearest (x, y, z), nearest first, into `out` and `outSq` (squared distances). Returns how many. */
  nearest(x: number, y: number, z: number, k: number, out: Int32Array, outSq: Float64Array): number {
    if (this.from.length === 0) return 0
    const { points, order, stack } = this
    let found = 0
    stack.length = 0
    stack.push(0)
    while (stack.length > 0) {
      const node = stack.pop()!
      if (found === k && this.away(node, x, y, z) > outSq[k - 1]) continue
      const a = this.left[node]
      if (a >= 0) {
        const b = this.right[node]
        // The nearer child last, so it is searched first.
        if (this.away(a, x, y, z) <= this.away(b, x, y, z)) stack.push(b, a)
        else stack.push(a, b)
        continue
      }
      for (let at = this.from[node]; at < this.to[node]; at += 1) {
        const i = order[at]
        const dx = points[i * 3] - x
        const dy = points[i * 3 + 1] - y
        const dz = points[i * 3 + 2] - z
        const d = dx * dx + dy * dy + dz * dz
        if (found === k && d >= outSq[k - 1]) continue
        let slot = found < k ? found++ : k - 1
        while (slot > 0 && outSq[slot - 1] > d) {
          out[slot] = out[slot - 1]
          outSq[slot] = outSq[slot - 1]
          slot -= 1
        }
        out[slot] = i
        outSq[slot] = d
      }
    }
    return found
  }
}
