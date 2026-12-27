import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Matrix4, Mesh, type Bone, type Object3D, type SkinnedMesh } from 'three'
import { bodySolids, solidsOver, type Skin } from './core/body.ts'
import { BoneSet, isTrunk } from './core/bones.ts'
import type { WornMesh } from './core/contact.ts'
import { Garment, unitOf, type Fabric } from './core/garment.ts'
import { bindUp, heldByRegion, type HoldRegion } from './core/hold.ts'
import { multiply } from './core/matrix.ts'
import { solidFromCapsule, solidFromPoints, type BoneSolid } from './core/solids.ts'

/** The mesh attribute a painted freedom is read from: `_CLOTH_FREEDOM` in a glTF file. */
export const FREEDOM_ATTRIBUTE = '_cloth_freedom'

/** A mesh, a group of them, or the name of either under `root`. */
export type MeshRef = Object3D | string

export type GarmentOptions = {
  /** The garment: a skinned mesh, or a group holding some. */
  mesh: MeshRef
  fabric?: Partial<Fabric>
  /** The body regions the garment is held at. `['top']` when left out. */
  hold?: HoldRegion[]
  /** The share of the garment's height that `top` holds. 0.12 when left out. */
  top?: number
  /** More points to hold, by vertex number (the garment's first mesh). */
  pinned?: ArrayLike<number>
  /** What this garment is worn over, besides the body. */
  over?: MeshRef[]
}

export type ColliderOptions =
  | { bone: string; points: ArrayLike<number> }
  | { bone: string; start: ArrayLike<number>; end: ArrayLike<number>; radius: number }

export type ClothOptions = {
  /** The character: every bone and mesh is looked for under it, and the cloth is drawn in it. */
  root: Object3D
  garments: GarmentOptions[]
  /** What of the character is its body. Every other skinned mesh under `root` when left out. */
  body?: MeshRef[]
  /** Solids of your own, in their bone's space: a hull's points (three numbers each) or a capsule. Added to the body's. */
  colliders?: ColliderOptions[]
  /** Scene units in a metre. 1 when left out; for a character of another size, its height over 1.8. */
  metre?: number
  /** The height of the ground in the scene. No ground when left out. */
  ground?: number
  /** Metres per second squared. 9.81 when left out. */
  gravity?: number
  /** Whether hands stay outside the cloth. True when left out. */
  hands?: boolean
  /** How the cloth meets the body's real skin, besides its solids. `full` when left out. */
  skin?: SkinContact
  /** How far apart the simulated handles are, in metres (0.036), and how many a mesh has at most (640). */
  spacing?: number
  maxHandles?: number
}

/**
 * `full`: cloth stays off the skin as it is bent now, and under what lies over it (a belt, a cape), and what is
 * drawn is looked at once more against both. `light`: the same with fewer points, for phones. `off`: only the
 * solids: the fastest, and skin can show where a joint bends out of its solid.
 */
export type SkinContact = 'full' | 'light' | 'off'

export type ClothMesh = {
  /** The garment's own mesh, hidden while its cloth runs. */
  source: SkinnedMesh
  /** The mesh drawn in its place. */
  drawn: Mesh
  garment: Garment
}

export type Cloth = {
  /** The garments that are running. A mesh held all over is not here: it stays a skinned mesh. */
  readonly meshes: ReadonlyArray<ClothMesh>
  /** The ground's height in the scene; undefined for none. */
  ground: number | undefined
  /** Advances the cloth. Call it after the animation mixer, once a frame. */
  step: (delta: number) => void
  /** Puts the cloth back on the body, hanging and still: after a teleport or a cut to another clip. */
  reset: () => void
  /** Takes the cloth out and shows the garments' own meshes again. */
  dispose: () => void
}

const isSkinned = (node: Object3D): node is SkinnedMesh => (node as SkinnedMesh).isSkinnedMesh === true && Boolean((node as SkinnedMesh).skeleton)

