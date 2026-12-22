import { Bone, Object3D, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { BoneSet, CARRIED, findArms, isLowerArm, PROBE, readArms, underArms, type ClothRig } from '../src/core/index.ts'

/** A body 1.8 m tall, its arms hanging a little out: the bones every biped has, under one tool's names. */
function body(name: (part: string, side: string) => string, fingers = true) {
  const root = new Object3D()
  const bones: Array<Bone> = []
  const make = (label: string, parent: Object3D, x: number, y: number, z = 0) => {
    const bone = new Bone()
    bone.name = label
    parent.add(bone)
    bone.updateMatrixWorld(true)
    bone.position.copy(parent.worldToLocal(new Vector3(x, y, z)))
    bone.updateMatrixWorld(true)
    bones.push(bone)
    return bone
  }
  const hips = make(name('hips', ''), root, 0, 1)
  const spine = make(name('spine', ''), hips, 0, 1.2)
  make(name('head', ''), spine, 0, 1.6)
  for (const [side, s] of [['L', 1], ['R', -1]] as const) {
    const thigh = make(name('thigh', side), hips, 0.1 * s, 0.95)
    const shin = make(name('shin', side), thigh, 0.1 * s, 0.5)
    make(name('foot', side), shin, 0.1 * s, 0.08)
    const upper = make(name('upper', side), spine, 0.2 * s, 1.4)
    const lower = make(name('lower', side), upper, 0.26 * s, 1.15)
    const hand = make(name('hand', side), lower, 0.32 * s, 0.9)
    if (!fingers) continue
    const index = make(name('index1', side), hand, 0.34 * s, 0.82)
    make(name('index2', side), index, 0.35 * s, 0.78)
  }
  root.updateMatrixWorld(true)
  const set = new BoneSet()
  set.addSkin(bones, bones.map((bone) => bone.name), bones.flatMap((bone) => bone.matrixWorld.clone().invert().elements))
  bones.forEach((bone, b) => (set.parents[b] = set.indexOf(bone.parent)))
  return { root, bones, set }
}

const MIXAMO: Record<string, string> = { hips: 'Hips', spine: 'Spine', head: 'Head', thigh: 'UpLeg', shin: 'Leg', foot: 'Foot', upper: 'Arm', lower: 'ForeArm', hand: 'Hand', index1: 'HandIndex1', index2: 'HandIndex2' }
const HUMANOID: Record<string, string> = { hips: 'Hips', spine: 'Spine', head: 'Head', thigh: 'UpperLeg', shin: 'LowerLeg', foot: 'Foot', upper: 'UpperArm', lower: 'LowerArm', hand: 'Hand', index1: 'IndexProximal', index2: 'IndexDistal' }
const UNREAL: Record<string, string> = { hips: 'pelvis', spine: 'spine_01', head: 'head', thigh: 'thigh', shin: 'calf', foot: 'foot', upper: 'upperarm', lower: 'lowerarm', hand: 'hand', index1: 'index_01', index2: 'index_02' }
const NAMES = {
  mixamo: (part: string, side: string) => `mixamorig${side === 'L' ? 'Left' : side === 'R' ? 'Right' : ''}${MIXAMO[part]}`,
  humanoid: (part: string, side: string) => `${side === 'L' ? 'Left_' : side === 'R' ? 'Right_' : ''}${HUMANOID[part]}`,
  unreal: (part: string, side: string) => `${UNREAL[part]}${side ? `_${side.toLowerCase()}` : ''}`,
}

/** Loose handles, `places` metres, all carried by bone `by`. */
function handles(places: Array<[number, number, number]>, by: (n: number) => number): ClothRig {
  const count = places.length
  const bones = new Uint16Array(count * CARRIED)
  const shares = new Float32Array(count * CARRIED)
  for (let n = 0; n < count; n += 1) {
    bones[n * CARRIED] = by(n)
    shares[n * CARRIED] = 1
  }
  return { count, rest: Float32Array.from(places.flat()), bones, shares, held: new Uint8Array(count) } as unknown as ClothRig
}

describe('the arms of a body, for its cloth', () => {
  it.each(Object.entries(NAMES))('are found by %s names, fingers and all', (_, name) => {
    const { set } = body(name)
    const arms = findArms(set, 1)!
    expect(arms.arms).toHaveLength(2)
    // Three down the forearm, and three for the finger.
    expect(arms.count).toBe(12)
    // Each leg's two bones, and the trunk last.
    expect(arms.core).toHaveLength(5)
    expect(arms.arms[0].bones.size).toBe(5)
  })

  it('have a palm where a hand has no fingers', () => {
    const arms = findArms(body(NAMES.mixamo, false).set, 1)!
    expect(arms.count).toBe(10)
  })

  it('are none on a body with no hands', () => {
    const { set } = body((part, side) => (part === 'hand' ? `paw${side}` : `${part}${side}`), false)
    expect(findArms(set, 1)).toBeNull()
  })

  it('point out of the body at every probe', () => {
    const { root, bones, set } = body(NAMES.mixamo)
    const arms = findArms(set, 1)!
    root.position.z = 5
    root.updateMatrixWorld(true)
    const now = new Float32Array(arms.count * PROBE)
    readArms(arms, bones.flatMap((bone) => bone.matrixWorld.elements), 1, 1, now)
    for (let c = 0; c < arms.count; c += 1) {
      const [x, , z, dx, dy, dz, radius] = now.subarray(c * PROBE, (c + 1) * PROBE)
      expect(Math.hypot(dx, dy, dz)).toBeCloseTo(1, 4)
      expect(Math.sign(dx)).toBe(Math.sign(x))
      expect(Math.abs(dx)).toBeGreaterThan(0.85)
      expect(z).toBeCloseTo(5, 5)
      expect(radius).toBeGreaterThan(0.005)
    }
  })

  it('stand in for the solids of the forearm and the hand, not of the upper arm or a leg', () => {
    const { bones, set } = body(NAMES.mixamo)
    const arms = findArms(set, 1)!
    const is = (name: string) => isLowerArm(arms, bones.findIndex((bone) => bone.name === `mixamorig${name}`))
    expect([is('LeftForeArm'), is('RightHand'), is('LeftHandIndex2')]).toEqual([true, true, true])
    expect([is('LeftArm'), is('LeftLeg'), is('Hips')]).toEqual([false, false, false])
  })

  it('stay outside a skirt, but not their own sleeve', () => {
    const { bones, set } = body(NAMES.mixamo)
    const arms = findArms(set, 1)!
    const hips = bones.findIndex((bone) => bone.name === 'mixamorigHips')
    const lower = bones.findIndex((bone) => bone.name === 'mixamorigLeftForeArm')
    const skirt = Array.from({ length: 24 }, (_, i): [number, number, number] => [0.2 * Math.cos(i), 0.9, 0.2 * Math.sin(i)])
    const rig = handles([...skirt, [0.33, 1, 0]], (n) => (n < 24 ? hips : lower))
    const under = underArms(rig, set, arms)!
    expect([...under.subarray(0, 24)].every((v) => v === 1)).toBe(true)
    expect(under[24]).toBe(0)
  })

  it('stay under a closed cloak worn over them', () => {
    const { bones, set } = body(NAMES.mixamo)
    const arms = findArms(set, 1)!
    const spine = bones.findIndex((bone) => bone.name === 'mixamorigSpine')
    const cloak = Array.from({ length: 96 }, (_, i): [number, number, number] => {
      const turn = ((i % 24) / 24) * Math.PI * 2
      return [0.38 * Math.cos(turn), 0.9 + 0.08 * Math.floor(i / 24), 0.38 * Math.sin(turn)]
    })
    expect(underArms(handles(cloak, () => spine), set, arms)).toBeNull()
  })
})
