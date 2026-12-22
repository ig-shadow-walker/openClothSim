using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace OpenClothSim.Core
{
    /// <summary>
    /// EVERY BONE THE CLOTH HAS TO KNOW, as numbers. A garment and the body it is worn on are often separate skins with
    /// separate bone lists, and not always bound in the same space. <see cref="AddSkin"/> joins them: bones are matched by key
    /// (an engine object or a name), and each later skin is carried into the first one's bind space by a bone the two share.
    /// </summary>
    public sealed class BoneSet
    {
        public readonly List<string> Names = new List<string>();
        /// <summary>Each bone's parent in this set, or -1. Set by the engine glue once every skin is in.</summary>
        public readonly List<int> Parents = new List<int>();
        /// <summary>Bind space to each bone's own space, sixteen numbers each.</summary>
        public double[] Inverses = new double[0];
        readonly Dictionary<object, int> _keys = new Dictionary<object, int>();

        public int Count => Names.Count;

        public int IndexOf(object key) => key != null && _keys.TryGetValue(key, out var n) ? n : -1;

        /// <summary>Adds a skin's bones. Returns each one's number in this set; <paramref name="toBind"/> is the matrix from this skin's bind space to the set's.</summary>
        public int[] AddSkin(IReadOnlyList<object> keys, IReadOnlyList<string> names, double[] inverses, out double[] toBind)
        {
            toBind = new double[] { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };
            var fromBind = toBind;
            for (var b = 0; b < keys.Count; b++)
            {
                if (!_keys.TryGetValue(keys[b], out var known)) continue;
                toBind = new double[16];
                Matrix.Multiply(Matrix.Invert(Inverses, known * 16), 0, inverses, b * 16, toBind, 0);
                fromBind = Matrix.Invert(toBind);
                break;
            }
            var map = new int[keys.Count];
            var all = new List<double>(Inverses);
            var own = new double[16];
            for (var b = 0; b < keys.Count; b++)
            {
                if (!_keys.TryGetValue(keys[b], out var n))
                {
                    n = Names.Count;
                    _keys.Add(keys[b], n);
                    Names.Add(names[b]);
                    Parents.Add(-1);
                    Matrix.Multiply(inverses, b * 16, fromBind, 0, own, 0);
                    all.AddRange(own);
                }
                map[b] = n;
            }
            Inverses = all.ToArray();
            return map;
        }

        /// <summary>Where each bone was as the skins were bound (three numbers each).</summary>
        public double[] RestPlaces()
        {
            var to = new double[Count * 3];
            for (var b = 0; b < Count; b++) Array.Copy(Matrix.Invert(Inverses, b * 16), 12, to, b * 3, 3);
            return to;
        }

        const RegexOptions Loose = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        static readonly Regex Trunk = new Regex("hips|pelvis|spine|chest|torso|waist|neck|head|root", Loose);
        static readonly Regex Limb = new Regex("arm|leg|hand|foot|toe|finger|thumb|thigh|calf|shin|knee|elbow|wrist|ankle|shoulder|clavicle", Loose);

        /// <summary>Whether a bone is one of the body's trunk (hips to head), by its name.</summary>
        public static bool IsTrunk(string name) => Trunk.IsMatch(name) && !Limb.IsMatch(name);

        /// <summary>What each bone is part of: 0 for the trunk, and for any other bone the number of the arm, leg or tail it belongs to, all of one limb alike.</summary>
        public int[] Carriers()
        {
            var to = new int[Count];
            for (var n = 0; n < Count; n++)
            {
                if (IsTrunk(Names[n])) continue;
                var top = n;
                for (var up = Parents[n]; up >= 0 && !IsTrunk(Names[up]); up = Parents[up]) top = up;
                to[n] = top + 1;
            }
            return to;
        }
    }
}
