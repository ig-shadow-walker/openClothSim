using System;
using System.Collections.Generic;

namespace OpenClothSim.Core
{
    /// <summary>A cloth's fabric. Each is 0 to 1 except Gravity and MaxDistance.</summary>
    [Serializable]
    public class Fabric
    {
        /// <summary>0 stretches freely, 1 does not stretch at all.</summary>
        public float Stiffness = 0.85f;
        /// <summary>0 folds freely, 1 holds its shape like card.</summary>
        public float Bending = 0.2f;
        /// <summary>0 swings on and on, 1 settles at once.</summary>
        public float Damping = 0.15f;
        /// <summary>0 slides over the body, 1 grips it.</summary>
        public float Friction = 0.3f;
        /// <summary>1 is normal gravity, 0 floats.</summary>
        public float Gravity = 1;
        /// <summary>How far (metres) any of it may swing from where the bones carry it; 0 for no limit but the cloth's own.</summary>
        public float MaxDistance;
    }

    public sealed class GarmentInput
    {
        public BoneSet Bones;
        /// <summary>Each bone's own-space-to-scene matrix now, sixteen numbers each.</summary>
        public float[] World;
        /// <summary>The garment's points, in the bones' bind space, and its normals there (or null).</summary>
        public Skin Skin;
        public float[] Normals;
        /// <summary>1 for each point held to the body.</summary>
        public byte[] Held;
        /// <summary>Each point's painted freedom, 0 (held) to 1, or null. Exactly 1 is not painted and leaves Held as it is.</summary>
        public float[] Freedom;
        public IReadOnlyList<BoneSolid> Solids = new BoneSolid[0];
        public Fabric Fabric = new Fabric();
        /// <summary>Scene units in a metre.</summary>
        public double Metre = 1;
        /// <summary>Metres per second squared.</summary>
        public double G = 9.81;
        /// <summary>How far apart handles are (metres), and how many at most.</summary>
        public double Spacing = 0.036;
        public int Most = 640;
        /// <summary>Whether hands stay outside the cloth.</summary>
        public bool Hands = true;
        /// <summary>The garment's triangles, three point numbers each; null when every three points are one.</summary>
        public int[] Triangles;
        /// <summary>The skin the cloth meets, besides the solids. Null for the solids alone.</summary>
        public Contact Contact;
    }

    /// <summary>
    /// ONE GARMENT'S CLOTH, whole: its handles, its solver and its drawing. Knows nothing of any engine. Each frame, give it the
    /// bones' matrices (<see cref="Step"/>), then have its points written (<see cref="Draw"/>). The same code as
    /// <c>threejs/src/core/garment.ts</c>; keep the two the same.
    /// </summary>
    public sealed class Garment
    {
        public readonly ClothRig Rig;
        public readonly ClothSolver Solver;
        /// <summary>The arms the cloth stays under, or null.</summary>
        public readonly ClothArms Arms;
        /// <summary>The solids, smallest first: where a hand presses cloth on a hip, it is the hip that has the last word.</summary>
        public readonly List<BoneSolid> Solids;
        /// <summary>The drawn points and normals, written by <see cref="Draw"/>.</summary>
        public readonly float[] Position;
        public readonly float[] Normal;
        /// <summary>Each solid's matrix, and each probe, this frame.</summary>
        public readonly float[] SolidsNow;
        public readonly float[] ProbesNow;
        /// <summary>The skin its handles are tied to: what lies over it first, what it lies on last. Empty without contact.</summary>
        public readonly List<SurfaceTies> Ties;
        /// <summary>Where it was last drawn, in the scene: what a garment worn over it meets.</summary>
        public readonly DrawnCloth Drawn;
        readonly BoneSet _bones;
        readonly Skin _skin;
        readonly float[] _normals;
        readonly SmoothDraw _smooth;
        readonly Cover _cover;
        /// <summary>Seconds stepped since it was last drawn.</summary>
        double _waited;
        readonly double _metre;
        readonly List<int> _used = new List<int>();
        /// <summary>The bones that only the skin it meets is moved by.</summary>
        readonly List<int> _worn = new List<int>();
        readonly float[] _skinMatrix, _boneTurn, _base, _carried, _handles;
        double _unit;

