/*
 * Runs the TypeScript cloth and writes down what went in and what came out (`recording.bin`), for the C#
 * and C++ runners to repeat and compare. Run it from `threejs/`: `npm run conformance`.
 *
 * The file is records one after another: the length of the name (uint32), the name, the kind of number
 * (uint32: 0 float32, 1 float64, 2 int32, 3 uint8, 4 text in lines), how many (uint32), and the numbers.
 */
import { writeFileSync } from 'node:fs'
import { bindUp, bodySolids, BoneSet, Garment, heldByRegion, isTrunk, multiply, solidsOver, unitOf, type Skin, type WornMesh } from '../threejs/src/core/index.ts'
import { createCharacter, pose, type Motion } from '../threejs/demo/character.ts'
import { addBelt, addLining } from '../threejs/test/measure.ts'

const chunks: Uint8Array[] = []
const KINDS = [Float32Array, Float64Array, Int32Array, Uint8Array] as const
type Data = Float32Array | Float64Array | Int32Array | Uint8Array

function write(name: string, data: Data | string[]) {
  const kind = Array.isArray(data) ? 4 : KINDS.findIndex((Type) => data instanceof Type)
  const bytes = Array.isArray(data) ? new TextEncoder().encode(data.join('\n')) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const label = new TextEncoder().encode(name)
  chunks.push(new Uint8Array(Uint32Array.of(label.length).buffer), label, new Uint8Array(Uint32Array.of(kind, Array.isArray(data) ? bytes.length : data.length).buffer), bytes.slice())
}

const character = createCharacter(0.5)
const { bones: named, body, dress, cape } = character
/* Something that lies over the dress, and the dress a shell, with a lining. */
const belt = addBelt(character)
addLining(dress)
const objects = [...named.values()]
const names = objects.map((bone) => bone.name)
const parents = objects.map((bone) => objects.indexOf(bone.parent as never))
const inverses = Float64Array.from(dress.skeleton.boneInverses.flatMap((m) => m.elements))

/* The body is bound in another space than the garments (moved, and twice as large): the set has to join them. */
const moved = Float64Array.from([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0.3, -0.2, 0.1, 1])
const back = Float64Array.from([0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, -0.15, 0.1, -0.05, 1])
const bodyInverses = new Float64Array(inverses.length)
for (let b = 0; b < names.length; b += 1) multiply(inverses, b * 16, back, 0, bodyInverses, b * 16)

const skinOf = (mesh: typeof body, place = (v: number, _axis: number) => v): Skin => ({
  points: Float32Array.from(mesh.geometry.getAttribute('position').array, (v, i) => place(v, i % 3)),
  skinIndex: Int32Array.from(mesh.geometry.getAttribute('skinIndex').array),
  skinWeight: Float32Array.from(mesh.geometry.getAttribute('skinWeight').array),
})
const skins = { body: skinOf(body, (v, axis) => v * 2 + moved[12 + axis]), dress: skinOf(dress), cape: skinOf(cape), bare: skinOf(body), belt: skinOf(belt) }
/* `bare`: the body again, where the garments are bound: the skin they meet. */
const meshes = { dress, cape, bare: body, belt }
const normalsOf = (mesh: typeof body) => Float32Array.from(mesh.geometry.getAttribute('normal').array)
const trianglesOf = (mesh: typeof body) => Int32Array.from(mesh.geometry.index!.array)
const normals = { dress: normalsOf(dress), cape: normalsOf(cape) }
/* Painted: partly held in a band under the hips. */
const freedom = Float32Array.from({ length: skins.dress.points.length / 3 }, (_, i) => {
  const y = skins.dress.points[i * 3 + 1]
  return y > 0.7 && y < 0.92 ? (y > 0.9 ? 0 : 0.4) : 1
})

write('names', names)
write('parents', Int32Array.from(parents))
write('inverses', inverses)
write('bodyInverses', bodyInverses)
for (const [name, skin] of Object.entries(skins)) {
  write(`${name}.points`, skin.points)
  write(`${name}.index`, skin.skinIndex as Int32Array)
  write(`${name}.weight`, skin.skinWeight as Float32Array)
}
for (const [name, mesh] of Object.entries(meshes)) {
  write(`${name}.normals`, normalsOf(mesh))
  write(`${name}.triangles`, trianglesOf(mesh))
}
write('dress.freedom', freedom)

const FABRIC = { stiffness: 0.85, bending: 0.2, damping: 0.15, friction: 0.3, gravity: 1, maxDistance: 0 }
const fabric = Object.fromEntries(Object.entries(FABRIC).map(([key, value]) => [key, Math.fround(value)]))

const worldNow = () => {
  character.root.updateMatrixWorld(true)
  return Float32Array.from(objects.flatMap((bone) => bone.matrixWorld.elements))
}
const upOf = (set: BoneSet, world: Float32Array) => {
  const trunk = Math.max(0, set.names.findIndex(isTrunk))
  const m = new Float64Array(16)
  multiply(world, trunk * 16, set.inverses, trunk * 16, m, 0)
  return bindUp(m)
}

/* THE CASES: motions, each with how long its frames are; one frame is a slow one, one of them a jump. `skin`: how the real skin is met. */
const CASES: Array<{ name: string; motion: Motion; frames: number; painted: boolean; skin: 'full' | 'light' | 'off' }> = [
  { name: 'walk', motion: 'Walk', frames: 90, painted: false, skin: 'full' },
  { name: 'knees', motion: 'High knees', frames: 90, painted: false, skin: 'light' },
  { name: 'hands', motion: 'Hands on dress', frames: 90, painted: false, skin: 'full' },
  { name: 'spin', motion: 'Spin', frames: 60, painted: true, skin: 'off' },
]
const EVERY = 15
write('cases', CASES.map(({ name }) => name))

