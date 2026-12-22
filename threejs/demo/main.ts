import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, CircleGeometry, Color, DirectionalLight, Fog, HemisphereLight, InstancedMesh, LineBasicMaterial,
  LineSegments, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, PCFShadowMap, PerspectiveCamera, Points, PointsMaterial, Scene, SphereGeometry, Vector3, WebGLRenderer,
} from 'three'
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createCloth, DEFAULT_FABRIC, type Cloth, type Fabric } from '../src/index.ts'
import { PROBE, type Solid } from '../src/core/index.ts'
import { createCharacter, MOTIONS, pose, type Motion } from './character.ts'

const renderer = new WebGLRenderer({ antialias: true })
renderer.setPixelRatio(Math.min(2, devicePixelRatio))
renderer.shadowMap.enabled = true
renderer.shadowMap.type = PCFShadowMap
renderer.toneMapping = ACESFilmicToneMapping
document.body.prepend(renderer.domElement)

const scene = new Scene()
scene.background = new Color('#171615')
scene.fog = new Fog('#171615', 5, 11)
const camera = new PerspectiveCamera(32, 1, 0.05, 40)
camera.position.set(1.6, 1.35, 3.6)
const controls = new OrbitControls(camera, renderer.domElement)
controls.target.set(0, 0.88, 0)
controls.enableDamping = true
controls.minDistance = 0.6
controls.maxDistance = 7
scene.add(new HemisphereLight('#dfe6f0', '#5a5048', 2.2))
const sun = new DirectionalLight('#fff1de', 3.6)
sun.position.set(2, 3.5, 2.5)
sun.castShadow = true
sun.shadow.mapSize.set(2048, 2048)
sun.shadow.normalBias = 0.015
Object.assign(sun.shadow.camera, { left: -1.4, right: 1.4, top: 2, bottom: -1, near: 0.5, far: 9 })
scene.add(sun)
const rim = new DirectionalLight('#9cb8dd', 1.6)
rim.position.set(-2.5, 2, -3)
scene.add(rim)
const floor = new Mesh(new CircleGeometry(12, 64), new MeshStandardMaterial({ color: '#2a2724', roughness: 0.95 }))
floor.rotation.x = -Math.PI / 2
floor.receiveShadow = true
scene.add(floor)

const character = createCharacter()
scene.add(character.root)

const query = new URLSearchParams(location.search)
const state = {
  motion: (MOTIONS.find((name) => name === query.get('motion')) ?? 'Walk') as Motion,
  time: 0,
  fabric: { ...DEFAULT_FABRIC } as Fabric,
}
const form = document.querySelector<HTMLFormElement>('#panel')!
const box = (name: string) => form.elements.namedItem(name) as HTMLInputElement
for (const name of ['cape', 'solids', 'handles', 'hands', 'slow']) if (query.has(name)) box(name).checked = query.get(name) !== '0'

let cloth: Cloth
let debug: Array<() => void> = []
const helpers: Array<Mesh | Points | LineSegments> = []

function build() {
  cloth?.dispose()
  const cape = box('cape').checked
  pose(character, state.motion, state.time)
  cloth = createCloth({
    root: character.root,
    ground: 0,
    hands: box('hands').checked,
    body: ['Body'],
    garments: [
      { mesh: 'Dress', hold: ['top', 'chest', 'waist'], fabric: state.fabric },
      ...(cape ? [{ mesh: 'Cape', hold: ['top' as const], top: 0.06, over: ['Dress'], fabric: state.fabric }] : []),
    ],
  })
  character.cape.visible = false
  show()
}

/** The corners of a solid: where three of its flat sides meet, inside all the others. */
function corners({ directions, reach }: Solid): Vector3[] {
  const side = (s: number) => new Vector3().fromArray(directions, s * 3)
  const out: Vector3[] = []
  const m = new Matrix4()
  for (let a = 0; a < reach.length; a += 1)
    for (let b = a + 1; b < reach.length; b += 1)
      for (let c = b + 1; c < reach.length; c += 1) {
        const [p, q, r] = [side(a), side(b), side(c)]
        if (p.dot(q) < 0.6 || q.dot(r) < 0.6 || p.dot(r) < 0.6) continue
        m.set(p.x, p.y, p.z, 0, q.x, q.y, q.z, 0, r.x, r.y, r.z, 0, 0, 0, 0, 1)
        if (Math.abs(m.determinant()) < 1e-3) continue
        const v = new Vector3(reach[a], reach[b], reach[c]).applyMatrix4(m.invert())
        let inside = true
        for (let s = 0; s < reach.length && inside; s += 1) inside = v.dot(side(s)) <= reach[s] + 1e-5
        if (inside) out.push(v)
      }
  return out
}