        /// <summary>Null when nothing of the garment is free to move: leave it a skinned mesh.</summary>
        public static Garment Create(GarmentInput input)
        {
            var held = (byte[])input.Held.Clone();
            if (input.Freedom != null)
                for (var i = 0; i < held.Length; i++)
                    if (input.Freedom[i] < 1) held[i] = input.Freedom[i] <= Hold.FreedomHeld ? (byte)1 : (byte)0;
            var unit = UnitOf(input.Bones, input.Skin, input.World);
            var rig = ClothRig.Build(input.Skin.Points, input.Skin.Index, input.Skin.Weight, held, input.Spacing * input.Metre / unit, input.Most, input.Bones.Carriers());
            return rig.Count < 3 || Array.IndexOf(rig.Held, (byte)0) < 0 ? null : new Garment(input, rig, unit);
        }

        Garment(GarmentInput input, ClothRig rig, double unit)
        {
            var bones = input.Bones;
            var fabric = input.Fabric;
            _bones = bones;
            _skin = input.Skin;
            _normals = input.Normals;
            _metre = input.Metre;
            _unit = unit;
            Rig = rig;

            Solids = new List<BoneSolid>();
            var sizes = new List<double>();
            foreach (var entry in input.Solids)
            {
                var size = entry.Solid.Radius * Matrix.ScaleOf(input.World, entry.Bone * 16);
                var at = sizes.Count;
                while (at > 0 && sizes[at - 1] > size) at--;
                sizes.Insert(at, size);
                Solids.Insert(at, entry);
            }

            var arms = ClothArms.Find(bones, _metre / unit);
            var under = input.Hands ? arms?.Under(rig, bones) : null;
            ClothUnderArms underArms = null;
            if (under != null)
            {
                Arms = arms;
                underArms = new ClothUnderArms { Under = under, Solids = new byte[Solids.Count], Count = arms.Count };
                for (var c = 0; c < Solids.Count; c++) underArms.Solids[c] = arms.IsLowerArm(Solids[c].Bone) ? (byte)1 : (byte)0;
            }
            ProbesNow = new float[(Arms?.Count ?? 0) * ClothArms.Probe];
            var contact = input.Contact;
            Ties = contact != null
                ? contact.Tie(rig, bones, new WornMesh { Skin = _skin, Normals = _normals, Triangles = input.Triangles }, arms, under != null, _metre / unit)
                : new List<SurfaceTies>();
            ClothSurfaces surfaces = null;
            if (Ties.Count > 0)
            {
                surfaces = new ClothSurfaces { Ties = Ties, Solids = new byte[Solids.Count] };
                for (var c = 0; c < Solids.Count; c++) surfaces.Solids[c] = Solids[c].Skin ? (byte)1 : (byte)0;
            }
            var shapes = new List<Solid>();
            foreach (var entry in Solids) shapes.Add(entry.Solid);
            Solver = new ClothSolver(
                rig,
                new ClothFeel
                {
                    Metre = _metre, Stiffness = fabric.Stiffness, Bending = fabric.Bending, Damping = fabric.Damping, Friction = fabric.Friction,
                    Gravity = fabric.Gravity, G = input.G, MaxDistance = fabric.MaxDistance * _metre,
                },
                shapes,
                unit,
                Hold.HandleFreedom(rig.Count, rig.Own, input.Freedom),
                underArms,
                surfaces);
            var places = new float[rig.Count * 3];
            for (var c = 0; c < Solids.Count; c++)
            {
                for (var n = 0; n < rig.Count; n++) Body.ToBone(bones.Inverses, Solids[c].Bone, rig.Rest[n * 3], rig.Rest[n * 3 + 1], rig.Rest[n * 3 + 2], places, n * 3);
                Solver.Fit(c, places);
            }

            var isUsed = new HashSet<int>();
            for (var k = 0; k < rig.Shares.Length; k++)
                if (rig.Shares[k] > 0 && isUsed.Add(rig.Bones[k])) _used.Add(rig.Bones[k]);
            var isWorn = new HashSet<int>();
            foreach (var ties in Ties)
            foreach (var b in ties.Surface.Bones)
                if (!isUsed.Contains(b) && isWorn.Add(b)) _worn.Add(b);
            _skinMatrix = new float[bones.Count * 16];
            _boneTurn = new float[bones.Count * 4];
            _base = new float[rig.Count * 3];
            _carried = new float[rig.Count * 4];
            _handles = new float[rig.Count * 16];
            SolidsNow = new float[Solids.Count * 16];
            _smooth = SmoothDraw.Create(rig, _skin.Points, _normals);
            Position = new float[_skin.Points.Length];
            Normal = _normals != null ? new float[_normals.Length] : null;
            Drawn = _smooth?.Scene ?? new DrawnCloth { At = new float[_skin.Points.Length], Normal = _normals != null ? new float[_normals.Length] : null };
            if (Ties.Count > 0) _cover = new Cover(rig, _skin.Points, input.Triangles, Ties, _metre / unit, Solver.Pressed, contact.Light ? CoverLimits.Light : CoverLimits.Full);
        }

