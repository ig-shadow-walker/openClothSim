import { CellTable, weld } from './cell-table.ts'
import { sideOf } from './surface.ts'

/**
 * WHAT OF THE BODY LIES OVER A GARMENT: belts and their buckles, pouches, buttons, a cape. The garment is
 * kept UNDER these, where it is kept out of the rest.
 *
 * BOTH WAYS ARE LOOKED: from a point in to its bone's line, and as far out the other way. Skin, and what is
 * worn under a garment, have the garment outside them. What lies over it has it inside, and nothing of it
 * outside. Points with both, or neither, say nothing. Then each PIECE of the mesh (what its triangles join)
 * is as most of its points say, whole: half a belt is not under what the other half is over.
 */

/** Metres: how far in and out a garment is looked for, and how near the line it must be. */
const INWARD = 0.12
const OUTWARD = 0.3
const BESIDE_LINE = 0.009
/** How close the garment's points are taken to be, and the steps of a look along the line. */
const FILLED = 0.009
const LOOK = 0.02
/** About this many points of the body are asked. */
const ASKED = 7000
/** With this share of its votes one way a piece is all that way; between, each point is as those near it (metres). */
const CLEAR_CUT = 0.8
const VOTES_NEAR = 0.05

export type LayerMesh = {
  points: Float32Array
  index: ArrayLike<number> | null
  /** The bone that carries most of each point, and its limb. */
  bone: Int32Array
  limb: Int32Array
}

/**
 * For each of `body`'s meshes, 1 for each point that lies over `garment`; null for one with none. `lines`:
 * each bone's line, six numbers (from its joint to the next one's). `arms`: 1 for each limb that is an arm:
 * a sleeve says nothing of what lies on the hips beside it. `metre`: bind space units in a metre.
 */
