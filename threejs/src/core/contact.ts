import type { Arms } from './arms.ts'
import { leadBone, type Skin } from './body.ts'
import { carriersOf, type BoneSet } from './bones.ts'
import { lyingOver, type LayerMesh } from './layers.ts'
import { CARRIED, type ClothRig } from './rig.ts'
import { normalsOf, Surface, tieTo, type DrawnCloth, type SurfacePart, type SurfaceTies } from './surface.ts'

/** A mesh the cloth meets, in the bones' bind space. */
export type WornMesh = {
  skin: Skin
  /** Its normals there; worked out from its triangles when null. */
  normals: Float32Array | null
  /** Three point numbers a triangle; null when every three points are one. */
  index: ArrayLike<number> | null
  /** For a garment that is cloth: where it was last drawn (`Garment.drawn`). It is met there. */
  drawn?: DrawnCloth | null
}

/** How far apart a surface's points are (metres), and how many times that on a phone. */
const SPACING = 0.015
const LIGHT = 1.4
/** Skin further than this (metres) from the garment is left out; and what lies over it, further than this. */
const REACH = 0.3
const OVER_REACH = 0.12
/** A handle is tied to skin this near it as it was made (metres), and to what lies over it this near. */
const SKIN_WITHIN = 0.3
const OVER_WITHIN = 0.06
/** Cloth this much an arm's is its sleeve: it is kept out of the arm. The rest is not: the arms are outside it (`arms.ts`). */
const SLEEVE = 0.2

/**
 * What a garment's handles are tied to: what lies over it first, then the skin it lies on, which has the last
 * word. Empty when there is none. `metre`: bind space units in a metre. `arms`: the skeleton's, or null.
 * `underArms`: whether hands and forearms stay outside the garment.
 */
export function contactOf(
  rig: ClothRig,
  bones: BoneSet,
  garment: WornMesh,
  body: ReadonlyArray<WornMesh>,
  beneath: ReadonlyArray<WornMesh>,
  arms: Arms | null,
  underArms: boolean,
  metre: number,
  light: boolean,
): SurfaceTies[] {
  const limbOf = carriersOf(bones.names, bones.parents)
  const isArm = new Uint8Array(bones.count + 1)
  if (arms) for (const { upper } of arms.arms) if (limbOf[upper] > 0) isArm[limbOf[upper]] = 1
  const spacing = SPACING * metre * (light ? LIGHT : 1)

  /* WHAT LIES OVER IT, and the rest. */
  const layers = body.map((mesh) => layerOf(mesh, limbOf))
  const apart = lyingOver(layers, layerOf(garment, limbOf), boneLines(bones, layers), isArm, metre)
  const partOf = (mesh: WornMesh, limb: Int32Array, skip: Uint8Array | null): SurfacePart => ({
    points: mesh.skin.points,
    normals: mesh.normals ?? normalsOf(mesh.skin.points, mesh.index),
    index: mesh.index,
    skinIndex: mesh.skin.skinIndex,
    skinWeight: mesh.skin.skinWeight,
    limb,
    skip,
    drawn: mesh.drawn ?? null,
  })
  const parts = body.map((mesh, m) => partOf(mesh, layers[m].limb, apart[m]))
  const under = Surface.create([...parts, ...beneath.map((mesh) => partOf(mesh, layerOf(mesh, limbOf).limb, null))], spacing, garment.skin.points, REACH * metre)
  if (!under) return []
  const lying = parts.flatMap((part) => (part.skip ? [{ ...part, skip: part.skip.map((over) => (over ? 0 : 1)) }] : []))
  const over = lying.length > 0 ? Surface.create(lying, spacing, garment.skin.points, OVER_REACH * metre, under) : null

  /* A robe is not tied to the arms; a sleeve is, to its own. */
  const outside = new Uint8Array(rig.count)
  for (let n = 0; n < rig.count; n += 1) {
    let sleeve = 0
    for (let k = n * CARRIED; k < n * CARRIED + CARRIED; k += 1) if (rig.shares[k] > 0 && isArm[limbOf[rig.bones[k]]]) sleeve += rig.shares[k]
    outside[n] = underArms && sleeve <= SLEEVE ? 1 : 0
  }
  const ties: SurfaceTies[] = []
  if (over) ties.push(tieTo(over, rig.rest, OVER_WITHIN * metre, outside, isArm))
  ties.push(tieTo(under, rig.rest, SKIN_WITHIN * metre, outside, isArm))
  return ties
}

function layerOf({ skin, index }: WornMesh, limbOf: Int32Array): LayerMesh {
  const total = skin.points.length / 3
  const bone = new Int32Array(total)
  const limb = new Int32Array(total)
  for (let i = 0; i < total; i += 1) {
    bone[i] = Math.max(0, leadBone(skin, i))
    limb[i] = limbOf[bone[i]]
  }
  return { points: skin.points, index, bone, limb }
}

/** Each bone's line as bound: from its joint to the next one's, or to the middle of what it carries where it has no one next. */
function boneLines(bones: BoneSet, meshes: ReadonlyArray<LayerMesh>): Float32Array {
  const { count, parents } = bones
  const places = bones.restPlaces()
  const middle = new Float64Array(count * 4)
  for (const { points, bone } of meshes) {
    for (let i = 0; i < bone.length; i += 1) {
      for (let k = 0; k < 3; k += 1) middle[bone[i] * 4 + k] += points[i * 3 + k]
      middle[bone[i] * 4 + 3] += 1
    }
  }
  const children = new Int32Array(count)
  const next = new Int32Array(count).fill(-1)
  parents.forEach((parent, b) => {
    if (parent < 0) return
    children[parent] += 1
    next[parent] = b
  })
  const lines = new Float32Array(count * 6)
  for (let b = 0; b < count; b += 1) {
    for (let k = 0; k < 3; k += 1) {
      lines[b * 6 + k] = places[b * 3 + k]
      if (children[b] === 1) lines[b * 6 + 3 + k] = places[next[b] * 3 + k]
      else if (middle[b * 4 + 3] > 0) lines[b * 6 + 3 + k] = middle[b * 4 + k] / middle[b * 4 + 3]
      else lines[b * 6 + 3 + k] = places[b * 3 + k]
    }
  }
  return lines
}
