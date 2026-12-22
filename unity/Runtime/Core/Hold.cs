using System;
using System.Text.RegularExpressions;

namespace OpenClothSim.Core
{
    /// <summary>The body regions a garment may be held at. Top is the highest part of the garment itself.</summary>
    [Flags]
    public enum HoldRegion
    {
        None = 0,
        Top = 1,
        Collar = 2,
        Shoulders = 4,
        Chest = 8,
        Waist = 16,
        Hips = 32,
        Arms = 64,
        Legs = 128,
    }

    /// <summary>
    /// WHAT OF A GARMENT IS HELD TO THE BODY. Held cloth moves with the bones, as any skinned mesh does; the rest hangs from it
    /// and swings. Snug cloth (a bodice, a sleeve) should be held: simulated, it sags the centimetre between it and the skin and
    /// the skin shows through. The same code as <c>threejs/src/core/hold.ts</c>; keep the two the same.
    /// </summary>
    public static class Hold
    {
        /// <summary>At or below this freedom a point is held.</summary>
        public const double FreedomHeld = 0.02;
        /// <summary>At or above this it is wholly free.</summary>
        public const double FreedomFull = 0.995;
        /// <summary>The share of a garment's height the region Top holds.</summary>
        public const double DefaultTop = 0.12;

        static bool Has(string name, string pattern) => Regex.IsMatch(name, pattern, RegexOptions.CultureInvariant);

        /// <summary>The body region a bone is in, by its name.</summary>
        public static HoldRegion RegionOfBone(string raw)
        {
            var name = raw.ToLowerInvariant();
            name = name.Substring(name.LastIndexOfAny(new[] { ':', '|' }) + 1);
            name = Regex.Replace(name, "[^a-z0-9]", "");
            if (Has(name, "neck|head")) return HoldRegion.Collar;
            if (Has(name, "shoulder|clavicle|collar")) return HoldRegion.Shoulders;
            if (Has(name, "thigh|leg|calf|shin|knee|foot|toe|ankle")) return HoldRegion.Legs;
            if (Has(name, "arm|elbow|hand|wrist|finger|thumb|index|middle|ring|pinky")) return HoldRegion.Arms;
            if (Has(name, "spine0?[1-9]|chest")) return HoldRegion.Chest;
            if (Has(name, "spine")) return HoldRegion.Waist;
            if (Has(name, "hip|pelvis|root")) return HoldRegion.Hips;
            return HoldRegion.None;
        }

        /// <summary>1 for each point the regions in <paramref name="hold"/> hold. <paramref name="up"/>: the way up in bind space, for Top.</summary>
        public static byte[] ByRegion(BoneSet bones, Skin skin, HoldRegion hold, double top, double[] up)
        {
            var total = skin.Count;
            var held = new byte[total];
            double Height(int i) => skin.Points[i * 3] * up[0] + skin.Points[i * 3 + 1] * up[1] + skin.Points[i * 3 + 2] * up[2];
            double low = double.PositiveInfinity, high = double.NegativeInfinity;
            for (var i = 0; i < total; i++)
            {
                low = Math.Min(low, Height(i));
                high = Math.Max(high, Height(i));
            }
            var line = (hold & HoldRegion.Top) != 0 ? high - (high - low) * top : double.PositiveInfinity;
            var ofRegion = new bool[bones.Count];
            for (var b = 0; b < bones.Count; b++) ofRegion[b] = (RegionOfBone(bones.Names[b]) & hold) != 0;
            for (var i = 0; i < total; i++)
            {
                var lead = skin.Lead(i);
                if (Height(i) >= line || (lead >= 0 && ofRegion[lead])) held[i] = 1;
            }
            return held;
        }

        /// <summary>Each handle's freedom, the mean of its own points'; null when nothing is held back.</summary>
        public static float[] HandleFreedom(int count, int[] own, float[] freedom)
        {
            if (freedom == null) return null;
            var any = false;
            var sum = new float[count];
            var members = new int[count];
            for (var i = 0; i < own.Length; i++)
            {
                if (freedom[i] < FreedomFull) any = true;
                sum[own[i]] = (float)(sum[own[i]] + (freedom[i] >= FreedomFull ? 1 : Math.Max(0, (double)freedom[i])));
                members[own[i]]++;
            }
            if (!any) return null;
            for (var n = 0; n < count; n++) sum[n] = members[n] > 0 ? (float)(sum[n] / (double)members[n]) : 1;
            return sum;
        }

        /// <summary>The share of the way back to the body a partly held handle goes in <paramref name="dt"/> seconds.</summary>
        public static double FreedomPull(double freedom, double dt)
        {
            if (freedom >= 1) return 0;
            if (freedom <= FreedomHeld) return 1;
            return 1 - Math.Exp(-6 * (1 - freedom) / freedom * dt);
        }

        /// <summary>The world's up (y) as a garment's bind space has it, taken to the nearest axis. <paramref name="skin"/>: a trunk bone's bind-to-scene matrix.</summary>
        public static double[] BindUp(float[] skin)
        {
            var to = new double[3];
            var best = 0;
            double most = 0;
            for (var axis = 0; axis < 3; axis++)
            {
                double value = skin[axis * 4 + 1];
                if (Math.Abs(value) <= Math.Abs(most)) continue;
                most = value;
                best = axis;
            }
            to[best] = most < 0 ? -1 : 1;
            return to;
        }

        /// <summary>The way up in a set's bind space, by its first trunk bone as it stands now.</summary>
        public static double[] UpOf(BoneSet bones, float[] world)
        {
            var trunk = System.Math.Max(0, bones.Names.FindIndex(BoneSet.IsTrunk));
            var m = new float[16];
            Matrix.Multiply(world, trunk * 16, bones.Inverses, trunk * 16, m, 0);
            return BindUp(m);
        }
    }
}
