import { Group, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { createCharacter, MOTIONS, pose, type Character, type Motion } from '../demo/character.ts'
import { createCloth, type ClothOptions } from '../src/index.ts'
import { addBelt, addLining, kneeShowing, liningOut, longestStretch, roundLegs, throughBelt, throughLegs } from './measure.ts'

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

  it.each([[30, 'full'], [60, 'full'], [60, 'light'], [60, 'off']] as const)('covers a knee lifted fast, at %i frames a second: skin %s', (rate, skin) => {
    pose(character, 'High knees', 0)
    const cloth = dress({ skin })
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

  // With the skin, what is held may be lifted off it a little where the body bends into it.
  it.each([['off', 0.004], ['full', 0.012]] as const)('draws the held bodice where the skinned mesh has it: skin %s', (skin, most) => {
    pose(character, 'Walk', 0)
    const cloth = dress({ skin })
    play(cloth, character, 'Walk', 20)
    const [{ garment, source }] = cloth.meshes
    const v = new Vector3()
    for (let i = 0; i < COLS; i += 1) {
      source.getVertexPosition(i, v)
      expect(v.distanceTo(new Vector3().fromArray(garment.position, i * 3))).toBeLessThan(most)
    }
    cloth.dispose()
  })
})

describe('a garment made as a shell', () => {
  // The bones alone fold a little of it over itself at the hips: no more than that.
  it('keeps its lining as well inside it with the skin as without it', () => {
    const who = createCharacter(DETAIL)
    addLining(who.dress)
    const out = (skin: 'full' | 'light' | 'off') => {
      pose(who, 'High knees', 0)
      const cloth = createCloth({ root: who.root, body: ['Body'], ground: 0, skin, garments: [{ mesh: 'Dress', hold: ['top', 'chest', 'waist'] }] })
      let sum = 0
      play(cloth, who, 'High knees', 90, () => (sum += liningOut(cloth.meshes[0])))
      cloth.dispose()
      return sum / 90
    }
    const most = out('off') + 0.03
    expect(out('full')).toBeLessThan(most)
    expect(out('light')).toBeLessThan(most)
  })
})

describe('what lies over a garment', () => {
  it('stays over it: the skirt keeps under a belt that is part of the body', () => {
    const who = createCharacter(DETAIL)
    const belt = addBelt(who)
    const through = (skin: 'full' | 'light' | 'off') => {
      pose(who, 'Walk', 0)
      const cloth = createCloth({ root: who.root, body: ['Body', 'Belt'], ground: 0, skin, garments: [{ mesh: 'Dress', hold: ['top', 'chest'] }] })
      expect(cloth.meshes[0].garment.ties).toHaveLength(skin === 'off' ? 0 : 2)
      let sum = 0
      play(cloth, who, 'Walk', 90, () => (sum += throughBelt(who, belt, cloth.meshes[0])))
      cloth.dispose()
      return sum / 90
    }
    expect(through('off')).toBeGreaterThan(1)
    expect(through('light')).toBeLessThan(0.1)
    expect(through('full')).toBeLessThan(0.1)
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

  it('keeps cloth as far off a collider of your own with the skin as without it', () => {
    const nearest = (skin: 'full' | 'off') => {
      pose(character, 'Stand', 0)
      const cloth = dress({ skin, colliders: [{ bone: 'LeftUpLeg', start: [0.02, -0.2, 0.1], end: [0.02, -0.35, 0.1], radius: 0.07 }] })
      const { garment } = cloth.meshes[0]
      // All of its solids but the collider are the body's own.
      expect(garment.solids.filter((solid) => solid.skin)).toHaveLength(garment.solids.length - 1)
      play(cloth, character, 'Stand', 60)
      const bone = character.bones.get('LeftUpLeg')!
      const from = bone.localToWorld(new Vector3(0.02, -0.2, 0.1))
      const line = bone.localToWorld(new Vector3(0.02, -0.35, 0.1)).sub(from)
      let least = Infinity
      for (let n = 0; n < garment.rig.count; n += 1) {
        if (garment.rig.held[n]) continue
        const p = new Vector3().fromArray(garment.sim.at, n * 3).sub(from)
        const t = Math.min(1, Math.max(0, p.dot(line) / line.lengthSq()))
        least = Math.min(least, p.addScaledVector(line, -t).length())
      }
      cloth.dispose()
      return least
    }
    expect(nearest('full')).toBeGreaterThan(nearest('off') - 0.001)
  })

  it('says what is wrong with a mesh it cannot use', () => {
    expect(() => dress({ garments: [{ mesh: 'Coat' }] })).toThrow('nothing named "Coat"')
    expect(() => dress({ garments: [{ mesh: new Group() }] })).toThrow('no skinned mesh')
    expect(character.dress).toBeInstanceOf(SkinnedMesh)
  })
})
