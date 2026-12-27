using System;
using System.Collections.Generic;

namespace OpenClothSim.Core
{
    /// <summary>
    /// A SOLID the cloth may not enter, in its bone's own space: what is behind flat sides facing <see cref="Directions"/>,
    /// each <see cref="Reach"/> out from the origin. Centre and radius are a ball it is all inside.
    /// </summary>
    public sealed class Solid
    {
        /// <summary>Flat sides each solid is cut with.</summary>
        public const int Sides = 64;
        /// <summary>Directions spread evenly over a sphere (three numbers each).</summary>
        public static readonly float[] Directions = SphereDirections(Sides);

        public float[] Reach;
        public double CentreX, CentreY, CentreZ, Radius;

        static float[] SphereDirections(int count)
        {
            var to = new float[count * 3];
            var golden = Math.PI * (3 - Math.Sqrt(5));
            for (var i = 0; i < count; i++)
            {
                var y = 1 - 2 * (i + 0.5) / count;
                var r = Math.Sqrt(1 - y * y);
                to[i * 3] = (float)(Math.Cos(golden * i) * r);
                to[i * 3 + 1] = (float)y;
                to[i * 3 + 2] = (float)(Math.Sin(golden * i) * r);
            }
            return to;
        }

        static double Along(double x, double y, double z, int s) => x * Directions[s * 3] + y * Directions[s * 3 + 1] + z * Directions[s * 3 + 2];

        /// <summary>The solid round a cloud of points, drawn in towards their middle by <paramref name="shrink"/> (1 leaves it as it is).</summary>
        public static Solid FromPoints(float[] points, double shrink = 1)
        {
            var count = points.Length / 3;
            var reach = new float[Sides];
            for (var s = 0; s < Sides; s++) reach[s] = float.NegativeInfinity;
            double cx = 0, cy = 0, cz = 0, radius = 0;
            for (var i = 0; i < count; i++)
            {
                cx += points[i * 3];
                cy += points[i * 3 + 1];
                cz += points[i * 3 + 2];
            }
            cx /= Math.Max(1, count);
            cy /= Math.Max(1, count);
            cz /= Math.Max(1, count);
            for (var i = 0; i < count; i++)
            {
                var x = cx + (points[i * 3] - cx) * shrink;
                var y = cy + (points[i * 3 + 1] - cy) * shrink;
                var z = cz + (points[i * 3 + 2] - cz) * shrink;
                radius = Math.Max(radius, Math.Sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz)));
                for (var s = 0; s < Sides; s++)
                {
                    var value = Along(x, y, z, s);
                    if (value > reach[s]) reach[s] = (float)value;
                }
            }
            return new Solid { Reach = reach, CentreX = cx, CentreY = cy, CentreZ = cz, Radius = radius };
        }

        /// <summary>A capsule as a solid.</summary>
        public static Solid FromCapsule(double ax, double ay, double az, double bx, double by, double bz, double radius)
        {
            var reach = new float[Sides];
            for (var s = 0; s < Sides; s++) reach[s] = (float)(Math.Max(Along(ax, ay, az, s), Along(bx, by, bz, s)) + radius);
            return new Solid
            {
                Reach = reach,
                CentreX = (ax + bx) / 2,
                CentreY = (ay + by) / 2,
                CentreZ = (az + bz) / 2,
                Radius = Math.Sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay) + (bz - az) * (bz - az)) / 2 + radius,
            };
        }

        /// <summary>This solid grown to hold more points of its own space: what a garment worn underneath adds to the body.</summary>
        public Solid With(IReadOnlyList<float> points)
        {
            var reach = (float[])Reach.Clone();
            var radius = Radius;
            for (var i = 0; i < points.Count; i += 3)
            {
                double x = points[i], y = points[i + 1], z = points[i + 2];
                for (var s = 0; s < Sides; s++)
                {
                    var value = Along(x, y, z, s);
                    if (value > reach[s]) reach[s] = (float)value;
                }
                radius = Math.Max(radius, Math.Sqrt((x - CentreX) * (x - CentreX) + (y - CentreY) * (y - CentreY) + (z - CentreZ) * (z - CentreZ)));
            }
            return new Solid { Reach = reach, CentreX = CentreX, CentreY = CentreY, CentreZ = CentreZ, Radius = radius };
        }
    }

    /// <summary>A solid and the bone it moves with. <see cref="Skin"/>: whether it was made from the body's skin, which cloth then meets itself (<see cref="Surface"/>).</summary>
    public struct BoneSolid
    {
        public int Bone;
        public Solid Solid;
        public bool Skin;

        public BoneSolid(int bone, Solid solid, bool skin = false)
        {
            Bone = bone;
            Solid = solid;
            Skin = skin;
        }
    }
}
