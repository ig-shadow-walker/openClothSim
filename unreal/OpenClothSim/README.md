# Open Cloth Sim for Unreal Engine

Cloth for the garments of a skinned character. It is not built on Chaos Cloth.

## Install

Copy this folder to your project's `Plugins/OpenClothSim`, open the project, and let Unreal build it. A project without C++ code needs the plugin built first:

```bash
"<UE>/Engine/Build/BatchFiles/RunUAT.sh" BuildPlugin -Plugin="$PWD/OpenClothSim.uplugin" -Package="/path/to/output"
```

## Use

1. Add an **Open Cloth** component to the character's Blueprint or actor.
2. Under **Garments**, add the garment. **Component** is the skeletal mesh component it is in (the first one when empty), and **Material Slots** are the slots that are the garment, when the body is in the same mesh.
3. Choose where it is **held**, and play.

Everything else that is skinned on the actor is taken as the body; fill in **Body** to choose. A garment worn over another lists the lower one under **Over**. **Extra Capsules** are colliders of your own, in a bone's space; one the garment already overlaps in its bind pose does not push it out from there.

**Skin Contact** sets how the cloth meets the body's real skin: **Full**, **Light** (fewer points) or **Off** (only the hulls: the fastest). A belt, a pouch or a cape that is part of the body is found by itself, and the garment is kept under it.

**In a packaged game**, turn on **Allow CPU Access** in the first LOD's settings of every skeletal mesh involved. The log says so when a mesh cannot be read.

**Painted cloth.** Choose the vertex color channel that keeps each point's freedom: 0 is held to the body, and full (255) means not painted, so **Hold** decides.

`Rebuild` makes the cloth again after a change to the settings, and `ResetCloth` puts it back on the body after a teleport or a cut. Both can be called from Blueprints.

**Start from the T-pose.** The cloth starts where the garment is when it is made or reset. If a leg is already through the garment in an animation's first pose, the cloth starts on the wrong side of it and can stay there. So let the character stand in its reference pose for about a second, then blend the animation in.

The cloth is drawn with a Procedural Mesh component from the first LOD; the garment's own sections are hidden while it runs. A character that goes more than 2 km from where its cloth was last reset is reset there, to keep the numbers exact.

## Tests

In a project with the plugin, run `Automation RunTests OpenClothSim` in the console, or find **OpenClothSim** under **Tools > Session Frontend > Automation**.
