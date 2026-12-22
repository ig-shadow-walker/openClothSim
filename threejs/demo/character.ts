import { Bone, BufferAttribute, BufferGeometry, Color, DoubleSide, Group, MeshStandardMaterial, Skeleton, SkinnedMesh, Vector3 } from 'three'

/**
 * A CHARACTER MADE BY CODE, so the demo and the tests need no model of anyone's: a mannequin of 1.8 m
 * with fingers, a dress and a cape. Bones are named as Mixamo names them.
 */

type Vec = [number, number, number]
type Limb = { bone: number; a: Vec; b: Vec; ra: number; rb: number; blend: number }

const JOINTS: Array<[name: string, parent: string | null, place: Vec]> = [
  ['Hips', null, [0, 0.98, 0]],
  ['Spine', 'Hips', [0, 1.1, 0]],
  ['Spine2', 'Spine', [0, 1.26, 0]],
  ['Neck', 'Spine2', [0, 1.48, -0.005]],
  ['Head', 'Neck', [0, 1.57, 0.01]],
]
for (const [side, s] of [['Left', 1], ['Right', -1]] as const) {
  JOINTS.push(
    [`${side}UpLeg`, 'Hips', [0.09 * s, 0.93, 0]],
    [`${side}Leg`, `${side}UpLeg`, [0.1 * s, 0.51, 0.01]],
    [`${side}Foot`, `${side}Leg`, [0.105 * s, 0.09, -0.015]],
    [`${side}ToeBase`, `${side}Foot`, [0.115 * s, 0.025, 0.11]],
    [`${side}Shoulder`, 'Spine2', [0.05 * s, 1.44, 0]],
    [`${side}Arm`, `${side}Shoulder`, [0.17 * s, 1.43, 0]],
    [`${side}ForeArm`, `${side}Arm`, [0.33 * s, 1.21, 0]],
    [`${side}Hand`, `${side}ForeArm`, [0.48 * s, 1.0, 0.02]],
  )
  // Fingers fan out from the palm, down the line of the arm.
  ;(['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'] as const).forEach((finger, f) => {
    const z = finger === 'Thumb' ? 0.065 : 0.052 - (f - 1) * 0.0225
    const at = (d: number, spread = 1): Vec => [(0.48 + d * 0.58) * s, 1.0 - d * 0.81, 0.02 + (z - 0.02) * spread]
    const [first, second, third] = finger === 'Thumb' ? [0.03, 0.06, 0.085] : [0.09, 0.125, 0.15]
    JOINTS.push(
      [`${side}Hand${finger}1`, `${side}Hand`, at(first)],
      [`${side}Hand${finger}2`, `${side}Hand${finger}1`, at(second, 1.15)],
      [`${side}Hand${finger}3`, `${side}Hand${finger}2`, at(third, 1.25)],
    )
  })
}
const INDEX = new Map(JOINTS.map(([name], n) => [name, n]))
const placeOf = (name: string): Vec => JOINTS[INDEX.get(name)!][2]

