import { findArms, isLowerArm, PROBE, readArms, underArms, type Arms } from './arms.ts'
import { carriersOf, type BoneSet } from './bones.ts'
import { toBone, type Skin } from './body.ts'
import { contactOf, type WornMesh } from './contact.ts'
import { Cover, COVER_FULL, COVER_LIGHT } from './cover.ts'
import { carryInto, createSmoothDraw, type SmoothDraw } from './draw.ts'
import { FREEDOM_HELD, handleFreedom } from './hold.ts'
import { multiply, rotationOf, scaleOf, type Numbers } from './matrix.ts'
import { buildClothRig, CARRIED, NEAR, type ClothRig } from './rig.ts'
import { createClothSim, type ClothSim } from './solver.ts'
import type { BoneSolid } from './solids.ts'
import type { DrawnCloth, SurfaceTies } from './surface.ts'

/** A cloth's fabric. Each is 0 to 1 except gravity and maxDistance. */
export type Fabric = {
  /** 0 stretches freely, 1 does not stretch at all. */
  stiffness: number
  /** 0 folds freely, 1 holds its shape like card. */
  bending: number
  /** 0 swings on and on, 1 settles at once. */
  damping: number
  /** 0 slides over the body, 1 grips it. */
  friction: number
  /** 1 is normal gravity, 0 floats. */
  gravity: number
  /** How far (metres) any of it may swing from where the bones carry it; 0 for no limit but the cloth's own. */
  maxDistance: number
}

export const DEFAULT_FABRIC: Fabric = { stiffness: 0.85, bending: 0.2, damping: 0.15, friction: 0.3, gravity: 1, maxDistance: 0 }

export type GarmentInput = {
  bones: BoneSet
  /** Each bone's own-space-to-scene matrix now, sixteen numbers each. */
  world: Float32Array
  /** The garment's points, in the bones' bind space, and its normals there (or null). */
  skin: Skin
  normals: Float32Array | null
  /** 1 for each point held to the body. */
  held: Uint8Array
  /** Each point's painted freedom, 0 (held) to 1; exactly 1 is not painted and leaves `held` as it is. */
  freedom?: Float32Array | null
  solids: ReadonlyArray<BoneSolid>
  fabric?: Partial<Fabric>
  /** Scene units in a metre. */
  metre?: number
  /** Metres per second squared. */
  g?: number
  /** How far apart handles are (metres), and how many at most. */
  spacing?: number
  most?: number
  /** Whether hands stay outside the cloth. */
  hands?: boolean
  /** The garment's triangles, three point numbers each; null when every three points are one. */
  index?: ArrayLike<number> | null
  /** The skin the cloth meets, besides the solids (`contact.ts`). Null for the solids alone. */
  contact?: Contact | null
}

export type Contact = {
  /** The body's meshes, what lies over the garment (a belt, a cape) among them. */
  body: ReadonlyArray<WornMesh>
  /** The garments it is worn over. */
  beneath?: ReadonlyArray<WornMesh>
  /** Fewer points of the skin, for a phone. */
  light?: boolean
}

/**
 * ONE GARMENT'S CLOTH, whole: its handles, its solver and its drawing. Knows nothing of any engine. Each
 * frame, give it the bones' matrices (`step`), then have its points written (`draw`).
 */
export class Garment {
  readonly rig: ClothRig
  readonly sim: ClothSim
  readonly arms: Arms | null
  /** The solids, smallest first: where a hand presses cloth on a hip, it is the hip that has the last word. */
  readonly solids: BoneSolid[]
  /** The drawn points and normals, written by `draw`. */
  readonly position: Float32Array
  readonly normal: Float32Array | null
  /** Each solid's matrix, and each probe, this frame. */
  readonly solidsNow: Float32Array
  readonly probesNow: Float32Array
  /** The skin its handles are tied to: what lies over it first, what it lies on last. Empty without contact. */
  readonly ties: SurfaceTies[]
  /** Where it was last drawn, in the scene: what a garment worn over it meets. */
  readonly drawn: DrawnCloth
  private readonly bones: BoneSet
  private readonly skin: Skin
  private readonly normals: Float32Array | null
  private readonly smooth: SmoothDraw | null
  private readonly cover: Cover | null
  /** Seconds stepped since it was last drawn. */
  private waited = 0
  private readonly metre: number
  private readonly used: number[]
  /** The bones that only the skin it meets is moved by. */
  private readonly worn: number[]
  private readonly skinMatrix: Float32Array
  private readonly boneTurn: Float32Array
  private readonly base: Float32Array
  private readonly carried: Float32Array
  private readonly handles: Float32Array
  private unit = 1