function show() {
  for (const helper of helpers.splice(0)) {
    helper.removeFromParent()
    helper.geometry.dispose()
  }
  debug = []
  const [first] = cloth.meshes
  if (first && box('solids').checked) {
    const { garment } = first
    garment.solids.forEach(({ solid }, c) => {
      const mesh = new Mesh(new ConvexGeometry(corners(solid)), new MeshBasicMaterial({ color: '#7fb4c9', wireframe: true, transparent: true, opacity: 0.35, depthTest: false }))
      mesh.matrixAutoUpdate = false
      debug.push(() => mesh.matrix.fromArray(garment.solidsNow, c * 16))
      helpers.push(mesh)
    })
    if (garment.arms) {
      const probes = new InstancedMesh(new SphereGeometry(1, 12, 8), new MeshBasicMaterial({ color: '#e8a87c', transparent: true, opacity: 0.8, depthTest: false }), garment.arms.count)
      probes.frustumCulled = false
      const m = new Matrix4()
      debug.push(() => {
        for (let p = 0; p < garment.arms!.count; p += 1) {
          const o = p * PROBE
          const r = garment.probesNow[o + 6]
          probes.setMatrixAt(p, m.makeScale(r, r, r).setPosition(garment.probesNow[o], garment.probesNow[o + 1], garment.probesNow[o + 2]))
        }
        probes.instanceMatrix.needsUpdate = true
      })
      helpers.push(probes)
    }
  }
  if (box('handles').checked) {
    for (const { garment } of cloth.meshes) {
      const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(garment.sim.at, 3))
      const lines = new LineSegments(geometry, new LineBasicMaterial({ color: '#f1d9a7', transparent: true, opacity: 0.45 }))
      geometry.setIndex(new BufferAttribute(Uint32Array.from(garment.rig.edges), 1))
      const dots = new Points(geometry, new PointsMaterial({ color: '#ffe9bd', size: 0.011 }))
      lines.frustumCulled = dots.frustumCulled = false
      debug.push(() => (geometry.getAttribute('position').needsUpdate = true))
      helpers.push(lines, dots)
    }
  }
  for (const helper of helpers) scene.add(helper)
}

for (const name of MOTIONS) {
  const label = document.createElement('label')
  label.innerHTML = `<input type="radio" name="motion" /> ${name}`
  const input = label.querySelector('input')!
  input.checked = name === state.motion
  input.addEventListener('change', () => (state.motion = name))
  document.querySelector('#motions')!.append(label)
}
for (const key of ['stiffness', 'bending', 'damping', 'friction'] as const) {
  const label = document.createElement('label')
  label.className = 'range'
  label.innerHTML = `${key[0].toUpperCase()}${key.slice(1)} <input type="range" min="0" max="1" step="0.05" /> <output></output>`
  const [input, output] = [label.querySelector('input')!, label.querySelector('output')!]
  input.value = String(state.fabric[key])
  output.value = state.fabric[key].toFixed(2)
  input.addEventListener('input', () => (output.value = Number(input.value).toFixed(2)))
  input.addEventListener('change', () => {
    state.fabric[key] = Number(input.value)
    build()
  })
  document.querySelector('#fabric')!.append(label)
}
for (const name of ['cape', 'hands']) box(name).addEventListener('change', build)
for (const name of ['solids', 'handles']) box(name).addEventListener('change', show)
document.querySelector('#reset')!.addEventListener('click', () => cloth.reset())
form.addEventListener('submit', (event) => event.preventDefault())

function resize() {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
}
addEventListener('resize', resize)
resize()
build()

let last = performance.now()
let cost = 0
let shown = 0
const stats = document.querySelector('#stats')!
renderer.setAnimationLoop((now) => {
  const delta = Math.min(0.1, Math.max(0, (now - last) / 1000)) * (box('slow').checked ? 0.2 : 1)
  last = now
  state.time += delta
  pose(character, state.motion, state.time)
  const start = performance.now()
  cloth.step(delta)
  cost += (performance.now() - start - cost) * 0.05
  for (const update of debug) update()
  controls.update()
  renderer.render(scene, camera)
  if (now - shown > 400) {
    shown = now
    const handles = cloth.meshes.reduce((sum, { garment }) => sum + garment.rig.count, 0)
    stats.textContent = `${handles} handles, ${cost.toFixed(1)} ms a frame`
  }
})

/** For checking the demo from outside: runs it a fixed time forward and draws one frame. */
Object.assign(window, {
  demo: {
    cloth: () => cloth,
    camera,
    controls,
    run(motion: Motion, seconds: number) {
      state.motion = motion
      state.time = 0
      pose(character, motion, 0)
      cloth.reset()
      for (let f = 0; f < seconds * 60; f += 1) pose(character, motion, (state.time += 1 / 60)), cloth.step(1 / 60)
    },
  },
})