/** The skinned meshes at a reference. */
function meshesOf(root: Object3D, ref: MeshRef): SkinnedMesh[] {
  const node = typeof ref === 'string' ? root.getObjectByName(ref) : ref
  if (!node) throw new Error(`open-cloth-sim: nothing named "${String(ref)}" under the root.`)
  const found: SkinnedMesh[] = []
  node.traverse((child) => {
    if (isSkinned(child)) found.push(child)
  })
  if (found.length === 0) throw new Error(`open-cloth-sim: "${node.name}" has no skinned mesh. Cloth needs a garment with skin weights.`)
  return found
}

/** Adds a mesh's bones to `bones` and reads its points into their bind space, and its normals if it has any. */
function skinOf(bones: BoneSet, mesh: SkinnedMesh): Skin & { normals: Float32Array | null } {
  const { skeleton, geometry } = mesh
  const inverses = new Float64Array(skeleton.bones.length * 16)
  skeleton.boneInverses.forEach((inverse, b) => inverses.set(inverse.elements, b * 16))
  const { map, toBind } = bones.addSkin(skeleton.bones, skeleton.bones.map((bone) => bone.name), inverses)
  const m = new Float64Array(16)
  multiply(toBind, 0, mesh.bindMatrix.elements, 0, m, 0)

  const position = geometry.getAttribute('position')
  const index = geometry.getAttribute('skinIndex')
  const weight = geometry.getAttribute('skinWeight')
  const normal = geometry.getAttribute('normal') ?? null
  const total = position.count
  const points = new Float32Array(total * 3)
  const normals = normal ? new Float32Array(total * 3) : null
  const skinIndex = new Uint32Array(total * 4)
  const skinWeight = new Float32Array(total * 4)
  for (let i = 0; i < total; i += 1) {
    const x = position.getX(i)
    const y = position.getY(i)
    const z = position.getZ(i)
    for (let r = 0; r < 3; r += 1) points[i * 3 + r] = m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]
    if (normal && normals) {
      const nx = normal.getX(i)
      const ny = normal.getY(i)
      const nz = normal.getZ(i)
      for (let r = 0; r < 3; r += 1) normals[i * 3 + r] = m[r] * nx + m[4 + r] * ny + m[8 + r] * nz
      const size = Math.hypot(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2]) || 1
      for (let r = 0; r < 3; r += 1) normals[i * 3 + r] /= size
    }
    let sum = 0
    for (let k = 0; k < 4; k += 1) {
      const share = Math.max(0, weight.getComponent(i, k))
      skinIndex[i * 4 + k] = share > 0 ? map[index.getComponent(i, k)] : 0
      skinWeight[i * 4 + k] = share
      sum += share
    }
    if (sum > 0) for (let k = 0; k < 4; k += 1) skinWeight[i * 4 + k] /= sum
    else skinWeight[i * 4] = 1
  }
  return { points, normals, skinIndex, skinWeight }
}

/** The bones of a set as three.js has them, in the set's order, with each one's parent written to the set. */
function linkParents(bones: BoneSet, objects: Object3D[]): void {
  objects.forEach((object, n) => {
    let up = object.parent
    while (up && bones.indexOf(up) < 0) up = up.parent
    bones.parents[n] = up ? bones.indexOf(up) : -1
  })
}

function objectsOf(bones: BoneSet, meshes: ReadonlyArray<SkinnedMesh>): Object3D[] {
  const out: Object3D[] = []
  for (const mesh of meshes) mesh.skeleton.bones.forEach((bone: Bone) => (out[bones.indexOf(bone)] = bone))
  return out
}

function readWorld(objects: ReadonlyArray<Object3D>, out: Float32Array): Float32Array {
  objects.forEach((object, n) => out.set(object.matrixWorld.elements, n * 16))
  return out
}

function join(skins: ReadonlyArray<Skin>): Skin {
  const total = skins.reduce((sum, skin) => sum + skin.points.length / 3, 0)
  const out = { points: new Float32Array(total * 3), skinIndex: new Uint32Array(total * 4), skinWeight: new Float32Array(total * 4) }
  let at = 0
  for (const skin of skins) {
    out.points.set(skin.points, at * 3)
    out.skinIndex.set(skin.skinIndex, at * 4)
    out.skinWeight.set(skin.skinWeight, at * 4)
    at += skin.points.length / 3
  }
  return out
}

