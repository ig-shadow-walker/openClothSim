import type { BoneSet } from './bones.ts'
import { PointTree } from './point-tree.ts'
import { solidFromPoints, solidWith, type BoneSolid } from './solids.ts'

/** Skinned points in a `BoneSet`'s bind space: three numbers, four bones and four shares each. */
export type Skin = {
  points: Float32Array
  skinIndex: ArrayLike<number>
  skinWeight: ArrayLike<number>
}

const HEAD = /head|neck/i
/** Solids at most: the bones with the most skin. */
const MOST = 80
/** A bone with fewer points than this has no solid. */
const LEAST_POINTS = 24
/** Nor has one whose skin is smaller than this across (metres): finger joints. */
const LEAST_SIZE = 0.072
/** Solids are drawn in by this much, so cloth lying on the skin starts outside them. */
const SHRINK = 0.99

/** The bone that carries the most of point `i`, or -1. */
export function leadBone(skin: Skin, i: number): number {
  let best = -1
  let most = 0
  for (let k = i * 4; k < i * 4 + 4; k += 1) {
    if (skin.skinWeight[k] > most) {
      most = skin.skinWeight[k]
      best = skin.skinIndex[k]
    }
  }
  return best
}

/**
 * THE BODY, SOLID: a convex hull of the skin each bone carries, moved by that bone.
 *
 * Capsules are only a limb's core: a chest, a belly or hips stand out past them and cloth settles inside
 * the skin. Each hull also takes in the points just across its joints, or cloth slips into the gap
 * between one bone's skin and the next.
 *
 * Hair is not the body: what the head carries below the shoulders is left out. With it, the head's hull
 * is a wall down the back.
 *
 * `metre`: bind space units in a metre. `up`: the way up in bind space.
 */
export function bodySolids(bones: BoneSet, skin: Skin, metre: number, up: ArrayLike<number> = [0, 1, 0]): BoneSolid[] {
  const total = skin.points.length / 3
  const { points } = skin
  const lead = new Int32Array(total)
  for (let i = 0; i < total; i += 1) lead[i] = leadBone(skin, i)

  /* HAIR: carried by the head, below both shoulders. */
  const rest = bones.restPlaces()
  const heightOf = (a: ArrayLike<number>, i: number) => a[i * 3] * up[0] + a[i * 3 + 1] * up[1] + a[i * 3 + 2] * up[2]
  let shoulders = Infinity
  const ofHead = bones.names.map((_, b) => {
    for (let at = b; at >= 0; at = bones.parents[at]) if (HEAD.test(bones.names[at])) return true
    return false
  })
  bones.names.forEach((name, b) => {
    if (/arm/i.test(name) && !/fore|lower|armature/i.test(name) && !ofHead[b]) shoulders = Math.min(shoulders, heightOf(rest, b))
  })
  if (Number.isFinite(shoulders)) {
    const hair: number[] = []
    for (let i = 0; i < total; i += 1) if (lead[i] >= 0 && ofHead[lead[i]] && heightOf(points, i) < shoulders - 0.036 * metre) hair.push(i)
    // Nearly everything: a skeleton read wrongly, not a head of hair.
    if (hair.length <= 0.6 * total) for (const i of hair) lead[i] = -1
  }

  const owned: number[][] = bones.names.map(() => [])
  const use: number[] = []
  for (let i = 0; i < total; i += 1) {
    if (lead[i] < 0) continue
    owned[lead[i]].push(i)
    use.push(i)
  }

  /* ACROSS THE JOINTS: a point lends its own bone the nearest points that are another's. */
  const tree = new PointTree(points, use)
  const found = new Int32Array(6)
  const foundSq = new Float64Array(6)
  const lent = bones.names.map(() => new Set<number>())
  for (const i of use) {
    const got = tree.nearest(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], 6, found, foundSq)
    for (let k = 0; k < got; k += 1) if (lead[found[k]] !== lead[i]) lent[lead[i]].add(found[k])
  }

  const made: Array<BoneSolid & { weight: number }> = []
  owned.forEach((own, bone) => {
    if (own.length < LEAST_POINTS) return
    const all = [...own, ...lent[bone]]
    const low = [Infinity, Infinity, Infinity]
    const high = [-Infinity, -Infinity, -Infinity]
    const inBone = new Float32Array(all.length * 3)
    all.forEach((i, n) => {
      const [x, y, z] = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]
      const p = [x, y, z]
      for (let axis = 0; axis < 3; axis += 1) {
        low[axis] = Math.min(low[axis], p[axis])
        high[axis] = Math.max(high[axis], p[axis])
      }
      toBone(bones.inverses, bone, x, y, z, inBone, n * 3)
    })
    if (Math.sqrt((high[0] - low[0]) ** 2 + (high[1] - low[1]) ** 2 + (high[2] - low[2]) ** 2) < LEAST_SIZE * metre) return
    made.push({ bone, solid: solidFromPoints(inBone, SHRINK), weight: all.length })
  })
  made.sort((a, b) => b.weight - a.weight)
  return made.slice(0, MOST).map(({ bone, solid }) => ({ bone, solid, skin: true }))
}

/**
 * The solids with what is worn under a garment added to them. `use`: 1 for each point to add; for a
 * garment underneath that is cloth itself, only what is held to the body.
 */
export function solidsOver(bones: BoneSet, solids: ReadonlyArray<BoneSolid>, worn: ReadonlyArray<{ skin: Skin; use: ArrayLike<number> | null }>): BoneSolid[] {
  const solidOf = new Map<number, number>()
  solids.forEach(({ bone }, c) => {
    if (!solidOf.has(bone)) solidOf.set(bone, c)
  })
  const more: number[][] = solids.map(() => [])
  const p = new Float32Array(3)
  for (const { skin, use } of worn) {
    for (let i = 0; i < skin.points.length / 3; i += 1) {
      if (use && !use[i]) continue
      // A bone with no solid of its own (a twist bone, a finger): the nearest above it that has one.
      let bone = leadBone(skin, i)
      while (bone >= 0 && !solidOf.has(bone)) bone = bones.parents[bone]
      if (bone < 0) continue
      toBone(bones.inverses, bone, skin.points[i * 3], skin.points[i * 3 + 1], skin.points[i * 3 + 2], p, 0)
      more[solidOf.get(bone)!].push(p[0], p[1], p[2])
    }
  }
  return solids.map(({ bone, solid, skin }, c) => ({ bone, solid: more[c].length > 0 ? solidWith(solid, more[c]) : solid, skin }))
}

/** A bind space point in bone `b`'s own space, into `out` at `o`. */
export function toBone(inverses: Float64Array, b: number, x: number, y: number, z: number, out: Float32Array, o: number): void {
  const e = b * 16
  out[o] = inverses[e] * x + inverses[e + 4] * y + inverses[e + 8] * z + inverses[e + 12]
  out[o + 1] = inverses[e + 1] * x + inverses[e + 5] * y + inverses[e + 9] * z + inverses[e + 13]
  out[o + 2] = inverses[e + 2] * x + inverses[e + 6] * y + inverses[e + 10] * z + inverses[e + 14]
}
