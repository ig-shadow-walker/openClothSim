import type { Numbers } from './matrix.ts'

/**
 * A SOLID the cloth may not enter, in its bone's own space: what is behind flat sides facing
 * `directions`, each `reach` out from the origin. `centre` and `radius` are a ball it is all inside.
 */
export type Solid = {
  directions: Float32Array
  reach: Float32Array
  centre: [number, number, number]
  radius: number
}

/** A solid and the bone it moves with. `skin`: whether it was made from the body's skin, which cloth then meets itself (`surface.ts`). */
export type BoneSolid = { bone: number; solid: Solid; skin?: boolean }

/** Flat sides each solid is cut with. */
export const SIDES = 64

/** Directions spread evenly over a sphere. */
export function sphereDirections(count: number): Float32Array {
  const out = new Float32Array(count * 3)
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < count; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / count
    const r = Math.sqrt(1 - y * y)
    out[i * 3] = Math.cos(golden * i) * r
    out[i * 3 + 1] = y
    out[i * 3 + 2] = Math.sin(golden * i) * r
  }
  return out
}

export const DIRECTIONS = sphereDirections(SIDES)

/** The solid round a cloud of points, drawn in towards their middle by `shrink` (1 leaves it as it is). */
export function solidFromPoints(points: Numbers, shrink = 1, directions = DIRECTIONS): Solid {
  const sides = directions.length / 3
  const count = points.length / 3
  const reach = new Float32Array(sides).fill(-Infinity)
  let cx = 0
  let cy = 0
  let cz = 0
  for (let i = 0; i < count; i += 1) {
    cx += points[i * 3]
    cy += points[i * 3 + 1]
    cz += points[i * 3 + 2]
  }
  cx /= Math.max(1, count)
  cy /= Math.max(1, count)
  cz /= Math.max(1, count)
  let radius = 0
  for (let i = 0; i < count; i += 1) {
    const x = cx + (points[i * 3] - cx) * shrink
    const y = cy + (points[i * 3 + 1] - cy) * shrink
    const z = cz + (points[i * 3 + 2] - cz) * shrink
    radius = Math.max(radius, Math.sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2))
    for (let s = 0; s < sides; s += 1) {
      const value = x * directions[s * 3] + y * directions[s * 3 + 1] + z * directions[s * 3 + 2]
      if (value > reach[s]) reach[s] = value
    }
  }
  return { directions, reach, centre: [cx, cy, cz], radius }
}

/** A capsule as a solid. */
export function solidFromCapsule(start: Numbers, end: Numbers, radius: number, directions = DIRECTIONS): Solid {
  const reach = new Float32Array(directions.length / 3)
  for (let s = 0; s < reach.length; s += 1) {
    const a = start[0] * directions[s * 3] + start[1] * directions[s * 3 + 1] + start[2] * directions[s * 3 + 2]
    const b = end[0] * directions[s * 3] + end[1] * directions[s * 3 + 1] + end[2] * directions[s * 3 + 2]
    reach[s] = Math.max(a, b) + radius
  }
  return {
    directions,
    reach,
    centre: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2],
    radius: Math.sqrt((end[0] - start[0]) ** 2 + (end[1] - start[1]) ** 2 + (end[2] - start[2]) ** 2) / 2 + radius,
  }
}

/** A solid grown to hold more points of its own space: what a garment worn underneath adds to the body. */
export function solidWith(solid: Solid, points: Numbers): Solid {
  const { directions, centre } = solid
  const reach = Float32Array.from(solid.reach)
  let radius = solid.radius
  for (let i = 0; i < points.length; i += 3) {
    for (let s = 0; s < reach.length; s += 1) {
      const value = points[i] * directions[s * 3] + points[i + 1] * directions[s * 3 + 1] + points[i + 2] * directions[s * 3 + 2]
      if (value > reach[s]) reach[s] = value
    }
    radius = Math.max(radius, Math.sqrt((points[i] - centre[0]) ** 2 + (points[i + 1] - centre[1]) ** 2 + (points[i + 2] - centre[2]) ** 2))
  }
  return { directions, reach, centre, radius }
}