function limbs(): { trunk: Limb[]; legs: Limb[]; arms: Limb[] } {
  const limb = (bone: string, a: Vec, b: Vec, ra: number, rb: number, blend: number): Limb => ({ bone: INDEX.get(bone)!, a, b, ra, rb, blend })
  const trunk = [
    limb('Hips', [-0.055, 0.96, -0.01], [0.055, 0.96, -0.01], 0.115, 0.115, 0.03),
    limb('Spine', [-0.035, 1.12, 0], [0.035, 1.12, 0], 0.095, 0.095, 0.08),
    limb('Spine2', [-0.055, 1.31, 0], [0.055, 1.31, 0], 0.108, 0.108, 0.08),
    limb('Spine2', [-0.1, 1.41, -0.005], [0.1, 1.41, -0.005], 0.062, 0.062, 0.06),
    limb('Neck', [0, 1.45, -0.005], [0, 1.57, 0.005], 0.052, 0.048, 0.04),
    limb('Head', [0, 1.64, 0.012], [0, 1.7, 0.0], 0.08, 0.095, 0.03),
  ]
  const legs: Limb[] = []
  const arms: Limb[] = []
  for (const side of ['Left', 'Right']) {
    const at = (part: string) => placeOf(`${side}${part}`)
    legs.push(
      limb(`${side}UpLeg`, at('UpLeg'), at('Leg'), 0.09, 0.055, 0.03),
      limb(`${side}Leg`, at('Leg'), at('Foot'), 0.056, 0.036, 0.03),
      limb(`${side}Foot`, at('Foot'), at('ToeBase'), 0.038, 0.027, 0.02),
      limb(`${side}ToeBase`, at('ToeBase'), [at('ToeBase')[0], 0.022, 0.16], 0.026, 0.02, 0.015),
    )
    arms.push(
      limb(`${side}Shoulder`, at('Shoulder'), at('Arm'), 0.05, 0.052, 0.05),
      limb(`${side}Arm`, at('Arm'), at('ForeArm'), 0.049, 0.038, 0.03),
      limb(`${side}ForeArm`, at('ForeArm'), at('Hand'), 0.039, 0.025, 0.02),
      limb(`${side}Hand`, at('Hand'), at('HandMiddle1'), 0.022, 0.02, 0.02),
    )
    for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
      const [a, b, c] = [1, 2, 3].map((k) => at(`Hand${finger}${k}`))
      const tip: Vec = [c[0] * 2 - b[0], c[1] * 2 - b[1], c[2] * 2 - b[2]]
      const thick = finger === 'Thumb' ? 0.0115 : 0.0095
      arms.push(
        limb(`${side}Hand`, finger === 'Thumb' ? at('Hand') : [(at('Hand')[0] + a[0]) / 2, (at('Hand')[1] + a[1]) / 2, (0.02 + a[2]) / 2], a, 0.014, thick + 0.001, 0.012),
        limb(`${side}Hand${finger}1`, a, b, thick, thick, 0.004),
        limb(`${side}Hand${finger}2`, b, c, thick, thick - 0.001, 0.004),
        limb(`${side}Hand${finger}3`, c, tip, thick - 0.001, thick - 0.002, 0.004),
      )
    }
  }
  return { trunk, legs, arms }
}

/** How far (x, y, z) is outside a limb. */
function outside({ a, b, ra, rb }: Limb, x: number, y: number, z: number): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const dz = b[2] - a[2]
  const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy + (z - a[2]) * dz) / (dx * dx + dy * dy + dz * dz)))
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t, z - a[2] - dz * t) - ra - (rb - ra) * t
}

function field(all: ReadonlyArray<Limb>, x: number, y: number, z: number): number {
  let d = Infinity
  for (const limb of all) {
    const e = outside(limb, x, y, z)
    const h = Math.max(limb.blend - Math.abs(d - e), 0) / limb.blend
    d = Math.min(d, e) - (h * h * limb.blend) / 4
  }
  return d
}

/** Four bones and shares for a place, by how near each limb is. */
function weigh(all: ReadonlyArray<Limb>, x: number, y: number, z: number, soft: number): Array<[number, number]> {
  const near = new Map<number, number>()
  for (const limb of all) near.set(limb.bone, Math.min(near.get(limb.bone) ?? Infinity, outside(limb, x, y, z)))
  const least = Math.min(...near.values())
  const best = [...near].map(([bone, d]): [number, number] => [bone, Math.exp((least - d) / soft)]).sort((p, q) => q[1] - p[1]).slice(0, 4)
  const sum = best.reduce((total, [, w]) => total + w, 0)
  return best.map(([bone, w]) => [bone, w / sum])
}

function geometryOf(points: number[], index: number[], weights: Array<Array<[number, number]>>, uv?: number[]): BufferGeometry {
  const skinIndex = new Uint16Array(weights.length * 4)
  const skinWeight = new Float32Array(weights.length * 4)
  weights.forEach((list, i) =>
    list.forEach(([bone, w], k) => {
      skinIndex[i * 4 + k] = bone
      skinWeight[i * 4 + k] = w
    }),
  )
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(points), 3))
  geometry.setAttribute('skinIndex', new BufferAttribute(skinIndex, 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(skinWeight, 4))
  if (uv) geometry.setAttribute('uv', new BufferAttribute(Float32Array.from(uv), 2))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  return geometry
}