/** Makes the garments of a character move as cloth. The character may be in any pose; its bind pose is what the cloth is made in. */
export function createCloth(options: ClothOptions): Cloth {
  const { root, metre = 1, skin: contact = 'full' } = options
  root.updateWorldMatrix(true, true)
  const wanted = options.garments.map((garment) => ({ garment, meshes: meshesOf(root, garment.mesh) }))
  const over = new Map(options.garments.map((garment) => [garment, (garment.over ?? []).flatMap((ref) => meshesOf(root, ref))]))
  const notBody = new Set([...wanted.flatMap(({ meshes }) => meshes), ...[...over.values()].flat()])
  const body = options.body
    ? options.body.flatMap((ref) => meshesOf(root, ref))
    : (() => {
        const found: SkinnedMesh[] = []
        root.traverse((node) => {
          if (isSkinned(node) && !notBody.has(node)) found.push(node)
        })
        return found
      })()

  /* THE BODY'S SOLIDS, in their own bones' space: the same whatever space a garment was bound in. */
  const solids: Array<Omit<BoneSolid, 'bone'> & { bone: Object3D }> = []
  if (body.length > 0) {
    const bones = new BoneSet()
    const skin = join(body.map((mesh) => skinOf(bones, mesh)))
    const objects = objectsOf(bones, body)
    linkParents(bones, objects)
    const world = readWorld(objects, new Float32Array(objects.length * 16))
    for (const entry of bodySolids(bones, skin, metre / unitOf(bones, skin, world), upOf(bones, world))) solids.push({ ...entry, bone: objects[entry.bone] })
  }
  for (const collider of options.colliders ?? []) {
    const bone = root.getObjectByName(collider.bone)
    if (!bone) throw new Error(`open-cloth-sim: no bone named "${collider.bone}" for a collider.`)
    solids.push({ bone, solid: 'points' in collider ? solidFromPoints(collider.points) : solidFromCapsule(collider.start, collider.end, collider.radius) })
  }

  /* THE GARMENTS, those worn underneath first: one over another meets the lower one where it was just drawn. */
  const made = new Map<SkinnedMesh, Garment | null>()
  const running: Array<ClothMesh & { objects: Object3D[]; world: Float32Array }> = []
  const layerOf = (entry: (typeof wanted)[number], past: ReadonlyArray<unknown> = []): number =>
    past.includes(entry)
      ? 0
      : wanted.reduce((most, other) => (other.meshes.some((mesh) => over.get(entry.garment)!.includes(mesh)) ? Math.max(most, layerOf(other, [...past, entry]) + 1) : most), 0)
  const order = wanted.map((entry) => ({ ...entry, layer: layerOf(entry) })).sort((a, b) => a.layer - b.layer)
  for (const { garment, meshes } of order) {
    meshes.forEach((source, part) => {
      const { geometry } = source
      const bones = new BoneSet()
      if (!geometry.getAttribute('normal')) geometry.computeVertexNormals()
      const skin = skinOf(bones, source)
      const beneath = over.get(garment)!
      const others = [...body, ...beneath]
      // The body's bones too: a skirt is often skinned to the hips alone, and the legs still push it.
      const met = others.map((mesh): WornMesh => {
        const { normals, ...points } = skinOf(bones, mesh)
        return { skin: points, normals, index: mesh.geometry.index?.array ?? null, drawn: made.get(mesh)?.drawn ?? null }
      })
      const worn = met.slice(body.length)
      const objects = objectsOf(bones, [source, ...others])
      linkParents(bones, objects)
      const world = readWorld(objects, new Float32Array(objects.length * 16))

      const held = heldByRegion(bones.names, skin, garment.hold ?? ['top'], garment.top, upOf(bones, world))
      if (part === 0 && garment.pinned) for (let i = 0; i < garment.pinned.length; i += 1) if (garment.pinned[i] < held.length) held[garment.pinned[i]] = 1
      const painted = geometry.getAttribute(FREEDOM_ATTRIBUTE)
      const freedom = painted ? Float32Array.from({ length: painted.count }, (_, i) => Math.min(1, Math.max(0, painted.getX(i)))) : null

      const known = solids.flatMap((entry): BoneSolid[] => (bones.indexOf(entry.bone) >= 0 ? [{ ...entry, bone: bones.indexOf(entry.bone) }] : []))
      const cloth = Garment.create({
        bones,
        world,
        skin,
        normals: skin.normals,
        held,
        freedom,
        solids: solidsOver(bones, known, worn.map((under, k) => ({ skin: under.skin, use: made.get(beneath[k])?.heldPoints() ?? null }))),
        fabric: garment.fabric,
        metre,
        g: options.gravity,
        spacing: options.spacing,
        most: options.maxHandles,
        hands: options.hands,
        index: geometry.index?.array ?? null,
        contact: contact === 'off' ? null : { body: met.slice(0, body.length), beneath: worn, light: contact === 'light' },
      })
      made.set(source, cloth)
      if (!cloth) return

      /* THE MESH THAT IS DRAWN: the garment's own triangles and materials, its points written each frame. */
      const drawnGeometry = new BufferGeometry()
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        // Tangents would stay as they were bound; without them three.js works them out from the UVs.
        if (!['position', 'normal', 'tangent', 'skinIndex', 'skinWeight', FREEDOM_ATTRIBUTE].includes(name)) drawnGeometry.setAttribute(name, attribute)
      }
      drawnGeometry.setAttribute('position', new BufferAttribute(cloth.position, 3).setUsage(DynamicDrawUsage))
      if (cloth.normal) drawnGeometry.setAttribute('normal', new BufferAttribute(cloth.normal, 3).setUsage(DynamicDrawUsage))
      drawnGeometry.setIndex(geometry.index)
      for (const group of geometry.groups) drawnGeometry.addGroup(group.start, group.count, group.materialIndex)
      const drawn = new Mesh(drawnGeometry, source.material)
      drawn.name = `${source.name}__cloth`
      drawn.castShadow = source.castShadow
      drawn.receiveShadow = source.receiveShadow
      drawn.renderOrder = source.renderOrder
      drawn.layers.mask = source.layers.mask
      drawn.customDepthMaterial = source.customDepthMaterial
      drawn.customDistanceMaterial = source.customDistanceMaterial
      drawn.frustumCulled = false
      root.add(drawn)
      source.visible = false
      running.push({ source, drawn, garment: cloth, objects, world })
    })
  }

  const into = new Matrix4()
  const advance = (delta: number | null) => {
    root.updateWorldMatrix(true, true)
    into.copy(root.matrixWorld).invert()
    for (const { garment, drawn, objects, world } of running) {
      readWorld(objects, world)
      if (delta === null) garment.reset(world, cloth.ground)
      else garment.step(delta, world, cloth.ground)
      garment.draw(into.elements)
      drawn.geometry.getAttribute('position').needsUpdate = true
      if (garment.normal) drawn.geometry.getAttribute('normal').needsUpdate = true
    }
  }
  const cloth: Cloth = {
    meshes: running,
    ground: options.ground,
    step: advance,
    reset: () => advance(null),
    dispose: () => {
      for (const { source, drawn } of running.splice(0)) {
        drawn.removeFromParent()
        drawn.geometry.dispose()
        source.visible = true
      }
    },
  }
  cloth.reset()
  return cloth
}

/** The way up in a set's bind space, by its first trunk bone. */
function upOf(bones: BoneSet, world: Float32Array): [number, number, number] {
  const trunk = Math.max(0, bones.names.findIndex(isTrunk))
  // Bind space to the scene, by the bone as it stands: nearest axis, so a bent back does not matter.
  const m = new Float64Array(16)
  multiply(world, trunk * 16, bones.inverses, trunk * 16, m, 0)
  return bindUp(m)
}