  /** Null when nothing of the garment is free to move: leave it a skinned mesh. */
  static create(input: GarmentInput): Garment | null {
    const { bones, skin, freedom, metre = 1 } = input
    const held = Uint8Array.from(input.held)
    if (freedom) for (let i = 0; i < held.length; i += 1) if (freedom[i] < 1) held[i] = freedom[i] <= FREEDOM_HELD ? 1 : 0
    const unit = unitOf(bones, skin, input.world)
    const rig = buildClothRig(skin.points, skin.skinIndex, skin.skinWeight, held, {
      spacing: ((input.spacing ?? 0.036) * metre) / unit,
      most: input.most ?? 640,
      carrier: carriersOf(bones.names, bones.parents),
    })
    return rig.count < 3 || !rig.held.includes(0) ? null : new Garment(input, rig, unit)
  }

  private constructor(input: GarmentInput, rig: ClothRig, unit: number) {
    const { bones, skin, world, normals } = input
    const metre = input.metre ?? 1
    const fabric = { ...DEFAULT_FABRIC, ...input.fabric }
    this.bones = bones
    this.skin = skin
    this.normals = normals
    this.metre = metre
    this.unit = unit
    this.rig = rig
    this.solids = [...input.solids]
      .map((entry) => ({ entry, size: entry.solid.radius * scaleOf(world, entry.bone * 16) }))
      .sort((a, b) => a.size - b.size)
      .map(({ entry }) => entry)

    const found = findArms(bones, metre / unit)
    const arms = input.hands === false ? null : found
    const under = arms ? underArms(rig, bones, arms) : null
    this.arms = under ? arms : null
    this.probesNow = new Float32Array((this.arms?.count ?? 0) * PROBE)
    const { contact, index = null } = input
    this.ties = contact ? contactOf(rig, bones, { skin, normals, index }, contact.body, contact.beneath ?? [], found, under !== null, metre / unit, contact.light ?? false) : []
    this.sim = createClothSim(
      rig,
      { ...fabric, metre, g: input.g ?? 9.81, maxDistance: fabric.maxDistance * metre },
      this.solids.map(({ solid }) => solid),
      unit,
      handleFreedom(rig.count, rig.own, input.freedom ?? null),
      arms && under ? { under, solids: Uint8Array.from(this.solids, ({ bone }) => (isLowerArm(arms, bone) ? 1 : 0)), count: arms.count } : null,
      this.ties.length > 0 ? { ties: this.ties, solids: Uint8Array.from(this.solids, (entry) => (entry.skin ? 1 : 0)) } : null,
    )
    const places = new Float32Array(rig.count * 3)
    this.solids.forEach(({ bone }, c) => {
      for (let n = 0; n < rig.count; n += 1) toBone(bones.inverses, bone, rig.rest[n * 3], rig.rest[n * 3 + 1], rig.rest[n * 3 + 2], places, n * 3)
      this.sim.fit(c, places)
    })

    const used = new Set<number>()
    for (let k = 0; k < rig.shares.length; k += 1) if (rig.shares[k] > 0) used.add(rig.bones[k])
    this.used = [...used]
    const worn = new Set<number>()
    for (const { surface } of this.ties) for (const b of surface.bones) if (!used.has(b)) worn.add(b)
    this.worn = [...worn]
    this.skinMatrix = new Float32Array(bones.count * 16)
    this.boneTurn = new Float32Array(bones.count * 4)
    this.base = new Float32Array(rig.count * 3)
    this.carried = new Float32Array(rig.count * 4)
    this.handles = new Float32Array(rig.count * 16)
    this.solidsNow = new Float32Array(this.solids.length * 16)
    this.smooth = createSmoothDraw(rig, skin.points, normals)
    this.position = this.smooth?.position ?? new Float32Array(skin.points.length)
    this.normal = this.smooth ? this.smooth.normal : normals ? new Float32Array(normals.length) : null
    this.drawn = this.smooth ? { at: this.smooth.scene, normal: this.smooth.sceneNormal } : { at: new Float32Array(skin.points.length), normal: normals ? new Float32Array(normals.length) : null }
    this.cover = this.ties.length > 0 ? new Cover(rig, skin.points, index, this.ties, metre / unit, this.sim.pressed, contact?.light ? COVER_LIGHT : COVER_FULL) : null
  }

