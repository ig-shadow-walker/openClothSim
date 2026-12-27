#pragma once

#include "Common.h"

namespace OpenCloth
{
// A SOLID the cloth may not enter, in its bone's own space: what is behind flat sides facing `Directions`,
// each `Reach` out from the origin. Centre and radius are a ball it is all inside.
struct Solid
{
    // Flat sides each solid is cut with.
    static constexpr int Sides = 64;
    // Directions spread evenly over a sphere (three numbers each).
    static const std::vector<float>& Directions()
    {
        static const std::vector<float> made = SphereDirections(Sides);
        return made;
    }

    std::vector<float> Reach;
    double CentreX = 0, CentreY = 0, CentreZ = 0, Radius = 0;

    static std::vector<float> SphereDirections(int count)
    {
        std::vector<float> to(count * 3);
        auto golden = Pi * (3 - Sqrt(5));
        for (auto i = 0; i < count; i++)
        {
            auto y = 1 - 2 * (i + 0.5) / count;
            auto r = Sqrt(1 - y * y);
            to[i * 3] = (float)(Cos(golden * i) * r);
            to[i * 3 + 1] = (float)y;
            to[i * 3 + 2] = (float)(Sin(golden * i) * r);
        }
        return to;
    }

    static double Along(double x, double y, double z, int s)
    {
        const auto& directions = Directions();
        return x * directions[s * 3] + y * directions[s * 3 + 1] + z * directions[s * 3 + 2];
    }

    // The solid round a cloud of points, drawn in towards their middle by `shrink` (1 leaves it as it is).
    static Solid FromPoints(const std::vector<float>& points, double shrink = 1)
    {
        auto count = Size(points) / 3;
        std::vector<float> reach(Sides);
        for (auto s = 0; s < Sides; s++) reach[s] = -(float)Infinity;
        double cx = 0, cy = 0, cz = 0, radius = 0;
        for (auto i = 0; i < count; i++)
        {
            cx += points[i * 3];
            cy += points[i * 3 + 1];
            cz += points[i * 3 + 2];
        }
        cx /= Max(1, count);
        cy /= Max(1, count);
        cz /= Max(1, count);
        for (auto i = 0; i < count; i++)
        {
            auto x = cx + (points[i * 3] - cx) * shrink;
            auto y = cy + (points[i * 3 + 1] - cy) * shrink;
            auto z = cz + (points[i * 3 + 2] - cz) * shrink;
            radius = Max(radius, Sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy) + (z - cz) * (z - cz)));
            for (auto s = 0; s < Sides; s++)
            {
                auto value = Along(x, y, z, s);
                if (value > reach[s]) reach[s] = (float)value;
            }
        }
        return { reach, cx, cy, cz, radius };
    }

    // A capsule as a solid.
    static Solid FromCapsule(double ax, double ay, double az, double bx, double by, double bz, double radius)
    {
        std::vector<float> reach(Sides);
        for (auto s = 0; s < Sides; s++) reach[s] = (float)(Max(Along(ax, ay, az, s), Along(bx, by, bz, s)) + radius);
        return {
            reach,
            (ax + bx) / 2,
            (ay + by) / 2,
            (az + bz) / 2,
            Sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay) + (bz - az) * (bz - az)) / 2 + radius,
        };
    }

    // This solid grown to hold more points of its own space: what a garment worn underneath adds to the body.
    Solid With(const std::vector<float>& points) const
    {
        auto reach = Reach;
        auto radius = Radius;
        for (auto i = 0; i < Size(points); i += 3)
        {
            double x = points[i], y = points[i + 1], z = points[i + 2];
            for (auto s = 0; s < Sides; s++)
            {
                auto value = Along(x, y, z, s);
                if (value > reach[s]) reach[s] = (float)value;
            }
            radius = Max(radius, Sqrt((x - CentreX) * (x - CentreX) + (y - CentreY) * (y - CentreY) + (z - CentreZ) * (z - CentreZ)));
        }
        return { reach, CentreX, CentreY, CentreZ, radius };
    }
};

// A solid and the bone it moves with.
struct BoneSolid
{
    int Bone = 0;
    OpenCloth::Solid Solid;
    // Whether it was made from the body's skin, which cloth then meets itself (`Surface`).
    bool Skin = false;
};
}