/** The mannequin's surface (surface nets over the limbs' field), `cell` metres a cell. */
function bodyGeometry(all: ReadonlyArray<Limb>, cell: number): BufferGeometry {
  const low = [-0.68, -0.02, -0.2]
  const size = [1.36, 1.86, 0.44].map((v) => Math.ceil(v / cell) + 1)
  const id = (i: number, j: number, k: number) => i + size[0] * (j + size[1] * k)
  const value = new Float32Array(size[0] * size[1] * size[2]).fill(1)
  // Only blocks the surface can be in are worked out point by point.
  const BLOCK = 6
  for (let k = 0; k < size[2]; k += BLOCK)
    for (let j = 0; j < size[1]; j += BLOCK)
      for (let i = 0; i < size[0]; i += BLOCK) {
        const half = (BLOCK * cell) / 2
        const middle = field(all, low[0] + i * cell + half, low[1] + j * cell + half, low[2] + k * cell + half)
        const skip = Math.abs(middle) > half * 1.8 + 0.03
        for (let c = k; c < Math.min(size[2], k + BLOCK); c += 1)
          for (let b = j; b < Math.min(size[1], j + BLOCK); b += 1)
            for (let a = i; a < Math.min(size[0], i + BLOCK); a += 1)
              value[id(a, b, c)] = skip ? middle : field(all, low[0] + a * cell, low[1] + b * cell, low[2] + c * cell)
      }
  const vertex = new Int32Array(value.length).fill(-1)
  const points: number[] = []
  const index: number[] = []
  const weights: Array<Array<[number, number]>> = []
  for (let k = 0; k < size[2] - 1; k += 1)
    for (let j = 0; j < size[1] - 1; j += 1)
      for (let i = 0; i < size[0] - 1; i += 1) {
        let sum = [0, 0, 0]
        let crossed = 0
        for (let e = 0; e < 12; e += 1) {
          const axis = e >> 2
          const u = e & 1
          const v = (e >> 1) & 1
          const p = [i, j, k]
          p[(axis + 1) % 3] += u
          p[(axis + 2) % 3] += v
          const from = value[id(p[0], p[1], p[2])]
          const q = [...p]
          q[axis] += 1
          const to = value[id(q[0], q[1], q[2])]
          if (from < 0 === to < 0) continue
          p[axis] += from / (from - to)
          sum = sum.map((s, n) => s + p[n])
          crossed += 1
        }
        if (crossed === 0) continue
        const [x, y, z] = sum.map((s, n) => low[n] + (s / crossed) * cell)
        vertex[id(i, j, k)] = points.length / 3
        points.push(x, y, z)
        weights.push(weigh(all, x, y, z, 0.012))
      }
  for (let k = 1; k < size[2] - 1; k += 1)
    for (let j = 1; j < size[1] - 1; j += 1)
      for (let i = 1; i < size[0] - 1; i += 1) {
        const here = value[id(i, j, k)] < 0
        for (let axis = 0; axis < 3; axis += 1) {
          const step = [0, 0, 0]
          step[axis] = 1
          if (here === value[id(i + step[0], j + step[1], k + step[2])] < 0) continue
          const u = [0, 0, 0]
          const v = [0, 0, 0]
          u[(axis + 1) % 3] = 1
          v[(axis + 2) % 3] = 1
          const quad = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([p, q]) => vertex[id(i - p * u[0] - q * v[0], j - p * u[1] - q * v[1], k - p * u[2] - q * v[2])])
          const [a, b, c, d] = here ? quad : [quad[3], quad[2], quad[1], quad[0]]
          index.push(a, b, c, a, c, d)
        }
      }
  return geometryOf(points, index, weights)
}

/** A sheet of `rows` by `cols` points; closed on itself when `closed`. */
function sheet(rows: number, cols: number, closed: boolean, at: (u: number, v: number) => Vec, weightAt: (p: Vec, v: number) => Array<[number, number]>): BufferGeometry {
  const points: number[] = []
  const uv: number[] = []
  const index: number[] = []
  const weights: Array<Array<[number, number]>> = []
  for (let r = 0; r < rows; r += 1)
    for (let c = 0; c < cols; c += 1) {
      const p = at(c / (closed ? cols : cols - 1), r / (rows - 1))
      points.push(...p)
      uv.push(c / cols, 1 - r / (rows - 1))
      weights.push(weightAt(p, r / (rows - 1)))
    }
  for (let r = 0; r + 1 < rows; r += 1)
    for (let c = 0; c + (closed ? 0 : 1) < cols; c += 1) {
      const a = r * cols + c
      const b = r * cols + ((c + 1) % cols)
      index.push(a, a + cols, b, b, a + cols, b + cols)
    }
  return geometryOf(points, index, weights, uv)
}

