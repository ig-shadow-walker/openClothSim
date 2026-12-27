# Open Cloth Sim for Unity

Cloth for the garments of a skinned character. It is not built on Unity's own Cloth component.

## Install

In **Window > Package Manager**, choose **+ > Install package from git URL** and enter:

```
https://github.com/ig-shadow-walker/openClothSim.git?path=/unity
```

Or choose **Install package from disk** and pick `package.json` in this folder.

## Use

1. Turn on **Read/Write** in the import settings of the character's and the garment's model.
2. Add **Physics > Open Cloth** to the character's root.
3. Add the garment's Skinned Mesh Renderer under **Garments**, and choose where it is **held**.
4. Press Play.

Everything else that is skinned under the root is taken as the body; fill in **Body** to choose. A garment worn over another lists the lower one under **Over**. **Extra Colliders** takes capsules, spheres and boxes that sit under a bone. A collider the garment already overlaps in its bind pose does not push it out from there.

**Skin** sets how the cloth meets the body's real skin: **Full**, **Light** (fewer points, for phones) or **Off** (only the hulls: the fastest). A belt, a pouch or a cape that is part of the body is found by itself, and the garment is kept under it.

**Painted cloth.** Choose the vertex color channel or UV4 that keeps each point's freedom: 0 is held to the body, and exactly 1 means not painted, so **Hold** decides.

From a script:

```csharp
var cloth = character.AddComponent<OpenClothSim.OpenCloth>();
cloth.garments.Add(new OpenClothSim.OpenCloth.GarmentSettings { renderer = skirt, hold = HoldRegion.Top | HoldRegion.Waist });
cloth.Rebuild();      // after changing any setting
cloth.ResetCloth();   // after a teleport or a cut
```

`HoldRegion` and `Fabric` are in `OpenClothSim.Core`.

The cloth is drawn with a mesh of its own; the garment's renderer is hidden while the component is on.

**Start from the T-pose.** The cloth starts where the garment is when it is made or reset. If a leg is already through the garment in an animation's first pose, the cloth starts on the wrong side of it and can stay there. So let the character stand in its bind pose for about a second, then fade the animation in.

Select the character while playing to see the solids and the handles (red are held).

## Tests

Add `"testables": ["com.openclothsim.cloth"]` to your project's `Packages/manifest.json` and run them from **Window > General > Test Runner**.