        /// <summary>Advances the cloth <paramref name="dt"/> seconds to the pose <paramref name="world"/> (each bone's matrix in the scene). <paramref name="ground"/>: its height, negative infinity for none.</summary>
        public void Step(double dt, float[] world, double ground = double.NegativeInfinity)
        {
            Carry(world);
            foreach (var ties in Ties) ties.Surface.Pose(_skinMatrix, false);
            _waited += dt;
            Solver.Advance(dt, _base, SolidsNow, ground, Arms != null ? ProbesNow : null);
        }

        /// <summary>Puts the cloth on the body, hanging and still: after a teleport or a cut to another clip.</summary>
        public void Reset(float[] world, double ground = double.NegativeInfinity)
        {
            Carry(world);
            foreach (var ties in Ties) ties.Surface.Pose(_skinMatrix, true);
            _cover?.Forget();
            Solver.Reset(_base, SolidsNow, ground, Arms != null ? ProbesNow : null);
        }

        /// <summary>Where the bones carry every handle now, and where the solids and the hands are.</summary>
        void Carry(float[] world)
        {
            var rig = Rig;
            var e = _skinMatrix;
            var turns = _boneTurn;
            for (var c = 0; c < Solids.Count; c++) Array.Copy(world, Solids[c].Bone * 16, SolidsNow, c * 16, 16);
            for (var u = 0; u < _used.Count; u++)
            {
                var b = _used[u];
                Matrix.Multiply(world, b * 16, _bones.Inverses, b * 16, e, b * 16);
                var scale = Matrix.RotationOf(e, b * 16, turns, b * 4);
                if (u == 0) _unit = scale > 0 ? scale : 1;
            }
            foreach (var b in _worn) Matrix.Multiply(world, b * 16, _bones.Inverses, b * 16, e, b * 16);
            Arms?.Read(world, _metre, _unit, ProbesNow);
            for (var n = 0; n < rig.Count; n++)
            {
                double rx = rig.Rest[n * 3], ry = rig.Rest[n * 3 + 1], rz = rig.Rest[n * 3 + 2];
                double x = 0, y = 0, z = 0, qx = 0, qy = 0, qz = 0, qw = 0;
                for (var k = n * ClothRig.Carried; k < n * ClothRig.Carried + ClothRig.Carried; k++)
                {
                    double share = rig.Shares[k];
                    if (share <= 0) continue;
                    var b = rig.Bones[k] * 16;
                    x += share * (e[b] * rx + e[b + 4] * ry + e[b + 8] * rz + e[b + 12]);
                    y += share * (e[b + 1] * rx + e[b + 5] * ry + e[b + 9] * rz + e[b + 13]);
                    z += share * (e[b + 2] * rx + e[b + 6] * ry + e[b + 10] * rz + e[b + 14]);
                    // The bones' turns, blended: each the same way round as those before it.
                    var t = rig.Bones[k] * 4;
                    var way = qx * turns[t] + qy * turns[t + 1] + qz * turns[t + 2] + qw * turns[t + 3] < 0 ? -share : share;
                    qx += way * turns[t];
                    qy += way * turns[t + 1];
                    qz += way * turns[t + 2];
                    qw += way * turns[t + 3];
                }
                var size = Math.Sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
                var whole = size > 1e-9;
                _base[n * 3] = (float)x;
                _base[n * 3 + 1] = (float)y;
                _base[n * 3 + 2] = (float)z;
                _carried[n * 4] = whole ? (float)(qx / size) : 0;
                _carried[n * 4 + 1] = whole ? (float)(qy / size) : 0;
                _carried[n * 4 + 2] = whole ? (float)(qz / size) : 0;
                _carried[n * 4 + 3] = whole ? (float)(qw / size) : 1;
            }
        }