  /** Advances the cloth `dt` seconds to the pose `world` (each bone's matrix in the scene). `ground`: its height, if there is one. */
  step(dt: number, world: Float32Array, ground?: number): void {
    this.carry(world)
    for (const { surface } of this.ties) surface.pose(this.skinMatrix, false)
    this.waited += dt
    this.sim.step(dt, this.base, this.solidsNow, ground, this.arms ? this.probesNow : undefined)
  }

  /** Puts the cloth on the body, hanging and still: after a teleport or a cut to another clip. */
  reset(world: Float32Array, ground?: number): void {
    this.carry(world)
    for (const { surface } of this.ties) surface.pose(this.skinMatrix, true)
    this.cover?.forget()
    this.sim.reset(this.base, this.solidsNow, ground, this.arms ? this.probesNow : undefined)
  }

  /** Where the bones carry every handle now, and where the solids and the hands are. */
  private carry(world: Float32Array): void {
    const { rig, skinMatrix: e, boneTurn, base, carried, bones } = this
    this.solids.forEach(({ bone }, c) => this.solidsNow.set(world.subarray(bone * 16, bone * 16 + 16), c * 16))
    this.used.forEach((b, u) => {
      multiply(world, b * 16, bones.inverses, b * 16, e, b * 16)
      const scale = rotationOf(e, b * 16, boneTurn, b * 4)
      if (u === 0) this.unit = scale || 1
    })
    for (const b of this.worn) multiply(world, b * 16, bones.inverses, b * 16, e, b * 16)
    if (this.arms) readArms(this.arms, world, this.metre, this.unit, this.probesNow)
    for (let n = 0; n < rig.count; n += 1) {
      const rx = rig.rest[n * 3]
      const ry = rig.rest[n * 3 + 1]
      const rz = rig.rest[n * 3 + 2]
      let x = 0
      let y = 0
      let z = 0
      let qx = 0
      let qy = 0
      let qz = 0
      let qw = 0
      for (let k = n * CARRIED; k < n * CARRIED + CARRIED; k += 1) {
        const share = rig.shares[k]
        if (share <= 0) continue
        const b = rig.bones[k] * 16
        x += share * (e[b] * rx + e[b + 4] * ry + e[b + 8] * rz + e[b + 12])
        y += share * (e[b + 1] * rx + e[b + 5] * ry + e[b + 9] * rz + e[b + 13])
        z += share * (e[b + 2] * rx + e[b + 6] * ry + e[b + 10] * rz + e[b + 14])
        // The bones' turns, blended: each the same way round as those before it.
        const t = rig.bones[k] * 4
        const way = qx * boneTurn[t] + qy * boneTurn[t + 1] + qz * boneTurn[t + 2] + qw * boneTurn[t + 3] < 0 ? -share : share
        qx += way * boneTurn[t]
        qy += way * boneTurn[t + 1]
        qz += way * boneTurn[t + 2]
        qw += way * boneTurn[t + 3]
      }
      const size = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
      const whole = size > 1e-9
      base[n * 3] = x
      base[n * 3 + 1] = y
      base[n * 3 + 2] = z
      carried[n * 4] = whole ? qx / size : 0
      carried[n * 4 + 1] = whole ? qy / size : 0
      carried[n * 4 + 2] = whole ? qz / size : 0
      carried[n * 4 + 3] = whole ? qw / size : 1
    }
  }