export type Character = { root: Group; bones: Map<string, Bone>; body: SkinnedMesh; dress: SkinnedMesh; cape: SkinnedMesh }

/** Makes the character. `detail` 1 is what the demo draws; less makes coarser meshes, for tests. */
export function createCharacter(detail = 1): Character {
  const root = new Group()
  root.name = 'Character'
  const bones = new Map<string, Bone>()
  const list = JOINTS.map(([name, parent, place]) => {
    const bone = new Bone()
    bone.name = name
    const above = parent ? placeOf(parent) : [0, 0, 0]
    bone.position.set(place[0] - above[0], place[1] - above[1], place[2] - above[2])
    ;(parent ? bones.get(parent)! : root).add(bone)
    bones.set(name, bone)
    return bone
  })
  root.updateMatrixWorld(true)
  const skeleton = new Skeleton(list)

  const { trunk, legs, arms } = limbs()
  const skin = [...trunk, ...legs, ...arms]
  const lower = [...trunk.slice(0, 5), ...legs]

  /** How far out from the body's middle its skin is, at height y and the way (dx, dz). */
  const skinAt = (of: ReadonlyArray<Limb>, y: number, dx: number, dz: number) => {
    let r = 0.45
    for (let step = 0; step < 60 && r > 0; step += 1) {
      const d = field(of, dx * r, y, dz * r)
      if (d < 0.001) return r
      r -= Math.max(0.001, d * 0.7)
    }
    return 0
  }
  const COLS = Math.round(144 * detail)
  const ROWS = Math.round(110 * detail)
  /* THE DRESS: on the skin down to the hips, then flaring and pleated to below the knee. */
  const TOP = 1.38
  const HEM = 0.36
  const HIP = 0.98
  const column = Array.from({ length: COLS }, (_, c) => {
    const turn = (-c / COLS) * Math.PI * 2
    const [dx, dz] = [Math.cos(turn), Math.sin(turn)]
    let most = 0
    return Array.from({ length: ROWS }, (_, r) => {
      const y = TOP + (HEM - TOP) * (r / (ROWS - 1))
      const near = skinAt(lower, y, dx, dz) + 0.018
      const down = Math.max(0, HIP - y)
      most = y > HIP ? near : Math.max(near, most + ((TOP - HEM) / (ROWS - 1)) * 0.2)
      return most * (1 + Math.min(0.07, down * 0.16) * (1 + Math.sin(turn * 18)))
    })
  })
  const dressGeometry = sheet(
    ROWS,
    COLS,
    true,
    (u, v) => {
      const c = Math.round(u * COLS) % COLS
      const r = Math.round(v * (ROWS - 1))
      const turn = (-c / COLS) * Math.PI * 2
      return [Math.cos(turn) * column[c][r], TOP + (HEM - TOP) * v, Math.sin(turn) * column[c][r]]
    },
    ([x, y, z]) => weigh(trunk.slice(0, 4), x, Math.max(y, 0.96), z, 0.02),
  )
  /* THE CAPE: across the shoulders and down the back to the hips, where the skirt starts to swing. */
  const capeGeometry = sheet(
    Math.round(60 * detail),
    Math.round(70 * detail),
    false,
    (u, v) => {
      const side = u * 2 - 1
      const over = Math.sin(Math.min(1, v * 7) * (Math.PI / 2))
      const wide = 0.13 + 0.05 * over + 0.12 * v
      const z = -0.075 - 0.085 * over - 0.03 * v + 0.03 * side * side + 0.012 * Math.sin(side * 14) * v
      return [-side * wide, 1.475 - 0.03 * Math.abs(side) - v * 0.6, z]
    },
    () => [[INDEX.get('Spine2')!, 1]],
  )

  const mesh = (name: string, geometry: BufferGeometry, material: MeshStandardMaterial) => {
    const skinned = new SkinnedMesh(geometry, material)
    skinned.name = name
    skinned.castShadow = true
    skinned.receiveShadow = true
    skinned.frustumCulled = false
    root.add(skinned)
    skinned.bind(skeleton, skinned.matrixWorld)
    return skinned
  }
  const body = mesh('Body', bodyGeometry(skin, detail >= 1 ? 0.009 : 0.018), new MeshStandardMaterial({ color: new Color('#c9c4bb'), roughness: 0.62 }))
  const dress = mesh('Dress', dressGeometry, new MeshStandardMaterial({ color: new Color('#8f2f3c'), roughness: 0.78, side: DoubleSide }))
  const cape = mesh('Cape', capeGeometry, new MeshStandardMaterial({ color: new Color('#22384f'), roughness: 0.85, side: DoubleSide }))
  return { root, bones, body, dress, cape }
}