for (const { name, motion, frames, painted, skin } of CASES) {
  pose(character, motion, 0)
  const worlds = [worldNow()]
  const times = [0]
  let time = 0
  for (let frame = 1; frame <= frames; frame += 1) {
    const dt = frame === 40 ? 0.1 : 1 / 60
    time += dt
    pose(character, motion, time)
    character.root.position.x = motion === 'Walk' && frame >= 70 ? 2 : 0
    worlds.push(worldNow())
    times.push(dt)
  }
  character.root.position.x = 0
  write(`${name}.painted`, Uint8Array.of(painted ? 1 : 0))
  write(`${name}.skin`, Int32Array.of(['off', 'light', 'full'].indexOf(skin)))
  write(`${name}.times`, Float64Array.from(times))
  write(`${name}.worlds`, Float32Array.from(worlds.flatMap((world) => [...world])))

  const bodySet = new BoneSet()
  bodySet.addSkin(names, names, bodyInverses)
  parents.forEach((parent, b) => (bodySet.parents[b] = parent))
  const solids = bodySolids(bodySet, skins.body, 1 / unitOf(bodySet, skins.body, worlds[0]), upOf(bodySet, worlds[0]))
  write(`${name}.solidBones`, Int32Array.from(solids, ({ bone }) => bone))
  write(`${name}.solidReach`, Float32Array.from(solids.flatMap(({ solid }) => [...solid.reach])))

  /* Each is put on and drawn before the next is made: a garment worn over a cloth one meets it where it is drawn. */
  const worn: Array<{ part: 'dress' | 'cape'; toBind: Float64Array; held: Uint8Array; garment: Garment; at: number[] }> = []
  const bodyMeshes = (['bare', 'belt'] as const).map((part): WornMesh => ({ skin: skins[part], normals: normalsOf(meshes[part]), index: trianglesOf(meshes[part]) }))
  for (const part of ['dress', 'cape'] as const) {
    const set = new BoneSet()
    set.addSkin(names, names, inverses)
    const { toBind } = set.addSkin(names, names, bodyInverses)
    parents.forEach((parent, b) => (set.parents[b] = parent))
    const held = heldByRegion(names, skins[part], part === 'dress' ? ['top', 'chest', 'waist'] : ['top'], part === 'dress' ? 0.12 : 0.06, upOf(set, worlds[0]))
    const under = worn.length > 0 ? worn[0].garment : null
    const garment: Garment = Garment.create({
      bones: set,
      world: worlds[0],
      skin: skins[part],
      normals: normals[part],
      held,
      freedom: painted && part === 'dress' ? freedom : null,
      solids: solidsOver(set, solids, under ? [{ skin: skins.dress, use: under.heldPoints() }] : []),
      fabric,
      index: trianglesOf(meshes[part]),
      contact:
        skin === 'off'
          ? null
          : { body: bodyMeshes, beneath: under ? [{ skin: skins.dress, normals: normals.dress, index: trianglesOf(dress), drawn: under.drawn }] : [], light: skin === 'light' },
    })!
    garment.reset(worlds[0], 0)
    garment.draw(back)
    worn.push({ part, toBind, held, garment, at: [...garment.sim.at] })
  }
  for (let frame = 1; frame <= frames; frame += 1) {
    for (const { garment, at } of worn) {
      garment.step(times[frame], worlds[frame], 0)
      garment.draw(back)
      if (frame % EVERY === 0) at.push(...garment.sim.at)
    }
  }
  for (const { part, toBind, held, garment, at } of worn) {
    const { rig, ties } = garment
    write(`${name}.${part}.toBind`, toBind)
    write(`${name}.${part}.held`, held)
    write(`${name}.${part}.edges`, Int32Array.from(rig.edges))
    write(`${name}.${part}.rest`, rig.rest)
    write(`${name}.${part}.along`, rig.along)
    write(`${name}.${part}.near`, Int32Array.from(rig.near))
    write(`${name}.${part}.weights`, rig.weights)
    write(`${name}.${part}.probes`, garment.probesNow)
    /* The skin it meets: the points of each surface, which way they face (as bound, and in the last frame), and which of them each handle was made over. */
    write(`${name}.${part}.surface`, Float32Array.from(ties.flatMap(({ surface }) => [...surface.rest])))
    write(`${name}.${part}.facing`, Float32Array.from(ties.flatMap(({ surface }) => [...surface.restNormal])))
    write(`${name}.${part}.turned`, Float32Array.from(ties.flatMap(({ surface }) => [...surface.normal])))
    write(`${name}.${part}.beside`, Int32Array.from(ties.flatMap(({ surface }) => [...surface.beside])))
    write(`${name}.${part}.made`, Int32Array.from(ties.flatMap(({ made }) => [...made])))
    write(`${name}.${part}.off`, Float32Array.from(ties.flatMap(({ off }) => [...off])))
    write(`${name}.${part}.over`, Int32Array.from(ties.flatMap(({ now }) => [...now])))
    write(`${name}.${part}.at`, Float32Array.from(at))
    write(`${name}.${part}.position`, garment.position)
    write(`${name}.${part}.normal`, garment.normal!)
  }
}

const file = new URL('./recording.bin', import.meta.url)
const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
writeFileSync(file, Buffer.concat(chunks))
console.log(`${file.pathname}: ${(size / 1e6).toFixed(1)} MB, ${CASES.length} motions`)