  /** Writes `position` and `normal` from where the cloth is. `into`: the matrix from the scene to the space they are drawn in. */
  draw(into: Numbers): void {
    const { rig, sim, carried, handles: out, unit: s } = this
    for (let n = 0; n < rig.count; n += 1) {
      // A handle's whole turn: as the bones carry it, then as the cloth has turned from there.
      const ax = sim.turn[n * 4]
      const ay = sim.turn[n * 4 + 1]
      const az = sim.turn[n * 4 + 2]
      const aw = sim.turn[n * 4 + 3]
      const bx = carried[n * 4]
      const by = carried[n * 4 + 1]
      const bz = carried[n * 4 + 2]
      const bw = carried[n * 4 + 3]
      const x = ax * bw + aw * bx + ay * bz - az * by
      const y = ay * bw + aw * by + az * bx - ax * bz
      const z = az * bw + aw * bz + ax * by - ay * bx
      const w = aw * bw - ax * bx - ay * by - az * bz
      const o = n * 16
      out[o] = (1 - 2 * (y * y + z * z)) * s
      out[o + 1] = 2 * (x * y + w * z) * s
      out[o + 2] = 2 * (x * z - w * y) * s
      out[o + 4] = 2 * (x * y - w * z) * s
      out[o + 5] = (1 - 2 * (x * x + z * z)) * s
      out[o + 6] = 2 * (y * z + w * x) * s
      out[o + 8] = 2 * (x * z + w * y) * s
      out[o + 9] = 2 * (y * z - w * x) * s
      out[o + 10] = (1 - 2 * (x * x + y * y)) * s
      const rx = rig.rest[n * 3]
      const ry = rig.rest[n * 3 + 1]
      const rz = rig.rest[n * 3 + 2]
      out[o + 12] = sim.at[n * 3] - (out[o] * rx + out[o + 4] * ry + out[o + 8] * rz)
      out[o + 13] = sim.at[n * 3 + 1] - (out[o + 1] * rx + out[o + 5] * ry + out[o + 9] * rz)
      out[o + 14] = sim.at[n * 3 + 2] - (out[o + 2] * rx + out[o + 6] * ry + out[o + 10] * rz)
      out[o + 15] = 1
    }
    const { cover, waited } = this
    const settle = cover ? (scene: Float32Array) => cover.settle(scene, s, waited) : null
    this.waited = 0
    if (this.smooth) this.smooth.update(sim.at, out, into, settle)
    else {
      this.drawByHandles()
      settle?.(this.drawn.at)
      carryInto(into, this.drawn.at, this.drawn.normal, this.position, this.normal)
    }
  }

  /** A garment with no triangle in its net (a strap, a cord): each point follows its handles. */
  private drawByHandles(): void {
    const { rig, handles: all, normals } = this
    const { at: position, normal } = this.drawn
    const p = this.skin.points
    const m = new Float32Array(16)
    for (let i = 0; i < p.length / 3; i += 1) {
      m.fill(0)
      for (let k = i * NEAR; k < i * NEAR + NEAR; k += 1) for (let c = 0; c < 16; c += 1) m[c] += rig.weights[k] * all[rig.near[k] * 16 + c]
      for (let r = 0; r < 3; r += 1) {
        position[i * 3 + r] = m[r] * p[i * 3] + m[4 + r] * p[i * 3 + 1] + m[8 + r] * p[i * 3 + 2] + m[12 + r]
        if (normal && normals) normal[i * 3 + r] = m[r] * normals[i * 3] + m[4 + r] * normals[i * 3 + 1] + m[8 + r] * normals[i * 3 + 2]
      }
    }
  }

  /** 1 for each drawn point that only follows held handles: what a garment worn over this one is kept off. */
  heldPoints(): Uint8Array {
    const { rig } = this
    return Uint8Array.from({ length: rig.own.length }, (_, i) => {
      for (let k = i * NEAR; k < i * NEAR + NEAR; k += 1) if (rig.weights[k] > 0 && !rig.held[rig.near[k]]) return 0
      return 1
    })
  }
}

/** Scene units in one of the bind space's, by the bone that carries the garment's first point. */
export function unitOf(bones: BoneSet, skin: Skin, world: Numbers): number {
  let lead = 0
  for (let k = 1; k < 4; k += 1) if (skin.skinWeight[k] > skin.skinWeight[lead]) lead = k
  const m = new Float32Array(16)
  multiply(world, skin.skinIndex[lead] * 16, bones.inverses, skin.skinIndex[lead] * 16, m, 0)
  return scaleOf(m, 0) || 1
}
