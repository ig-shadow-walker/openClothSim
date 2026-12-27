using System;
using System.Collections.Generic;

namespace OpenClothSim.Core
{
    /// <summary>A mesh the cloth meets, in the bones' bind space.</summary>
    public sealed class WornMesh
    {
        public Skin Skin;
        /// <summary>Its normals there; worked out from its triangles when null.</summary>
        public float[] Normals;
        /// <summary>Three point numbers a triangle; null when every three points are one.</summary>
        public int[] Triangles;
        /// <summary>For a garment that is cloth: where it was last drawn (<see cref="Garment.Drawn"/>). It is met there.</summary>
        public DrawnCloth Drawn;
    }

    /// <summary>The skin a garment meets, besides the solids. The same code as <c>threejs/src/core/contact.ts</c>; keep the two the same.</summary>
    public sealed class Contact
    {
        /// <summary>The body's meshes, what lies over the garment (a belt, a cape) among them.</summary>
        public IReadOnlyList<WornMesh> Body = new WornMesh[0];
        /// <summary>The garments it is worn over.</summary>
        public IReadOnlyList<WornMesh> Beneath = new WornMesh[0];
        /// <summary>Fewer points of the skin, for a phone.</summary>
        public bool Light;

        /// <summary>How far apart a surface's points are (metres), and how many times that on a phone.</summary>
        const double Spacing = 0.015;
        const double LightTimes = 1.4;
        /// <summary>Skin further than this (metres) from the garment is left out; and what lies over it, further than this.</summary>
        const double Reach = 0.3;
        const double OverReach = 0.12;
        /// <summary>A handle is tied to skin this near it as it was made (metres), and to what lies over it this near.</summary>
        const double SkinWithin = 0.3;
        const double OverWithin = 0.06;
        /// <summary>Cloth this much an arm's is its sleeve: it is kept out of the arm. The rest is not: the arms are outside it (<see cref="ClothArms"/>).</summary>
        const double Sleeve = 0.2;

        /// <summary>
        /// What a garment's handles are tied to: what lies over it first, then the skin it lies on, which has the last word. Empty
        /// when there is none. <paramref name="metre"/>: bind space units in a metre. <paramref name="arms"/>: the skeleton's, or
        /// null. <paramref name="underArms"/>: whether hands and forearms stay outside the garment.
        /// </summary>
        public List<SurfaceTies> Tie(ClothRig rig, BoneSet bones, WornMesh garment, ClothArms arms, bool underArms, double metre)
        {
            var ties = new List<SurfaceTies>();
            var limbOf = bones.Carriers();
            var isArm = new byte[bones.Count + 1];
            arms?.MarkLimbs(limbOf, isArm);
            var spacing = Spacing * metre * (Light ? LightTimes : 1);

            /* WHAT LIES OVER IT, and the rest. */
            var layers = new List<LayerMesh>();
            foreach (var mesh in Body) layers.Add(LayerOf(mesh, limbOf));
            var apart = Layers.LyingOver(layers, LayerOf(garment, limbOf), BoneLines(bones, layers), isArm, metre);
            var parts = new List<SurfacePart>();
            var lying = new List<SurfacePart>();
            for (var m = 0; m < Body.Count; m++)
            {
                var part = PartOf(Body[m], layers[m].Limb, apart[m]);
                parts.Add(part);
                if (apart[m] == null) continue;
                var rest = new byte[apart[m].Length];
                for (var i = 0; i < rest.Length; i++) rest[i] = apart[m][i] != 0 ? (byte)0 : (byte)1;
                lying.Add(new SurfacePart { Skin = part.Skin, Normals = part.Normals, Triangles = part.Triangles, Limb = part.Limb, Skip = rest, Drawn = part.Drawn });
            }
            foreach (var mesh in Beneath) parts.Add(PartOf(mesh, LayerOf(mesh, limbOf).Limb, null));
            var under = Surface.Create(parts, spacing, garment.Skin.Points, Reach * metre);
            if (under == null) return ties;
            var over = lying.Count > 0 ? Surface.Create(lying, spacing, garment.Skin.Points, OverReach * metre, under) : null;

            /* A robe is not tied to the arms; a sleeve is, to its own. */
            var outside = new byte[rig.Count];
            for (var n = 0; n < rig.Count; n++)
            {
                double sleeve = 0;
                for (var k = n * ClothRig.Carried; k < n * ClothRig.Carried + ClothRig.Carried; k++)
                    if (rig.Shares[k] > 0 && isArm[limbOf[rig.Bones[k]]] != 0) sleeve += rig.Shares[k];
                outside[n] = underArms && sleeve <= Sleeve ? (byte)1 : (byte)0;
            }
            if (over != null) ties.Add(new SurfaceTies(over, rig.Rest, OverWithin * metre, outside, isArm));
            ties.Add(new SurfaceTies(under, rig.Rest, SkinWithin * metre, outside, isArm));
            return ties;
        }

        static SurfacePart PartOf(WornMesh mesh, int[] limb, byte[] skip) => new SurfacePart
        {
            Skin = mesh.Skin,
            Normals = mesh.Normals ?? Surface.NormalsOf(mesh.Skin.Points, mesh.Triangles),
            Triangles = mesh.Triangles,
            Limb = limb,
            Skip = skip,
            Drawn = mesh.Drawn,
        };

        static LayerMesh LayerOf(WornMesh mesh, int[] limbOf)
        {
            var total = mesh.Skin.Count;
            var bone = new int[total];
            var limb = new int[total];
            for (var i = 0; i < total; i++)
            {
                bone[i] = Math.Max(0, mesh.Skin.Lead(i));
                limb[i] = limbOf[bone[i]];
            }
            return new LayerMesh { Points = mesh.Skin.Points, Triangles = mesh.Triangles, Bone = bone, Limb = limb };
        }

        /// <summary>Each bone's line as bound: from its joint to the next one's, or to the middle of what it carries where it has no one next.</summary>
        static float[] BoneLines(BoneSet bones, List<LayerMesh> meshes)
        {
            var count = bones.Count;
            var places = bones.RestPlaces();
            var middle = new double[count * 4];
            foreach (var mesh in meshes)
            {
                for (var i = 0; i < mesh.Bone.Length; i++)
                {
                    var b = mesh.Bone[i] * 4;
                    for (var k = 0; k < 3; k++) middle[b + k] += mesh.Points[i * 3 + k];
                    middle[b + 3] += 1;
                }
            }
            var children = new int[count];
            var next = new int[count];
            for (var b = 0; b < count; b++) next[b] = -1;
            for (var b = 0; b < count; b++)
            {
                var parent = bones.Parents[b];
                if (parent < 0) continue;
                children[parent]++;
                next[parent] = b;
            }
            var lines = new float[count * 6];
            for (var b = 0; b < count; b++)
            for (var k = 0; k < 3; k++)
            {
                lines[b * 6 + k] = (float)places[b * 3 + k];
                if (children[b] == 1) lines[b * 6 + 3 + k] = (float)places[next[b] * 3 + k];
                else if (middle[b * 4 + 3] > 0) lines[b * 6 + 3 + k] = (float)(middle[b * 4 + k] / middle[b * 4 + 3]);
                else lines[b * 6 + 3 + k] = (float)places[b * 3 + k];
            }
            return lines;
        }
    }
}