        /// <summary>Writes <see cref="Position"/> and <see cref="Normal"/> from where the cloth is. <paramref name="into"/>: the matrix from the scene to the space they are drawn in.</summary>
        public void Draw(double[] into)
        {
            var rig = Rig;
            var turn = Solver.Turn;
            var at = Solver.At;
            var to = _handles;
            var s = _unit;
            for (var n = 0; n < rig.Count; n++)
            {
                // A handle's whole turn: as the bones carry it, then as the cloth has turned from there.
                double ax = turn[n * 4], ay = turn[n * 4 + 1], az = turn[n * 4 + 2], aw = turn[n * 4 + 3];
                double bx = _carried[n * 4], by = _carried[n * 4 + 1], bz = _carried[n * 4 + 2], bw = _carried[n * 4 + 3];
                var x = ax * bw + aw * bx + ay * bz - az * by;
                var y = ay * bw + aw * by + az * bx - ax * bz;
                var z = az * bw + aw * bz + ax * by - ay * bx;
                var w = aw * bw - ax * bx - ay * by - az * bz;
                var o = n * 16;
                to[o] = (float)((1 - 2 * (y * y + z * z)) * s);
                to[o + 1] = (float)(2 * (x * y + w * z) * s);
                to[o + 2] = (float)(2 * (x * z - w * y) * s);
                to[o + 4] = (float)(2 * (x * y - w * z) * s);
                to[o + 5] = (float)((1 - 2 * (x * x + z * z)) * s);
                to[o + 6] = (float)(2 * (y * z + w * x) * s);
                to[o + 8] = (float)(2 * (x * z + w * y) * s);
                to[o + 9] = (float)(2 * (y * z - w * x) * s);
                to[o + 10] = (float)((1 - 2 * (x * x + y * y)) * s);
                double rx = rig.Rest[n * 3], ry = rig.Rest[n * 3 + 1], rz = rig.Rest[n * 3 + 2];
                to[o + 12] = (float)(at[n * 3] - (to[o] * rx + to[o + 4] * ry + to[o + 8] * rz));
                to[o + 13] = (float)(at[n * 3 + 1] - (to[o + 1] * rx + to[o + 5] * ry + to[o + 9] * rz));
                to[o + 14] = (float)(at[n * 3 + 2] - (to[o + 2] * rx + to[o + 6] * ry + to[o + 10] * rz));
                to[o + 15] = 1;
            }
            if (_smooth != null) _smooth.Update(at, to);
            else DrawByHandles();
            _cover?.Settle(Drawn.At, s, _waited);
            _waited = 0;
            SmoothDraw.CarryInto(into, Drawn, Position, Normal);
        }

        /// <summary>A garment with no triangle in its net (a strap, a cord): each point follows its handles.</summary>
        void DrawByHandles()
        {
            var rig = Rig;
            var p = _skin.Points;
            var position = Drawn.At;
            var normal = Drawn.Normal;
            var m = new double[16];
            for (var i = 0; i < p.Length / 3; i++)
            {
                Array.Clear(m, 0, 16);
                for (var k = i * ClothRig.Near; k < i * ClothRig.Near + ClothRig.Near; k++)
                for (var c = 0; c < 16; c++) m[c] += (double)rig.Weights[k] * _handles[rig.NearHandles[k] * 16 + c];
                for (var r = 0; r < 3; r++)
                {
                    position[i * 3 + r] = (float)(m[r] * p[i * 3] + m[4 + r] * p[i * 3 + 1] + m[8 + r] * p[i * 3 + 2] + m[12 + r]);
                    if (normal != null) normal[i * 3 + r] = (float)(m[r] * _normals[i * 3] + m[4 + r] * _normals[i * 3 + 1] + m[8 + r] * _normals[i * 3 + 2]);
                }
            }
        }

        /// <summary>1 for each drawn point that only follows held handles: what a garment worn over this one is kept off.</summary>
        public byte[] HeldPoints()
        {
            var to = new byte[Rig.Own.Length];
            for (var i = 0; i < to.Length; i++)
            {
                to[i] = 1;
                for (var k = i * ClothRig.Near; k < i * ClothRig.Near + ClothRig.Near; k++)
                    if (Rig.Weights[k] > 0 && Rig.Held[Rig.NearHandles[k]] == 0) to[i] = 0;
            }
            return to;
        }

        /// <summary>Scene units in one of the bind space's, by the bone that carries the garment's first point.</summary>
        public static double UnitOf(BoneSet bones, Skin skin, float[] world)
        {
            var lead = 0;
            for (var k = 1; k < 4; k++)
                if (skin.Weight[k] > skin.Weight[lead]) lead = k;
            var m = new float[16];
            Matrix.Multiply(world, skin.Index[lead] * 16, bones.Inverses, skin.Index[lead] * 16, m, 0);
            var scale = Matrix.ScaleOf(m, 0);
            return scale > 0 ? scale : 1;
        }
    }
}
