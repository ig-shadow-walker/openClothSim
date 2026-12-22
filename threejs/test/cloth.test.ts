import { Group, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { createCharacter, MOTIONS, pose, type Character, type Motion } from '../demo/character.ts'
import { createCloth, type ClothOptions } from '../src/index.ts'
import { kneeShowing, longestStretch, roundLegs, throughLegs } from './measure.ts'

const DETAIL = 0.5
const COLS = 72
const character = createCharacter(DETAIL)

const dress = (more: Partial<ClothOptions> = {}) =>
  createCloth({ root: character.root, body: ['Body'], ground: 0, garments: [{ mesh: 'Dress', hold: ['top', 'chest', 'waist'] }], ...more })

function play(cloth: ReturnType<typeof createCloth>, who: Character, motion: Motion, frames: number, each: () => void = () => {}) {
  for (let frame = 1; frame <= frames; frame += 1) {
    pose(who, motion, frame / 60)
    cloth.step(1 / 60)
    each()
  }
}

describe('a dress on a moving body', () => {
  it.each(MOTIONS)('stays whole, round both legs and out of them: %s', (motion) => {
    pose(character, motion, 0)
    const cloth = dress()
    const [mesh] = cloth.meshes
    play(cloth, character, motion, 150, () => {
      expect(mesh.garment.position.every(Number.isFinite)).toBe(true)
      expect(throughLegs(character, mesh)).toBe(0)
      expect(roundLegs(character, mesh, COLS)).toEqual([1, 1])
    })
    expect(longestStretch(mesh)).toBeLessThan(2.5)
    cloth.dispose()
  })

  it.each([30, 60])('covers a knee lifted fast, at %i frames a second', (rate) => {
    pose(character, 'High knees', 0)
    const cloth = dress()
    for (let frame = 1; frame <= rate * 1.5; frame += 1) {
      pose(character, 'High knees', frame / rate)
      cloth.step(1 / rate)
      if (frame % (rate / 15) === 0) expect(kneeShowing(character, cloth.meshes[0])).toBeLessThan(0.002)
    }
    cloth.dispose()
  })

  it('swings: it is not where the bones alone would have it', () => {
    pose(character, 'Spin', 0)
    const cloth = dress()
    const [{ garment }] = cloth.meshes
    const start = garment.sim.at.slice()
    play(cloth, character, 'Spin', 40)
    let most = 0
    for (let i = 0; i < start.length; i += 1) most = Math.max(most, Math.abs(garment.sim.at[i] - start[i]))
    expect(most).toBeGreaterThan(0.05)
    cloth.dispose()
  })

  it('draws the held bodice exactly where the skinned mesh has it', () => {
    pose(character, 'Walk', 0)
    const cloth = dress()
    play(cloth, character, 'Walk', 20)
    const [{ garment, source }] = cloth.meshes
    const v = new Vector3()
    for (let i = 0; i < COLS; i += 1) {
      source.getVertexPosition(i, v)
      expect(v.distanceTo(new Vector3().fromArray(garment.position, i * 3))).toBeLessThan(0.004)
    }
    cloth.dispose()
  })
})

describe('createCloth', () => {
  it('draws its own mesh in place of the garment, and gives the garment back when disposed', () => {
    const before = character.root.children.length
    const cloth = dress()
    expect(character.dress.visible).toBe(false)
    expect(character.root.children).toHaveLength(before + 1)
    cloth.dispose()
    expect(character.dress.visible).toBe(true)
    expect(character.root.children).toHaveLength(before)
  })

  it('is the same cloth on a character of another size, given its metre', () => {
    const run = (scale: number) => {
      const parent = new Group()
      parent.scale.setScalar(scale)
      parent.add(character.root)
      pose(character, 'Walk', 0)
      const cloth = dress({ metre: scale })
      play(cloth, character, 'Walk', 30)
      const out = cloth.meshes[0].garment.position.slice()
      cloth.dispose()
      character.root.removeFromParent()
      return out
    }
    const [one, large] = [run(1), run(4)]
    let most = 0
    for (let i = 0; i < one.length; i += 1) most = Math.max(most, Math.abs(one[i] - large[i]))
    expect(most).toBeLessThan(0.01)
  })

  it('holds what is pinned or painted, and leaves out a garment held all over', () => {
    const { geometry } = character.dress
    const total = geometry.getAttribute('position').count
    const all = dress({ garments: [{ mesh: 'Dress', pinned: Array.from({ length: total }, (_, i) => i) }] })
    expect(all.meshes).toHaveLength(0)
    expect(character.dress.visible).toBe(true)
    all.dispose()
  })

  it('keeps a cape off the bodice it is worn over', () => {
    pose(character, 'Stand', 0)
    const cloth = dress({ garments: [{ mesh: 'Dress', hold: ['top', 'chest', 'waist'] }, { mesh: 'Cape', hold: ['top'], top: 0.06, over: ['Dress'] }] })
    expect(cloth.meshes.map(({ source }) => source.name).sort()).toEqual(['Cape', 'Dress'])
    play(cloth, character, 'Stand', 60)
    const at = (name: string) => cloth.meshes.find(({ source }) => source.name === name)!.garment.position
    // At chest height, down the middle of the back.
    const back = (points: Float32Array) => {
      let z = Infinity
      for (let i = 0; i < points.length; i += 3) if (Math.abs(points[i]) < 0.04 && Math.abs(points[i + 1] - 1.25) < 0.03 && points[i + 2] < 0) z = Math.min(z, points[i + 2])
      return z
    }
    expect(back(at('Cape'))).toBeLessThan(back(at('Dress')))
    cloth.dispose()
  })

  it('says what is wrong with a mesh it cannot use', () => {
    expect(() => dress({ garments: [{ mesh: 'Coat' }] })).toThrow('nothing named "Coat"')
    expect(() => dress({ garments: [{ mesh: new Group() }] })).toThrow('no skinned mesh')
    expect(character.dress).toBeInstanceOf(SkinnedMesh)
  })
})
