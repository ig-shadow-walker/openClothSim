using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace OpenClothSim.Core
{
    /// <summary>Skinned points in a <see cref="BoneSet"/>'s bind space: three numbers, four bones and four shares each.</summary>
    public sealed class Skin
    {
        public float[] Points;
        public int[] Index;
        public float[] Weight;

        public int Count => Points.Length / 3;

        /// <summary>The bone that carries the most of point <paramref name="i"/>, or -1.</summary>
        public int Lead(int i)
        {
            var best = -1;
            float most = 0;
            for (var k = i * 4; k < i * 4 + 4; k++)
            {
                if (!(Weight[k] > most)) continue;
                most = Weight[k];
                best = Index[k];
            }
            return best;
        }

        public static Skin Join(IReadOnlyList<Skin> skins)
        {
            var points = new List<float>();
            var index = new List<int>();
            var weight = new List<float>();
            foreach (var skin in skins)
            {
                points.AddRange(skin.Points);
                index.AddRange(skin.Index);
                weight.AddRange(skin.Weight);
            }
            return new Skin { Points = points.ToArray(), Index = index.ToArray(), Weight = weight.ToArray() };
        }
    }

    /// <summary>What a garment is worn over. <see cref="Use"/>: 1 for each point to count, or null for all.</summary>
    public struct Worn
    {
        public Skin Skin;
        public byte[] Use;
    }

    /// <summary>
    /// THE BODY, SOLID: a convex hull of the skin each bone carries, moved by that bone. The same code as
    /// <c>threejs/src/core/body.ts</c>; keep the two the same. Each hull also takes in the points just across its joints, or
    /// cloth slips into the gap between one bone's skin and the next. Hair is not the body: what the head carries below the
    /// shoulders is left out, or the head's hull is a wall down the back.
    /// </summary>
    public static class Body
    {
        const RegexOptions Loose = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        static readonly Regex Head = new Regex("head|neck", Loose);
        static readonly Regex ArmName = new Regex("arm", Loose);
        static readonly Regex NotUpperArm = new Regex("fore|lower|armature", Loose);
        /// <summary>Solids at most: the bones with the most skin.</summary>
        const int Most = 80;
        /// <summary>A bone with fewer points than this has no solid.</summary>
        const int LeastPoints = 24;
        /// <summary>Nor has one whose skin is smaller than this across (metres): finger joints.</summary>
        const double LeastSize = 0.072;
        /// <summary>Solids are drawn in by this much, so cloth lying on the skin starts outside them.</summary>
        const double Shrink = 0.99;

        /// <summary><paramref name="metre"/>: bind space units in a metre. <paramref name="up"/>: the way up in bind space.</summary>
        public static List<BoneSolid> Solids(BoneSet bones, Skin skin, double metre, double[] up)
        {
            var total = skin.Count;
            var points = skin.Points;
            var lead = new int[total];
            for (var i = 0; i < total; i++) lead[i] = skin.Lead(i);

            /* HAIR: carried by the head, below both shoulders. */
            var rest = bones.RestPlaces();
            var shoulders = double.PositiveInfinity;
            var ofHead = new bool[bones.Count];
            for (var b = 0; b < bones.Count; b++)
                for (var at = b; at >= 0 && !ofHead[b]; at = bones.Parents[at])
                    if (Head.IsMatch(bones.Names[at])) ofHead[b] = true;
            for (var b = 0; b < bones.Count; b++)
                if (ArmName.IsMatch(bones.Names[b]) && !NotUpperArm.IsMatch(bones.Names[b]) && !ofHead[b])
                    shoulders = Math.Min(shoulders, rest[b * 3] * up[0] + rest[b * 3 + 1] * up[1] + rest[b * 3 + 2] * up[2]);
            if (!double.IsInfinity(shoulders))
            {
                var hair = new List<int>();
                for (var i = 0; i < total; i++)
                    if (lead[i] >= 0 && ofHead[lead[i]] && points[i * 3] * up[0] + points[i * 3 + 1] * up[1] + points[i * 3 + 2] * up[2] < shoulders - 0.036 * metre) hair.Add(i);
                // Nearly everything: a skeleton read wrongly, not a head of hair.
                if (hair.Count <= 0.6 * total)
                    foreach (var i in hair) lead[i] = -1;
            }

            var all = new List<int>[bones.Count];
            for (var b = 0; b < bones.Count; b++) all[b] = new List<int>();
            var use = new List<int>();
            for (var i = 0; i < total; i++)
            {
                if (lead[i] < 0) continue;
                all[lead[i]].Add(i);
                use.Add(i);
            }
            var owned = new int[bones.Count];
            for (var b = 0; b < bones.Count; b++) owned[b] = all[b].Count;

            /* ACROSS THE JOINTS: a point lends its own bone the nearest points that are another's. */
            var tree = new PointTree(points, use);
            var found = new int[6];
            var foundSq = new double[6];
            var lent = new HashSet<int>[bones.Count];
            for (var b = 0; b < bones.Count; b++) lent[b] = new HashSet<int>();
            foreach (var i in use)
            {
                var got = tree.Nearest(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], 6, found, foundSq);
                for (var k = 0; k < got; k++)
                    if (lead[found[k]] != lead[i] && lent[lead[i]].Add(found[k])) all[lead[i]].Add(found[k]);
            }

            var made = new List<BoneSolid>();
            var weights = new List<int>();
            for (var bone = 0; bone < bones.Count; bone++)
            {
                if (owned[bone] < LeastPoints) continue;
                double[] low = { double.PositiveInfinity, double.PositiveInfinity, double.PositiveInfinity };
                double[] high = { double.NegativeInfinity, double.NegativeInfinity, double.NegativeInfinity };
                var inBone = new float[all[bone].Count * 3];
                for (var n = 0; n < all[bone].Count; n++)
                {
                    var i = all[bone][n];
                    for (var axis = 0; axis < 3; axis++)
                    {
                        low[axis] = Math.Min(low[axis], points[i * 3 + axis]);
                        high[axis] = Math.Max(high[axis], points[i * 3 + axis]);
                    }
                    ToBone(bones.Inverses, bone, points[i * 3], points[i * 3 + 1], points[i * 3 + 2], inBone, n * 3);
                }
                double ex = high[0] - low[0], ey = high[1] - low[1], ez = high[2] - low[2];
                if (Math.Sqrt(ex * ex + ey * ey + ez * ez) < LeastSize * metre) continue;
                // Kept in order, the bone with the most skin first; of two alike, the one found first.
                var at = weights.Count;
                while (at > 0 && weights[at - 1] < all[bone].Count) at--;
                weights.Insert(at, all[bone].Count);
                made.Insert(at, new BoneSolid(bone, Solid.FromPoints(inBone, Shrink), true));
            }
            if (made.Count > Most) made.RemoveRange(Most, made.Count - Most);
            return made;
        }

        /// <summary>The solids with what is worn under a garment added to them.</summary>
        public static List<BoneSolid> SolidsOver(BoneSet bones, IReadOnlyList<BoneSolid> solids, IReadOnlyList<Worn> worn)
        {
            var solidOf = new Dictionary<int, int>();
            var more = new List<float>[solids.Count];
            for (var c = 0; c < solids.Count; c++)
            {
                if (!solidOf.ContainsKey(solids[c].Bone)) solidOf.Add(solids[c].Bone, c);
                more[c] = new List<float>();
            }
            var p = new float[3];
            foreach (var under in worn)
            {
                var skin = under.Skin;
                for (var i = 0; i < skin.Count; i++)
                {
                    if (under.Use != null && under.Use[i] == 0) continue;
                    // A bone with no solid of its own (a twist bone, a finger): the nearest above it that has one.
                    var bone = skin.Lead(i);
                    while (bone >= 0 && !solidOf.ContainsKey(bone)) bone = bones.Parents[bone];
                    if (bone < 0) continue;
                    ToBone(bones.Inverses, bone, skin.Points[i * 3], skin.Points[i * 3 + 1], skin.Points[i * 3 + 2], p, 0);
                    more[solidOf[bone]].AddRange(p);
                }
            }
            var to = new List<BoneSolid>();
            for (var c = 0; c < solids.Count; c++) to.Add(new BoneSolid(solids[c].Bone, more[c].Count > 0 ? solids[c].Solid.With(more[c]) : solids[c].Solid, solids[c].Skin));
            return to;
        }

        /// <summary>A bind space point in bone <paramref name="b"/>'s own space, into <paramref name="to"/> at <paramref name="o"/>.</summary>
        public static void ToBone(double[] inverses, int b, double x, double y, double z, float[] to, int o)
        {
            var e = b * 16;
            to[o] = (float)(inverses[e] * x + inverses[e + 4] * y + inverses[e + 8] * z + inverses[e + 12]);
            to[o + 1] = (float)(inverses[e + 1] * x + inverses[e + 5] * y + inverses[e + 9] * z + inverses[e + 13]);
            to[o + 2] = (float)(inverses[e + 2] * x + inverses[e + 6] * y + inverses[e + 10] * z + inverses[e + 14]);
        }
    }
}
