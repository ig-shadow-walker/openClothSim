import { invert, multiply, type Numbers } from './matrix.ts'

/**
 * EVERY BONE THE CLOTH HAS TO KNOW, as numbers.
 *
 * A garment and the body it is worn on are often separate skins with separate bone lists, and not always
 * bound in the same space. `addSkin` joins them: bones are matched by `key` (an engine object or a name),
 * and each later skin is carried into the first one's bind space by a bone the two share.
 */
export class BoneSet {
  readonly names: string[] = []
  /** Each bone's parent in this set, or -1. Set by the engine glue once every skin is in. */
  readonly parents: number[] = []
  /** Bind space to each bone's own space, sixteen numbers each. */
  inverses = new Float64Array(0)
  private readonly keys = new Map<unknown, number>()

  get count(): number {
    return this.names.length
  }

  indexOf(key: unknown): number {
    return this.keys.get(key) ?? -1
  }

  /**
   * Adds a skin's bones. Returns each one's number in this set, and the matrix from this skin's bind
   * space to the set's.
   */
  addSkin(keys: ReadonlyArray<unknown>, names: ReadonlyArray<string>, inverses: Numbers): { map: Int32Array; toBind: Float64Array } {
    let toBind: Float64Array = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
    let fromBind = toBind
    const shared = keys.findIndex((key) => this.keys.has(key))
    if (shared >= 0) {
      const known = this.keys.get(keys[shared])!
      toBind = new Float64Array(16)
      multiply(invert(this.inverses, known * 16), 0, inverses, shared * 16, toBind, 0)
      fromBind = invert(toBind)
    }
    const map = new Int32Array(keys.length)
    const added: number[] = []
    const own = new Float64Array(16)
    keys.forEach((key, b) => {
      let n = this.keys.get(key)
      if (n === undefined) {
        n = this.names.length
        this.keys.set(key, n)
        this.names.push(names[b])
        this.parents.push(-1)
        multiply(inverses, b * 16, fromBind, 0, own, 0)
        added.push(...own)
      }
      map[b] = n
    })
    if (added.length > 0) {
      const all = new Float64Array(this.inverses.length + added.length)
      all.set(this.inverses)
      all.set(added, this.inverses.length)
      this.inverses = all
    }
    return { map, toBind }
  }

  /** Where each bone was as the skins were bound (three numbers each). */
  restPlaces(): Float64Array {
    const out = new Float64Array(this.count * 3)
    for (let b = 0; b < this.count; b += 1) out.set(invert(this.inverses, b * 16).subarray(12, 15), b * 3)
    return out
  }
}

const TRUNK = /hips|pelvis|spine|chest|torso|waist|neck|head|root/i
const LIMB = /arm|leg|hand|foot|toe|finger|thumb|thigh|calf|shin|knee|elbow|wrist|ankle|shoulder|clavicle/i

/** Whether a bone is one of the body's trunk (hips to head), by its name. */
export const isTrunk = (name: string): boolean => TRUNK.test(name) && !LIMB.test(name)

/**
 * What each bone is part of: 0 for the trunk, and for any other bone the number of the arm, leg or tail
 * it belongs to, all of one limb alike.
 */
export function carriersOf(names: ReadonlyArray<string>, parents: ReadonlyArray<number>): Int32Array {
  const trunk = names.map(isTrunk)
  return Int32Array.from(names, (_, n) => {
    if (trunk[n]) return 0
    let top = n
    for (let up = parents[n]; up >= 0 && !trunk[up]; up = parents[up]) top = up
    return top + 1
  })
}
