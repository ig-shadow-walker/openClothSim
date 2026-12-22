<div align="center">

# Open Cloth Sim

**Real-time cloth for the clothes of game characters.**<br>
For three.js, Unity and Unreal Engine.

[![Licence: Apache 2.0](https://img.shields.io/badge/licence-Apache_2.0-8a5cf6)](LICENSE)
[![three.js 0.150+](https://img.shields.io/badge/three.js-0.150+-333333?logo=threedotjs)](threejs/README.md)
[![Unity 2022.3+](https://img.shields.io/badge/Unity-2022.3+-333333?logo=unity)](unity/README.md)
[![Unreal Engine 5](https://img.shields.io/badge/Unreal_Engine-5-333333?logo=unrealengine)](unreal/OpenClothSim/README.md)

<img src="docs/media/hero.gif" alt="A witch in a long purple robe spins and casts two spells; her sleeves and robe swing with her" width="600">

*Built and used at [Zetta 3D](https://zetta3d.ai), and now open source.*

</div>

Skirts, robes, capes and coats that hang, swing, and stay off the body and under the hands. Give it a character whose garment is skinned to its skeleton, as any rigged outfit is. It works out the rest from the mesh, the skin weights and the bone names: which cloth is held, what shape the body is, and where the hands are.

<img src="docs/media/comparison.gif" alt="The same animation twice: with Open Cloth Sim the robe swings and hangs, with skinning only it is stuck to the bones" width="880">

*The same character, garment and animation. On the right, the robe only follows the bones.*

## Get started

| Engine | Needs | Guide |
| --- | --- | --- |
| **three.js** | three 0.150 or later | [`threejs/`](threejs/README.md) |
| **Unity** | Unity 2022.3 or later (tested only in 6000.6) | [`unity/`](unity/README.md) |
| **Unreal Engine** | Unreal 5 (tested only in 5.8) | [`unreal/OpenClothSim/`](unreal/OpenClothSim/README.md) |

### three.js

```ts
import { createCloth } from 'open-cloth-sim'

const cloth = createCloth({
  root: character,
  garments: [{ mesh: 'Dress', hold: ['top', 'chest', 'waist'] }],
  ground: 0,
})

// Each frame, after the animation and before the render:
cloth.step(delta)
```

The package is not on npm yet; [build it from this repository](threejs/README.md#install). To try the demo:

```bash
cd threejs && npm install && npm run demo
```

### Unity

In **Window > Package Manager**, choose **+ > Install package from git URL**:

```
https://github.com/ig-shadow-walker/openClothSim.git?path=/unity
```

Then add **Physics > Open Cloth** to the character and pick its garment.

### Unreal Engine

Copy `unreal/OpenClothSim` to your project's `Plugins` folder, then add an **Open Cloth** component to the character and pick its garment.

## How it works

<table>
<tr>
<td width="50%"><img src="docs/media/handles.gif" alt="The robe drawn as a net of handles"></td>
<td width="50%"><img src="docs/media/body.gif" alt="The body drawn as convex hulls, with round probes on the hands"></td>
</tr>
<tr>
<td valign="top"><b>The cloth is a net of handles.</b> The garment's own triangles are not simulated. At most 640 handles, about 3.6 cm apart, are spread over it, and every drawn point follows the ones near it. The simulation costs the same however detailed the mesh is.</td>
<td valign="top"><b>The body is a set of hulls.</b> Each bone's skin becomes a 64-sided convex hull (blue) that moves with the bone. Cloth is put out of a hull by the side it came in by, so a lifted knee carries a skirt along, and the cloth between the handles is kept out too. You can add colliders of your own.</td>
</tr>
<tr>
<td width="50%"><img src="docs/media/hands.gif" alt="Hands sliding over a red dress"></td>
<td width="50%"><img src="docs/media/walk.gif" alt="The robe seen from behind while walking"></td>
</tr>
<tr>
<td valign="top"><b>Hands stay outside.</b> Probes on the forearms, palms and fingers (orange, above) keep a skirt or robe on the body's side of them, so hands can rest on it and press it in.</td>
<td valign="top"><b>Snug cloth stays snug.</b> What fits tightly keeps moving with the bones; only the rest hangs. Choose body regions (<code>top</code>, <code>chest</code>, <code>waist</code> and so on), or paint each point's freedom on the mesh.</td>
</tr>
</table>

- **Solver.** Extended position-based dynamics at 240 steps a second. Neighbours keep their distance, pairs two apart resist folding, and nothing hangs further from what holds it than the cloth between allows.
- **Layers.** A cape can be worn over a dress: it is kept off what the dress holds to the body.
- **Fabric.** Stiffness, bending, damping, friction and gravity are yours to set.
- **Speed.** It runs on the processor, on the main thread. [Benchmarks](#performance) are below.

### One core, three languages

The simulation is one engine-free core, written the same way in TypeScript (`threejs/src/core`), C# (`unity/Runtime/Core`) and C++17 (`unreal/OpenClothSim/Source/OpenClothSim/Public/Core`, headers only). Each engine's component around it is thin. [`conformance/`](conformance/README.md) records the TypeScript core and checks that the other two give the same result.

## Performance

Time per frame for one dress on a moving character, at 60 frames a second. Lower is better.

| Handles | three.js (Chrome) | Unity (IL2CPP) | Unity (Mono) |
| ---: | ---: | ---: | ---: |
| 160 | 1.2 ms | 0.9 ms | 2.1 ms |
| 320 | 1.9 ms | 1.3 ms | 3.1 ms |
| **640** (default limit) | **3.3 ms** | **2.2 ms** | **5.3 ms** |

At 60 frames a second a whole frame has 16.7 ms. Set the limit with `maxHandles` (three.js) or **Max Handles** (Unity): fewer is faster, with coarser folds.

*Medians over 1,200 frames of walking, high knees, hands on the dress and spinning, on an Apple M4 Pro with Chrome 159 and built players from Unity 6000.6. The dress has 15,840 points and the body 21 hulls. The time covers the whole cloth step, but not drawing on the graphics card. A garment over more of the body costs more: the witch's robe above, with 40 hulls, takes about 6 ms in three.js.*

[`benchmark/`](benchmark/README.md) has the benchmark and how to run it yourself.

## Limits

- Detail finer than the handle spacing is carried along, not simulated. Something much smaller than that spacing, such as a thin spike, can still show through between the handles.
- The loose parts of two garments do not collide with each other, nor does a garment with itself. Keep a long cape's loose part off a skirt's, or limit it with `maxDistance`.
- A garment must be skinned to the character. A static mesh has nothing to hold it.
- Bone names have to be recognisable (`Hips`, `LeftUpLeg`, `hand_r` and the like: Mixamo, Unreal, VRM and most exporters). They are read to find the trunk, the arms and the hold regions.
- Morph targets on a garment are not read while its cloth runs.

## Born at Zetta 3D

Open Cloth Sim started inside [**Zetta 3D**](https://zetta3d.ai), which makes game-ready 3D models from text and photos, with clean topology, textures, rigging and animation. Its characters come dressed, and their clothes had to move. So we built [cloth simulation](https://zetta3d.ai/features/cloth-simulation) for them: colliders made from the body itself, hands that press on the fabric, and garments set up from their own skin weights.

It is useful well beyond our own product, so we decided to open source it. This repository is that cloth simulation as a library of its own. It needs no Zetta account and works with any skinned character.

The witch on this page was made with Zetta 3D and is recorded here with this repository's three.js library. The red dress is the demo in [`threejs/demo`](threejs/demo).

## Contributing

Issues and pull requests are welcome. A change to the core has to be made in all three languages; run the [conformance check](conformance/README.md) afterwards. Each engine's guide says how to run its tests.

## Licence

[Apache 2.0](LICENSE). The witch character shown in the pictures is not part of this repository.
