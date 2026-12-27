/*
 * Writes the benchmark's scene (`scene.bytes`) for Unity: the three.js demo's character, and how its bones
 * stand in each frame. Run it from `threejs/`: `npm run benchmark:scene`.
 *
 * The file is numbers one after another, each list after its length (int32); names are text in lines.
 */
import { writeFileSync } from 'node:fs'
import { createCharacter, pose, type Character } from '../threejs/demo/character.ts'
import { FRAMES, MOTIONS_TIMED, RATE, ROUNDS, SKINS } from '../threejs/demo/benchmark-scene.ts'

const chunks: Buffer[] = []
const list = (bytes: Uint8Array, count: number) => chunks.push(Buffer.from(Int32Array.of(count).buffer), Buffer.from(bytes))
const floats = (values: ArrayLike<number>) => list(new Uint8Array(Float32Array.from(values).buffer), values.length)
const ints = (values: ArrayLike<number>) => list(new Uint8Array(Int32Array.from(values).buffer), values.length)

const character = createCharacter()
const bones = [...character.bones.values()]
const names = new TextEncoder().encode(bones.map((bone) => bone.name).join('\n'))
list(names, names.length)
ints(bones.map((bone) => bones.indexOf(bone.parent as never)))
floats(bones.flatMap((bone) => bone.position.toArray()))
floats(character.dress.skeleton.boneInverses.flatMap((m) => m.elements))
const mesh = ({ geometry }: Character['body']) => {
  for (const name of ['position', 'normal', 'skinWeight']) floats(geometry.getAttribute(name).array)
  ints(geometry.getAttribute('skinIndex').array)
  ints(geometry.index!.array)
}
mesh(character.body)
mesh(character.dress)

ints([MOTIONS_TIMED.length, FRAMES, RATE])
ints(ROUNDS.flatMap(({ handles, skin }) => [handles, SKINS.indexOf(skin)]))
const poses: number[] = []
for (const motion of MOTIONS_TIMED)
  for (let frame = 0; frame <= FRAMES; frame += 1) {
    pose(character, motion, frame / RATE)
    poses.push(...character.bones.get('Hips')!.position.toArray())
    for (const bone of bones) poses.push(...bone.quaternion.toArray())
  }
floats(poses)

const file = new URL('./scene.bytes', import.meta.url)
writeFileSync(file, Buffer.concat(chunks))
console.log(file.pathname)
