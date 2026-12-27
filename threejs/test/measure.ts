import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, MeshBasicMaterial, Raycaster, SkinnedMesh, Vector3 } from 'three'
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

/** Makes a garment of one sheet a shell: the same again so far (metres) inside it, facing the other way, as the lining of a coat. */
export function addLining({ geometry }: SkinnedMesh, thick = 0.004): void {
  const { position, normal } = geometry.attributes
  const { count } = position
  const inside = Float32Array.from(position.array, (v, i) => v - normal.array[i] * thick)
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const { array, itemSize } = attribute as BufferAttribute
    const both = new (array.constructor as Float32ArrayConstructor)(array.length * 2)
    both.set(array)
    both.set(attribute === position ? inside : attribute === normal ? array.map((v) => -v) : array, array.length)
    geometry.setAttribute(name, new BufferAttribute(both, itemSize))
  }
  const index = [...geometry.index!.array]
  geometry.setIndex([...index, ...index.map((_, k) => index[k - (k % 3) + [0, 2, 1][k % 3]] + count)])
}

/** How much of a garment made by `addLining` has its lining outside it, in per cent. */
export function liningOut({ garment }: ClothMesh): number {
  const count = garment.position.length / 6
  let out = 0
  for (let i = 0; i < count; i += 1) {
    let apart = 0
    for (let k = 0; k < 3; k += 1) apart += (garment.position[i * 3 + k] - garment.position[(count + i) * 3 + k]) * garment.normal![i * 3 + k]
    if (apart < 0) out += 1
  }
  return (100 * out) / count
}

/** A belt low on the hips, a centimetre over the dress, carried by the hips: made part of the body, it lies over the garment. */
export function addBelt({ root, dress, body }: Character): SkinnedMesh {
  const { position } = dress.geometry.attributes
  const COLS = 48
  const at: number[] = []
  const index: number[] = []
  const heights = [0.93, 0.945, 0.96, 0.975]
  for (let c = 0; c < COLS; c += 1) {
    const turn = (c / COLS) * Math.PI * 2
    let far = 0
    for (let i = 0; i < position.count; i += 1) {
      if (Math.abs(position.getY(i) - 0.95) > 0.04) continue
      const away = Math.abs(Math.atan2(Math.sin(Math.atan2(position.getZ(i), position.getX(i)) - turn), Math.cos(Math.atan2(position.getZ(i), position.getX(i)) - turn)))
      if (away < 0.12) far = Math.max(far, Math.hypot(position.getX(i), position.getZ(i)))
    }
    for (const y of heights) at.push(Math.cos(turn) * (far + 0.01), y, Math.sin(turn) * (far + 0.01))
  }
  for (let c = 0; c < COLS; c += 1) {
    for (let r = 0; r + 1 < heights.length; r += 1) {
      const a = c * heights.length + r
      const b = ((c + 1) % COLS) * heights.length + r
      index.push(a, a + 1, b, b, a + 1, b + 1)
    }
  }
  const geometry = new BufferGeometry()
  const count = at.length / 3
  const hips = body.skeleton.bones.findIndex(({ name }) => name === 'Hips')
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(at), 3))
  geometry.setAttribute('skinIndex', new BufferAttribute(Uint16Array.from({ length: count * 4 }, (_, i) => (i % 4 === 0 ? hips : 0)), 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(Float32Array.from({ length: count * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4))
  geometry.setIndex(index)
  geometry.computeVertexNormals()
  const belt = new SkinnedMesh(geometry, new MeshBasicMaterial({ side: DoubleSide }))
  belt.name = 'Belt'
  root.add(belt)
  belt.bind(body.skeleton, belt.matrixWorld)
  return belt
}

/** How much of the dress at the belt's height has come out through the belt, in per cent. */
export function throughBelt({ bones, root }: Character, belt: SkinnedMesh, { garment }: ClothMesh): number {
  const into = bones.get('Hips')!.matrixWorld.clone().invert()
  const { position } = belt.geometry.attributes
  const p = new Vector3()
  let count = 0
  let through = 0
  for (let i = 0; i < garment.position.length; i += 3) {
    p.fromArray(garment.position, i).applyMatrix4(root.matrixWorld).applyMatrix4(into)
    const y = p.y + 0.98
    if (y < 0.935 || y > 0.97) continue
    const c = Math.round(((Math.atan2(p.z, p.x) / (Math.PI * 2) + 1) % 1) * 48) % 48
    count += 1
    if (Math.hypot(p.x, p.z) > Math.hypot(position.getX(c * 4), position.getZ(c * 4)) + 0.002) through += 1
  }
  return (100 * through) / Math.max(1, count)
}