export const MOTIONS = ['Walk', 'High knees', 'Hands on dress', 'Spin', 'Stand'] as const
export type Motion = (typeof MOTIONS)[number]

const LOWER = (({ trunk, legs }) => [...trunk.slice(0, 3), ...legs])(limbs())
const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)
const Z = new Vector3(0, 0, 1)

/** How far the middle of a hand stays from the skin under it: half its thickness, and the cloth. */
const HAND_ROOM = 0.042

/** How far the bones of a hand are from the legs and hips, the legs standing straight. */
function handClearance(bones: Map<string, Bone>, side: string): number {
  const p = new Vector3()
  let least = Infinity
  for (const [name, bone] of bones) {
    if (!name.startsWith(`${side}Hand`)) continue
    p.setFromMatrixPosition(bone.matrixWorld)
    least = Math.min(least, field(LOWER, p.x, p.y, p.z))
  }
  return least
}

/** Poses the character `time` seconds into a motion. */
export function pose({ bones }: Character, motion: Motion, time: number): void {
  for (const bone of bones.values()) bone.quaternion.identity()
  const turn = (name: string, axis: Vector3, angle: number) => bones.get(name)!.rotateOnAxis(axis, angle)
  const hips = bones.get('Hips')!
  hips.position.set(0, 0.98, 0)
  const pace = motion === 'High knees' ? 6.2 : 5.6
  const swing = motion === 'Walk' ? 0.48 : motion === 'High knees' ? 0.75 : 0
  const phase = time * pace
  if (swing > 0) hips.position.y += 0.018 * Math.cos(phase * 2) - 0.012
  if (motion === 'Spin') hips.rotateOnAxis(Y, 2.6 * Math.sin(time * 1.5) + 0.4 * Math.sin(time * 0.7))
  for (const [side, s] of [['Left', 1], ['Right', -1]] as const) {
    const p = phase + (s > 0 ? 0 : Math.PI)
    if (motion === 'High knees') {
      const up = Math.max(0, Math.sin(p))
      turn(`${side}UpLeg`, X, -1.45 * up + 0.18 * Math.max(0, -Math.sin(p)))
      turn(`${side}Leg`, X, 1.6 * up)
    } else if (swing > 0) {
      turn(`${side}UpLeg`, X, -swing * Math.sin(p))
      turn(`${side}Leg`, X, 0.1 + 0.85 * Math.max(0, Math.cos(p)) ** 2)
      turn(`${side}Foot`, X, -0.12 + 0.2 * Math.sin(p))
    }
    if (motion === 'Hands on dress') {
      // The hands lie on the thighs and slide over them, front to back: as far in as the skirt leaves room for.
      const slide = Math.sin(time * 1.7 + (s > 0 ? 0 : 0.9))
      const arm = bones.get(`${side}Arm`)!
      turn(`${side}ForeArm`, Z, -0.3 * s)
      turn(`${side}ForeArm`, X, -0.25)
      let [out, into] = [0, 0.7]
      for (let pass = 0; pass < 12; pass += 1) {
        const angle = (out + into) / 2
        arm.quaternion.identity()
        arm.rotateOnAxis(Z, -angle * s).rotateOnAxis(X, -0.2 + 0.32 * slide)
        arm.updateWorldMatrix(true, true)
        if (handClearance(bones, side) > HAND_ROOM) out = angle
        else into = angle
      }
    } else {
      turn(`${side}Arm`, Z, (motion === 'Spin' ? 0.35 : -0.42) * s)
      turn(`${side}Arm`, X, swing * 0.9 * Math.sin(p))
      turn(`${side}ForeArm`, X, -0.3 - swing * 0.4 * Math.max(0, -Math.sin(p)))
      turn(`${side}ForeArm`, Z, motion === 'Spin' ? 0.1 * s : -0.12 * s)
    }
  }
}
