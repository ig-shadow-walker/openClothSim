import { createCloth } from '../src/index.ts'
import { createCharacter, pose } from './character.ts'
import { FRAMES, MOTIONS_TIMED, RATE, ROUNDS } from './benchmark-scene.ts'

/** The three.js benchmark. `benchmark/unity` does the same frames in Unity: keep the two the same. */
const lines = ['handles   skin  points  solids  median ms  95% under ms  check']
const show = () => (document.querySelector('#results')!.textContent = lines.join('\n'))

const character = createCharacter()
// The first round is thrown away: the code is still being compiled.
for (let round = -1; round < ROUNDS.length; round += 1) {
  // The one thrown away has every part of the code in it.
  const { handles, skin } = ROUNDS[round < 0 ? 2 : round]
  await new Promise((resolve) => setTimeout(resolve, 50))
  for (const bone of character.bones.values()) bone.quaternion.identity()
  character.bones.get('Hips')!.position.set(0, 0.98, 0)
  const cloth = createCloth({ root: character.root, body: ['Body'], garments: [{ mesh: 'Dress', hold: ['top', 'chest', 'waist'] }], ground: 0, maxHandles: handles, skin })
  const { garment } = cloth.meshes[0]
  const times: number[] = []
  for (const motion of MOTIONS_TIMED) {
    pose(character, motion, 0)
    cloth.reset()
    for (let frame = 1; frame <= FRAMES; frame += 1) {
      pose(character, motion, frame / RATE)
      const start = performance.now()
      cloth.step(1 / RATE)
      times.push(performance.now() - start)
    }
  }
  times.sort((a, b) => a - b)
  const at = (share: number) => times[Math.floor(times.length * share)].toFixed(2)
  const check = garment.position.reduce((sum, v) => sum + v, 0)
  if (round >= 0) lines.push([garment.rig.count, skin, garment.position.length / 3, garment.solids.length, at(0.5), at(0.95), check.toFixed(1)].map((v, k) => String(v).padStart([7, 5, 6, 6, 9, 12, 5][k])).join('  '))
  cloth.dispose()
  show()
}
document.body.dataset.done = '1'
