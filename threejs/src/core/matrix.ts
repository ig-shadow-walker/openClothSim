/** 4x4 matrices as sixteen numbers, column-major. Every matrix here is affine: its last row is 0 0 0 1. */

export type Numbers = ArrayLike<number>

/** a * b, written into `out` at `o`. `out` must not be `a` or `b`. */
export function multiply(a: Numbers, ao: number, b: Numbers, bo: number, out: Float32Array | Float64Array, o: number): void {
  for (let col = 0; col < 4; col += 1) {
    const x = b[bo + col * 4]
    const y = b[bo + col * 4 + 1]
    const z = b[bo + col * 4 + 2]
    const w = col === 3 ? 1 : 0
    for (let row = 0; row < 3; row += 1) out[o + col * 4 + row] = a[ao + row] * x + a[ao + 4 + row] * y + a[ao + 8 + row] * z + a[ao + 12 + row] * w
    out[o + col * 4 + 3] = w
  }
}

/** The inverse of the matrix at `m` in `e`; the identity when it has none. */
export function invert(e: Numbers, m = 0): Float64Array {
  const out = new Float64Array(16)
  out[15] = 1
  const [a, b, c, d, f, g, h, i, j] = [e[m], e[m + 1], e[m + 2], e[m + 4], e[m + 5], e[m + 6], e[m + 8], e[m + 9], e[m + 10]]
  const det = a * (f * j - g * i) - d * (b * j - c * i) + h * (b * g - c * f)
  if (Math.abs(det) < 1e-300) {
    out[0] = out[5] = out[10] = 1
    return out
  }
  const k = 1 / det
  out[0] = (f * j - g * i) * k
  out[1] = (c * i - b * j) * k
  out[2] = (b * g - c * f) * k
  out[4] = (g * h - d * j) * k
  out[5] = (a * j - c * h) * k
  out[6] = (c * d - a * g) * k
  out[8] = (d * i - f * h) * k
  out[9] = (b * h - a * i) * k
  out[10] = (a * f - b * d) * k
  const [x, y, z] = [e[m + 12], e[m + 13], e[m + 14]]
  out[12] = -(out[0] * x + out[4] * y + out[8] * z)
  out[13] = -(out[1] * x + out[5] * y + out[9] * z)
  out[14] = -(out[2] * x + out[6] * y + out[10] * z)
  return out
}

/** The size a matrix scales by: the cube root of its volume. */
export function scaleOf(e: Numbers, m: number): number {
  return Math.cbrt(
    Math.abs(
      e[m] * (e[m + 5] * e[m + 10] - e[m + 6] * e[m + 9]) -
        e[m + 4] * (e[m + 1] * e[m + 10] - e[m + 2] * e[m + 9]) +
        e[m + 8] * (e[m + 1] * e[m + 6] - e[m + 2] * e[m + 5]),
    ),
  )
}

/** The rotation of a matrix that is a rotation and one scale, as a quaternion (x, y, z, w) into `out` at `to`. Returns the scale. */
export function rotationOf(e: Numbers, m: number, out: Float32Array, to: number): number {
  const scale = scaleOf(e, m)
  const s = scale > 1e-20 ? 1 / scale : 0
  const m11 = e[m] * s
  const m21 = e[m + 1] * s
  const m31 = e[m + 2] * s
  const m12 = e[m + 4] * s
  const m22 = e[m + 5] * s
  const m32 = e[m + 6] * s
  const m13 = e[m + 8] * s
  const m23 = e[m + 9] * s
  const m33 = e[m + 10] * s
  const trace = m11 + m22 + m33
  let x: number
  let y: number
  let z: number
  let w: number
  if (trace > 0) {
    const k = 0.5 / Math.sqrt(trace + 1)
    w = 0.25 / k
    x = (m32 - m23) * k
    y = (m13 - m31) * k
    z = (m21 - m12) * k
  } else if (m11 > m22 && m11 > m33) {
    const k = 2 * Math.sqrt(1 + m11 - m22 - m33)
    w = (m32 - m23) / k
    x = 0.25 * k
    y = (m12 + m21) / k
    z = (m13 + m31) / k
  } else if (m22 > m33) {
    const k = 2 * Math.sqrt(1 + m22 - m11 - m33)
    w = (m13 - m31) / k
    x = (m12 + m21) / k
    y = 0.25 * k
    z = (m23 + m32) / k
  } else {
    const k = 2 * Math.sqrt(1 + m33 - m11 - m22)
    w = (m21 - m12) / k
    x = (m13 + m31) / k
    y = (m23 + m32) / k
    z = 0.25 * k
  }
  const size = Math.sqrt(x * x + y * y + z * z + w * w) || 1
  out[to] = x / size
  out[to + 1] = y / size
  out[to + 2] = z / size
  out[to + 3] = w / size
  return scale
}
