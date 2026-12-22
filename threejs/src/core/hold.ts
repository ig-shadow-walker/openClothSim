import type { Skin } from './body.ts'
import { leadBone } from './body.ts'

/**
 * WHAT OF A GARMENT IS HELD TO THE BODY. Held cloth moves with the bones, as any skinned mesh does; the
 * rest hangs from it and swings. Snug cloth (a bodice, a sleeve) should be held: simulated, it sags the
 * centimetre between it and the skin and the skin shows through.
 *
 * Three ways to say it, the later ones winning: by body region (`hold`), by vertex, and by a painted
 * freedom from 0 (held) to 1 (free), as Unreal's max distance mask and Unity's cloth coefficients are.
 */
export type HoldRegion = 'top' | 'collar' | 'shoulders' | 'chest' | 'waist' | 'hips' | 'arms' | 'legs'

/** At or below this freedom a point is held. */
export const FREEDOM_HELD = 0.02
/** At or above this it is wholly free. */
export const FREEDOM_FULL = 0.995
/** The share of a garment's height the region `top` holds. */
export const DEFAULT_TOP = 0.12

/** The body region a bone is in, by its name; null for none. */
export function regionOfBone(raw: string): Exclude<HoldRegion, 'top'> | null {
  const name = raw
    .toLowerCase()
    .replace(/^.*[:|]/, '')
    .replace(/[^a-z0-9]/g, '')
  if (/neck|head/.test(name)) return 'collar'
  if (/shoulder|clavicle|collar/.test(name)) return 'shoulders'
  if (/thigh|leg|calf|shin|knee|foot|toe|ankle/.test(name)) return 'legs'
  if (/arm|elbow|hand|wrist|finger|thumb|index|middle|ring|pinky/.test(name)) return 'arms'
  if (/spine0?[1-9]|chest/.test(name)) return 'chest'
  if (/spine/.test(name)) return 'waist'
  if (/hip|pelvis|root/.test(name)) return 'hips'
  return null
}

/** 1 for each point the regions in `hold` hold. `up`: the way up in bind space, for `top`. */
export function heldByRegion(
  names: ReadonlyArray<string>,
  skin: Skin,
  hold: ReadonlyArray<HoldRegion>,
  top = DEFAULT_TOP,
  up: ArrayLike<number> = [0, 1, 0],
): Uint8Array {
  const total = skin.points.length / 3
  const held = new Uint8Array(total)
  const height = (i: number) => skin.points[i * 3] * up[0] + skin.points[i * 3 + 1] * up[1] + skin.points[i * 3 + 2] * up[2]
  let low = Infinity
  let high = -Infinity
  for (let i = 0; i < total; i += 1) {
    low = Math.min(low, height(i))
    high = Math.max(high, height(i))
  }
  const line = hold.includes('top') ? high - (high - low) * top : Infinity
  const ofRegion = names.map((name) => {
    const region = regionOfBone(name)
    return region !== null && hold.includes(region)
  })
  for (let i = 0; i < total; i += 1) {
    const lead = leadBone(skin, i)
    held[i] = height(i) >= line || (lead >= 0 && ofRegion[lead]) ? 1 : 0
  }
  return held
}

/** Each handle's freedom, the mean of its own points'; null when nothing is held back. */
export function handleFreedom(count: number, own: ArrayLike<number>, freedom: ArrayLike<number> | null): Float32Array | null {
  if (!freedom) return null
  let any = false
  const sum = new Float32Array(count)
  const members = new Uint32Array(count)
  for (let i = 0; i < own.length; i += 1) {
    if (freedom[i] < FREEDOM_FULL) any = true
    sum[own[i]] += freedom[i] >= FREEDOM_FULL ? 1 : Math.max(0, freedom[i])
    members[own[i]] += 1
  }
  if (!any) return null
  for (let n = 0; n < count; n += 1) sum[n] = members[n] > 0 ? sum[n] / members[n] : 1
  return sum
}

/**
 * The share of the way back to the body a partly held handle goes in `dt` seconds. A limit on distance
 * alone only bites near 0: walking cloth never swings to the end of its reach.
 */
export function freedomPull(freedom: number, dt: number): number {
  if (freedom >= 1) return 0
  if (freedom <= FREEDOM_HELD) return 1
  return 1 - Math.exp(((-6 * (1 - freedom)) / freedom) * dt)
}

/** The world's up as a garment's bind space has it, taken to the nearest axis. `skin`: a trunk bone's bind-to-scene matrix. */
export function bindUp(skin: ArrayLike<number>, worldUp: ArrayLike<number> = [0, 1, 0]): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0]
  let best = 0
  let most = 0
  for (let axis = 0; axis < 3; axis += 1) {
    const value = skin[axis * 4] * worldUp[0] + skin[axis * 4 + 1] * worldUp[1] + skin[axis * 4 + 2] * worldUp[2]
    if (Math.abs(value) > Math.abs(most)) {
      most = value
      best = axis
    }
  }
  out[best] = most < 0 ? -1 : 1
  return out
}