export function lyingOver(body: ReadonlyArray<LayerMesh>, garment: LayerMesh, lines: Float32Array, arms: Uint8Array, metre: number): Array<Uint8Array | null> {
  let total = 0
  for (const { points } of body) total += points.length / 3
  if (total === 0) return body.map(() => null)

  /* THE GARMENT as points so close together that no line passes between them, its sleeves apart from the rest. */
  const spacing = FILLED * metre
  const filled: number[] = []
  const of: number[] = []
  fill(garment, spacing, filled, of)
  const every = Float32Array.from(filled)
  const thin = weld(every, 0.6 * spacing)
  const parted: number[][] = [[], []]
  for (let i = 0, kept = 0; i < of.length; i += 1) {
    if (thin.ids[i] !== kept) continue
    kept += 1
    parted[arms[garment.limb[of[i]]] ? 1 : 0].push(every[i * 3], every[i * 3 + 1], every[i * 3 + 2])
  }
  const cloth = parted.map((points) => Float32Array.from(points))
  const step = LOOK * metre
  const tables = cloth.map((points) => new CellTable(points, points.length / 3, step))
  const wide = BESIDE_LINE * metre

  /** The nearest cloth along a line from a place, as far as `most`. */
  const look = (arm: number, x: number, y: number, z: number, dx: number, dy: number, dz: number, most: number): number => {
    const points = cloth[arm]
    const table = tables[arm]
    let nearest = Infinity
    for (let k = 0; k * step <= most && nearest === Infinity; k += 1) {
      const s = k * step
      const found = table.round(x + dx * s, y + dy * s, z + dz * s, step)
      for (let f = 0; f < found; f += 1) {
        const j = table.found[f] * 3
        const gx = points[j] - x
        const gy = points[j + 1] - y
        const gz = points[j + 2] - z
        const along = gx * dx + gy * dy + gz * dz
        if (along <= 0 || along >= nearest || gx * gx + gy * gy + gz * gz - along * along > wide * wide) continue
        nearest = along
      }
    }
    return nearest
  }

  /** What a point says: 1 over, -1 under, 0 nothing. */
  const ask = (mesh: LayerMesh, i: number): number => {
    const x = mesh.points[i * 3]
    const y = mesh.points[i * 3 + 1]
    const z = mesh.points[i * 3 + 2]
    const b = mesh.bone[i] * 6
    const ex = lines[b + 3] - lines[b]
    const ey = lines[b + 4] - lines[b + 1]
    const ez = lines[b + 5] - lines[b + 2]
    const long = ex * ex + ey * ey + ez * ez
    const t = long > 1e-18 ? Math.min(1, Math.max(0, ((x - lines[b]) * ex + (y - lines[b + 1]) * ey + (z - lines[b + 2]) * ez) / long)) : 0
    let dx = lines[b] + ex * t - x
    let dy = lines[b + 1] + ey * t - y
    let dz = lines[b + 2] + ez * t - z
    const far = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (far < 0.01 * metre) return 0
    dx /= far
    dy /= far
    dz /= far
    const arm = arms[mesh.limb[i]] ? 1 : 0
    const outward = look(arm, x, y, z, -dx, -dy, -dz, OUTWARD * metre)
    const inward = look(arm, x, y, z, dx, dy, dz, Math.min(far, INWARD * metre))
    if (inward < Infinity && outward < Infinity) {
      // Cloth on both sides: only right against it, and then whichever is plainly nearer.
      if (Math.min(inward, outward) > 0.02 * metre) return 0
      return inward * 3 < outward ? 1 : outward * 3 < inward ? -1 : 0
    }
    return inward < Infinity ? 1 : outward < Infinity ? -1 : 0
  }

  return body.map((mesh) => {
    const count = mesh.points.length / 3
    /* ITS PIECES: the points its triangles join. */
    const { ids, count: welded } = weld(mesh.points, 1e-4 * metre)
    const root = new Int32Array(welded)
    for (let i = 0; i < welded; i += 1) root[i] = i
    const top = (from: number): number => {
      let i = from
      while (root[i] !== i) {
        root[i] = root[root[i]]
        i = root[i]
      }
      return i
    }
    const corners = mesh.index ? mesh.index.length : count
    for (let f = 0; f + 2 < corners; f += 3) {
      const a = top(ids[mesh.index ? mesh.index[f] : f])
      for (let k = 1; k < 3; k += 1) root[top(ids[mesh.index ? mesh.index[f + k] : f + k])] = a
    }
    const size = new Int32Array(welded)
    const piece = new Int32Array(count)
    for (let i = 0; i < count; i += 1) {
      piece[i] = top(ids[i])
      size[piece[i]] += 1
    }

    /* A few points of each piece are asked: more of a large one, and enough of a small one. */
    const met = new Int32Array(welded)
    const yes = new Int32Array(welded)
    const no = new Int32Array(welded)
    const asked: number[] = []
    const said: number[] = []
    const ofPiece: number[] = []
    for (let i = 0; i < count; i += 1) {
      const p = piece[i]
      const each = Math.max(1, Math.floor(size[p] / Math.max(16, (ASKED * size[p]) / total)))
      met[p] += 1
      if (met[p] % each !== 0) continue
      const vote = ask(mesh, i)
      if (vote === 0) continue
      if (vote > 0) yes[p] += 1
      else no[p] += 1
      asked.push(mesh.points[i * 3], mesh.points[i * 3 + 1], mesh.points[i * 3 + 2])
      said.push(vote)
      ofPiece.push(p)
    }

    const near = VOTES_NEAR * metre
    const votes = new CellTable(Float32Array.from(asked), said.length, near)
    const out = new Uint8Array(count)
    let any = false
    for (let i = 0; i < count; i += 1) {
      const p = piece[i]
      const all = yes[p] + no[p]
      if (yes[p] === 0) continue
      if (yes[p] >= CLEAR_CUT * all) out[i] = 1
      else if (no[p] < CLEAR_CUT * all) {
        // One piece of both: a body made in one with its belt. Each point as those of the piece near it said.
        let sum = 0
        const found = votes.round(mesh.points[i * 3], mesh.points[i * 3 + 1], mesh.points[i * 3 + 2], near)
        for (let f = 0; f < found; f += 1) if (ofPiece[votes.found[f]] === p) sum += said[votes.found[f]] * (1 - Math.sqrt(votes.apart[f]) / near)
        if (sum > 0) out[i] = 1
      }
      if (out[i]) any = true
    }
    return any ? out : null
  })
}

/** A mesh's points, and more inside each triangle with a side longer than `spacing`. `of`: the point of the mesh nearest each. */
function fill(mesh: LayerMesh, spacing: number, at: number[], of: number[]): void {
  const { points, index } = mesh
  const total = points.length / 3
  for (let i = 0; i < total; i += 1) {
    at.push(points[i * 3], points[i * 3 + 1], points[i * 3 + 2])
    of.push(i)
  }
  const corners = index ? index.length : total
  for (let f = 0; f + 2 < corners && of.length < total + 400000; f += 3) {
    const a = index ? index[f] : f
    const b = index ? index[f + 1] : f + 1
    const c = index ? index[f + 2] : f + 2
    const longest = Math.max(sideOf(points, a, b), sideOf(points, b, c), sideOf(points, a, c))
    const steps = Math.min(64, Math.ceil(longest / spacing))
    for (let i = 0; steps > 1 && i <= steps; i += 1) {
      for (let j = 0; j <= steps - i; j += 1) {
        const k = steps - i - j
        if (i === steps || j === steps || k === steps) continue
        const u = i / steps
        const v = j / steps
        const w = k / steps
        for (let r = 0; r < 3; r += 1) at.push(points[a * 3 + r] * u + points[b * 3 + r] * v + points[c * 3 + r] * w)
        of.push(u >= v && u >= w ? a : v >= w ? b : c)
      }
    }
  }
}
