# Open Cloth Sim for three.js

Cloth for the garments of a skinned character. See the [project's README](../README.md) for how it works and its limits.

## Install

The package is not on npm yet. Build it here, and install the folder in your project:

```bash
npm install && npm run build
```

```bash
npm install /path/to/openClothSim/threejs
```

## Use

```ts
import { createCloth } from 'open-cloth-sim'

const cloth = createCloth({
  root: character, // the Object3D that holds the bones and the meshes
  garments: [{ mesh: 'Dress', hold: ['top', 'chest', 'waist'] }],
  ground: 0,
})

function frame(delta: number) {
  mixer.update(delta)
  cloth.step(delta) // after the animation, before the render
  renderer.render(scene, camera)
}
```

`cloth.reset()` puts the cloth back on the body after a teleport or a cut. `cloth.dispose()` takes it out and shows the garment's own mesh again.

**Start from the T-pose.** The cloth starts where the garment is when it is made or reset. If a leg is already through the garment in an animation's first pose, the cloth starts on the wrong side of it and can stay there. So call `createCloth` before the animation plays, step it for about a second, then fade the animation in.

### Options

| Option | What it is | Default |
| --- | --- | --- |
| `root` | The character. Every bone and mesh is looked for under it. | |
| `garments` | The garments, below. | |
| `body` | The body's meshes. | every other skinned mesh |
| `colliders` | Solids of your own on a bone: `{ bone, points }` or `{ bone, start, end, radius }`. | none |
| `metre` | Scene units in a metre. | `1` |
| `ground` | The ground's height. | none |
| `gravity` | Metres per second squared. | `9.81` |
| `hands` | Keep hands outside the cloth. | `true` |
| `spacing`, `maxHandles` | How fine the simulation is. | `0.036`, `640` |

### A garment

| Option | What it is | Default |
| --- | --- | --- |
| `mesh` | The skinned mesh, a group of them, or its name. | |
| `hold` | Where it is held: `top`, `collar`, `shoulders`, `chest`, `waist`, `hips`, `arms`, `legs`. | `['top']` |
| `top` | The share of its height that `top` holds. | `0.12` |
| `pinned` | More points to hold, by vertex number. | none |
| `over` | What it is worn over, besides the body. | none |
| `fabric` | `stiffness`, `bending`, `damping`, `friction` (0 to 1), `gravity`, `maxDistance` (metres). | |

**Painted cloth.** A mesh attribute `_CLOTH_FREEDOM` in a glTF file (`_cloth_freedom` once loaded) sets each point's freedom: 0 is held, 0.5 is pulled back halfway, and exactly 1 means not painted, so `hold` decides.

**A collider the cloth was made inside** does not push it out from there: a garment that starts a little inside the body would burst outwards. Add colliders clear of the garment's bind pose.

The core alone, with no three.js, is at `open-cloth-sim/core`.

## Demo and tests

```bash
npm run demo
```

```bash
npm test
```
