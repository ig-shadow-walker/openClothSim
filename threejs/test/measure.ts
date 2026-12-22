import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three'
import type { Character } from '../demo/character.ts'
import type { ClothMesh } from '../src/index.ts'

const LEGS = ['Left', 'Right'].flatMap((side) => [
  [`${side}UpLeg`, `${side}Leg`],
  [`${side}Leg`, `${side}Foot`],
])

/**
 * How many handles are on the wrong side of a leg: within its thickness of a leg's middle, or caught
 * behind a leg that the bones carry them in front of (the straight line between the two goes through it).
 */
export function throughLegs({ bones }: Character, { garment }: ClothMesh): number {
  const segments = LEGS.map(([a, b]) => [bones.get(a)!, bones.get(b)!].map((bone) => new Vector3().setFromMatrixPosition(bone.matrixWorld)))
  const p = new Vector3()
  const on = new Vector3()
  let count = 0
  for (let n = 0; n < garment.rig.count; n += 1) {
    if (garment.rig.held[n]) continue
    p.fromArray(garment.sim.at, n * 3)
    for (const [a, b] of segments) {
      const line = b.clone().sub(a)
      const t = Math.min(0.85, Math.max(0.15, on.subVectors(p, a).dot(line) / line.lengthSq()))
      if (on.copy(a).addScaledVector(line, t).distanceTo(p) < 0.03) {
        count += 1
        break
      }
    }
  }
  return count
}

/** The longest a joined pair of handles is, against how it was made: cloth caught on the wrong side of a limb is stretched. */
export function longestStretch({ garment: { rig, sim } }: ClothMesh): number {
  let most = 0
  const far = (at: ArrayLike<number>, a: number, b: number) => Math.hypot(at[a * 3] - at[b * 3], at[a * 3 + 1] - at[b * 3 + 1], at[a * 3 + 2] - at[b * 3 + 2])
  for (let e = 0; e < rig.edges.length; e += 2) most = Math.max(most, far(sim.at, rig.edges[e], rig.edges[e + 1]) / far(rig.rest, rig.edges[e], rig.edges[e + 1]))
  return most
}

/** The part of the skirt's hem ring, seen from above, that goes round both legs: its turns about each leg's middle, 1 when it does. */
export function roundLegs({ bones }: Character, { garment, source }: ClothMesh, cols: number): number[] {
  const last = garment.position.length / 3 - cols
  return ['Left', 'Right'].map((side) => {
    const knee = new Vector3().setFromMatrixPosition(bones.get(`${side}Leg`)!.matrixWorld)
    const foot = new Vector3().setFromMatrixPosition(bones.get(`${side}Foot`)!.matrixWorld)
    let turn = 0
    const angle = (c: number) => {
      const v = new Vector3().fromArray(garment.position, (last + (c % cols)) * 3).applyMatrix4(source.parent!.matrixWorld)
      const t = Math.min(1, Math.max(0, (v.y - knee.y) / (foot.y - knee.y || 1e-6)))
      v.sub(knee.clone().lerp(foot, t))
      return Math.atan2(v.z, v.x)
    }
    for (let c = 0; c < cols; c += 1) {
      let d = angle(c + 1) - angle(c)
      if (d > Math.PI) d -= 2 * Math.PI
      if (d < -Math.PI) d += 2 * Math.PI
      turn += d
    }
    return Math.round(Math.abs(turn) / (2 * Math.PI))
  })
}

/** How far (metres) the front of a knee stands out through the cloth drawn over it; 0 when it is covered. */
export function kneeShowing({ bones, body }: Character, { garment, source }: ClothMesh): number {
  const cloth = new Mesh(new BufferGeometry(), new MeshBasicMaterial({ side: DoubleSide }))
  cloth.geometry.setAttribute('position', new BufferAttribute(garment.position, 3)).setIndex(source.geometry.index)
  cloth.applyMatrix4(source.parent!.matrixWorld)
  cloth.updateMatrixWorld()
  const knees = ['Left', 'Right'].map((side) => new Vector3().setFromMatrixPosition(bones.get(`${side}Leg`)!.matrixWorld))
  const p = new Vector3()
  const way = new Vector3()
  const into = new Vector3()
  const ray = new Raycaster()
  let most = 0
  for (let i = 0; i < body.geometry.getAttribute('position').count; i += 1) {
    body.getVertexPosition(i, p).applyMatrix4(body.matrixWorld)
    const knee = knees.find((at) => at.distanceTo(p) < 0.1)
    if (!knee || way.subVectors(p, knee).normalize().z < 0.5) continue
    // Cloth just behind the skin and none in front of it: the skin is outside.
    ray.set(p, into.copy(way).negate())
    ray.far = 0.05
    const [behind] = ray.intersectObject(cloth)
    if (!behind) continue
    ray.set(p, way)
    ray.far = 0.5
    if (ray.intersectObject(cloth).length === 0) most = Math.max(most, behind.distance)
  }
  return most
}
