#pragma once

#include "Body.h"
#include "CellTable.h"

namespace OpenCloth
{
// Where a garment that is cloth itself was last drawn, in the scene.
struct DrawnCloth
{
    std::vector<float> At;
    // Or empty.
    std::vector<float> Normal;
};

// A mesh a surface is made of, in the bones' bind space.
struct SurfacePart
{
    const OpenCloth::Skin& Skin;
    std::vector<float> Normals;
    // Three point numbers a triangle; empty when every three points are one.
    const std::vector<int>& Triangles;
    // The limb each point is part of, 0 for the trunk (`BoneSet::Carriers`).
    std::vector<int> Limb;
    // 1 for each point left out; empty for none.
    std::vector<uint8_t> Skip;
    // For a garment that is cloth: it is met where it is drawn, not where the bones have it.
    std::shared_ptr<const DrawnCloth> Drawn;
};

// THE REAL SKIN, as cloth meets it: points about every centimetre and a half over the body's meshes, each with its way out,
// carried by the bones as the skin itself is. The same code as `threejs/src/core/surface.ts`; keep the two the same.
// A hull bridges every hollow; this bends with the knee.
//
// Every handle REMEMBERS which skin it lies over (`SurfaceTies`) and only walks from there along the skin, so
// it always knows which side of a leg it belongs on. What lies OVER a garment (a belt, a cape) is the same thing turned
// inside out.
class Surface
{
public:
    // Numbers a plane is: a place on the skin (3), the way out there (3), how much each moves over the frame (6), and how
    // high the skin round there stands out of it (1): a cuff, a fold of trousers.
    static constexpr int Plane = 13;
    // Surface points each one is beside, at most.
    static constexpr int BesideMost = 12;
    // Two points are beside each other within this many spacings, when they face alike by this much (a cosine).
    static constexpr double BesideWithin = 1.9;
    static constexpr double FacingAlike = 0.25;
    // Skin shut in on nearly every side within this many spacings (the leg inside a boot) meets no cloth.
    static constexpr double ShutIn = 4;
    // How far round a handle nearer skin is looked for each frame, in spacings.
    static constexpr double SeekWithin = 4;

    int Count;
    // How far apart its points are, about, in bind space.
    double Spacing;
    // Each point and its normal, as bound.
    std::vector<float> Rest;
    std::vector<float> RestNormal;
    // The same in the scene, now and the frame before.
    std::vector<float> At;
    std::vector<float> Normal;
    std::vector<float> AtBefore;
    std::vector<float> NormalBefore;
    // The limb each point is part of: 0 for the trunk.
    std::vector<int> Limb;
    // The points beside point i: Beside[Start[i]] to Beside[Start[i + 1]].
    std::vector<int> Start;
    std::vector<int> Beside;
    // The points where they are now: filled by `SurfaceTies::Seek`.
    CellTable Table;
    // The bones it is moved by.
    std::vector<int> Bones;

    Surface(const Surface&) = delete;
    Surface& operator=(const Surface&) = delete;

private:
    struct Range
    {
        int From, To;
        std::shared_ptr<const DrawnCloth> Drawn;
    };

    int _way;
    // The corners of the meshes that are used, a mesh after another; each point lies between three of them.
    std::vector<Range> _ranges;
    std::vector<int> _cornerPoint, _cornerBone, _between;
    std::vector<float> _cornerRest, _cornerShare, _cornerAt, _share;
    // The points whose normal each corner turns: those it is the first of.
    std::vector<int> _turnStart, _turned;
    // How much of a say each point beside the one asked about has.
    std::vector<float> _say = std::vector<float>(BesideMost);

    // Whether a place is within reach of any of some points: by cells of that size, near enough.
    struct NearCells
    {
        std::vector<double> _low;
        double _reach;
        std::unordered_set<int64_t> _wide;

        NearCells(const std::vector<float>& points, double reach)
        {
            _low = Lowest(points);
            _reach = reach;
            std::unordered_set<int64_t> cells;
            for (auto i = 0; i < Size(points); i += 3)
            {
                auto cx = Cell(points[i], 0);
                auto cy = Cell(points[i + 1], 1);
                auto cz = Cell(points[i + 2], 2);
                if (!cells.insert(Key(cx, cy, cz)).second) continue;
                for (auto x = cx - 1; x <= cx + 1; x++)
                for (auto y = cy - 1; y <= cy + 1; y++)
                for (auto z = cz - 1; z <= cz + 1; z++) _wide.insert(Key(x, y, z));
            }
        }

        static int64_t Key(int64_t x, int64_t y, int64_t z) { return (x * 8192 + y) * 8192 + z; }

        int64_t Cell(double v, int axis) const { return (int64_t)Floor((v - _low[axis]) / _reach) + 1; }

        bool Has(double x, double y, double z) const
        {
            auto cx = Cell(x, 0);
            auto cy = Cell(y, 1);
            auto cz = Cell(z, 2);
            return cx >= 0 && cy >= 0 && cz >= 0 && cx < 8192 && cy < 8192 && cz < 8192 && _wide.count(Key(cx, cy, cz)) > 0;
        }
    };

    // Every place the meshes are sampled at: its three corners, their shares, and its part.
    struct Places
    {
        std::vector<float> At;
        std::vector<double> Facing;
        std::vector<int> From;
        std::vector<double> Shares;
        std::vector<int> Whose;

        void Add(const SurfacePart& part, int s, const NearCells& close, int way, int a, int b, int c, double u, double v, double w)
        {
            auto& points = part.Skin.Points;
            auto& normals = part.Normals;
            auto x = points[a * 3] * u + points[b * 3] * v + points[c * 3] * w;
            auto y = points[a * 3 + 1] * u + points[b * 3 + 1] * v + points[c * 3 + 1] * w;
            auto z = points[a * 3 + 2] * u + points[b * 3 + 2] * v + points[c * 3 + 2] * w;
            if (!close.Has(x, y, z)) return;
            auto nx = normals[a * 3] * u + normals[b * 3] * v + normals[c * 3] * w;
            auto ny = normals[a * 3 + 1] * u + normals[b * 3 + 1] * v + normals[c * 3 + 1] * w;
            auto nz = normals[a * 3 + 2] * u + normals[b * 3 + 2] * v + normals[c * 3 + 2] * w;
            auto size = Sqrt(nx * nx + ny * ny + nz * nz);
            if (!(size > 1e-6)) return;
            At.push_back((float)x);
            At.push_back((float)y);
            At.push_back((float)z);
            Facing.push_back(way * nx / size);
            Facing.push_back(way * ny / size);
            Facing.push_back(way * nz / size);
            From.push_back(a);
            From.push_back(b);
            From.push_back(c);
            Shares.push_back(u);
            Shares.push_back(v);
            Shares.push_back(w);
            Whose.push_back(s);
        }
    };

public:
    // The surface of `parts`, a point about every `spacing`. What is further than
    // `reach` from every one of `near` (the garment's points) is left out: cloth never gets
    // there. Null when nothing is left. `outerOver`: for what lies over the garment, the surface it lies
    // over. Only its outer face is taken.
    static std::shared_ptr<Surface> Create(const std::vector<SurfacePart>& parts, double spacing, const std::vector<float>& near, double reach, const Surface* outerOver = nullptr)
    {
        auto way = outerOver != nullptr ? -1 : 1;
        /* EVERY CORNER, and more inside each triangle too large to be known by its corners: up to three corners and their shares. */
        Places places;
        const NearCells close(near, reach);
        for (auto s = 0; s < Size(parts); s++)
        {
            auto& part = parts[s];
            auto& points = part.Skin.Points;
            auto& index = part.Triangles;
            auto& skip = part.Skip;
            auto total = Size(points) / 3;
            auto corners = !index.empty() ? Size(index) : total;
            std::vector<uint8_t> taken(total);
            for (auto f = 0; f + 2 < corners; f += 3)
            {
                auto a = !index.empty() ? index[f] : f;
                auto b = !index.empty() ? index[f + 1] : f + 1;
                auto c = !index.empty() ? index[f + 2] : f + 2;
                if (!skip.empty() && (skip[a] != 0 || skip[b] != 0 || skip[c] != 0)) continue;
                for (auto k = 0; k < 3; k++)
                {
                    auto i = k == 0 ? a : k == 1 ? b : c;
                    if (taken[i] != 0) continue;
                    taken[i] = 1;
                    places.Add(part, s, close, way, i, i, i, 1, 0, 0);
                }
                auto longest = Max(Max(SideOf(points, a, b), SideOf(points, b, c)), SideOf(points, a, c));
                auto steps = (int)Min(48, Ceiling(longest / spacing));
                for (auto i = 0; steps > 1 && i <= steps; i++)
                for (auto j = 0; j <= steps - i; j++)
                {
                    auto k = steps - i - j;
                    if (i == steps || j == steps || k == steps) continue;
                    places.Add(part, s, close, way, a, b, c, (double)i / steps, (double)j / steps, (double)k / steps);
                }
            }
        }
        auto many = Size(places.Whose);
        if (many == 0) return nullptr;

        /*
         * ONE FOR EACH CELL AND EACH WAY SKIN FACES IN IT: the two faces of a shirt tail are millimetres apart and must not
         * become one. The point kept is the one furthest out, so no skin of the cell stands outside the surface. Its normal
         * is the cell's.
         */
        auto& spots = places.At;
        auto low = Lowest(spots);
        std::unordered_map<int64_t, int> groups;
        std::vector<int> group(many);
        std::vector<double> sum;
        for (auto i = 0; i < many; i++)
        {
            auto nx = places.Facing[i * 3];
            auto ny = places.Facing[i * 3 + 1];
            auto nz = places.Facing[i * 3 + 2];
            auto ax = Abs(nx);
            auto ay = Abs(ny);
            auto az = Abs(nz);
            auto facet = ax >= ay && ax >= az ? (nx > 0 ? 0 : 1) : ay >= az ? (ny > 0 ? 2 : 3) : nz > 0 ? 4 : 5;
            auto cx = (int64_t)Floor((spots[i * 3] - low[0]) / spacing);
            auto cy = (int64_t)Floor((spots[i * 3 + 1] - low[1]) / spacing);
            auto cz = (int64_t)Floor((spots[i * 3 + 2] - low[2]) / spacing);
            auto key = ((cx * 8192 + cy) * 8192 + cz) * 6 + facet;
            const auto known = groups.find(key);
            auto g = known != groups.end() ? known->second : Size(groups);
            if (known == groups.end())
            {
                groups.emplace(key, g);
                for (auto k = 0; k < 3; k++) sum.push_back(0);
            }
            group[i] = g;
            sum[g * 3] += nx;
            sum[g * 3 + 1] += ny;
            sum[g * 3 + 2] += nz;
        }
        auto cells = Size(groups);
        std::vector<int> best(cells);
        std::vector<double> far(cells);
        for (auto g = 0; g < cells; g++) far[g] = -Infinity;
        for (auto i = 0; i < many; i++)
        {
            auto g = group[i];
            auto outward = spots[i * 3] * sum[g * 3] + spots[i * 3 + 1] * sum[g * 3 + 1] + spots[i * 3 + 2] * sum[g * 3 + 2];
            if (outward > far[g])
            {
                far[g] = outward;
                best[g] = i;
            }
        }
        std::vector<float> first(cells * 3);
        std::vector<float> firstNormal(cells * 3);
        for (auto g = 0; g < cells; g++)
        {
            auto size = Sqrt(sum[g * 3] * sum[g * 3] + sum[g * 3 + 1] * sum[g * 3 + 1] + sum[g * 3 + 2] * sum[g * 3 + 2]);
            if (size == 0) size = 1;
            for (auto k = 0; k < 3; k++)
            {
                first[g * 3 + k] = spots[best[g] * 3 + k];
                firstNormal[g * 3 + k] = (float)(sum[g * 3 + k] / size);
            }
        }
        auto open = outerOver != nullptr ? OuterFace(first, firstNormal, *outerOver) : OpenToCloth(first, firstNormal, spacing);
        std::vector<int> kept;
        for (auto g = 0; g < cells; g++)
        {
            if (open[g] == 0) continue;
            kept.push_back(best[g]);
            kept.push_back(g);
        }
        if (kept.empty()) return nullptr;
        return std::shared_ptr<Surface>(new Surface(parts, spacing, way, first, firstNormal, kept, places));
    }

private:
    // `kept`: for each point, the place it was taken from and its cell.
    Surface(const std::vector<SurfacePart>& parts, double spacing, int way, const std::vector<float>& first, const std::vector<float>& firstNormal, const std::vector<int>& kept, const Places& places)
    {
        auto count = Size(kept) / 2;
        Count = count;
        Spacing = spacing;
        _way = way;
        Rest.assign(count * 3, 0);
        RestNormal.assign(count * 3, 0);
        for (auto i = 0; i < count; i++)
        for (auto k = 0; k < 3; k++)
        {
            Rest[i * 3 + k] = first[kept[i * 2 + 1] * 3 + k];
            RestNormal[i * 3 + k] = firstNormal[kept[i * 2 + 1] * 3 + k];
        }

        /* WHAT IS BESIDE WHAT: near, and facing alike. So a walk goes along the skin and never to its other face, or to the other leg. */
        auto reach = BesideWithin * spacing;
        CellTable table(Rest, count, reach);
        Start.assign(count + 1, 0);
        std::vector<int> beside;
        std::vector<int> near(BesideMost);
        std::vector<double> nearApart(BesideMost);
        for (auto i = 0; i < count; i++)
        {
            auto found = table.Round(Rest[i * 3], Rest[i * 3 + 1], Rest[i * 3 + 2], reach);
            auto have = 0;
            for (auto f = 0; f < found; f++)
            {
                auto j = table.Found[f];
                if (j == i) continue;
                auto alike = (double)RestNormal[i * 3] * RestNormal[j * 3] + (double)RestNormal[i * 3 + 1] * RestNormal[j * 3 + 1] + (double)RestNormal[i * 3 + 2] * RestNormal[j * 3 + 2];
                if (!(alike > FacingAlike)) continue;
                // Kept in order, nearest first; of two as near, the lower number.
                auto apart = table.Apart[f];
                auto slot = have;
                while (slot > 0 && (nearApart[slot - 1] > apart || (nearApart[slot - 1] == apart && near[slot - 1] > j))) slot--;
                if (slot >= BesideMost) continue;
                for (auto k = Min(have, BesideMost - 1); k > slot; k--)
                {
                    near[k] = near[k - 1];
                    nearApart[k] = nearApart[k - 1];
                }
                near[slot] = j;
                nearApart[slot] = apart;
                if (have < BesideMost) have++;
            }
            for (auto k = 0; k < have; k++) beside.push_back(near[k]);
            Start[i + 1] = Size(beside);
        }
        Beside = beside;

        /* WHAT MOVES EACH POINT: the corners that are used, posed once each, and the points put between them. */
        Limb.assign(count, 0);
        _between.assign(count * 3, 0);
        _share.assign(count * 3, 0);
        std::vector<int> cornerPoint;
        std::vector<float> cornerRest;
        std::vector<int> cornerBone;
        std::vector<float> cornerShare;
        std::set<int> isUsed;
        for (auto s = 0; s < Size(parts); s++)
        {
            auto& part = parts[s];
            std::vector<int> known(Size(part.Skin.Points) / 3);
            for (auto i = 0; i < Size(known); i++) known[i] = -1;
            auto begin = Size(cornerPoint);
            for (auto i = 0; i < count; i++)
            {
                auto p = kept[i * 2];
                if (places.Whose[p] != s) continue;
                Limb[i] = part.Limb[places.From[p * 3]];
                for (auto k = 0; k < 3; k++)
                {
                    auto corner = places.From[p * 3 + k];
                    if (known[corner] < 0)
                    {
                        known[corner] = Size(cornerPoint);
                        cornerPoint.push_back(corner);
                        for (auto c = 0; c < 3; c++) cornerRest.push_back(part.Skin.Points[corner * 3 + c]);
                        for (auto c = corner * 4; c < corner * 4 + 4; c++)
                        {
                            auto weight = part.Drawn != nullptr ? 0 : part.Skin.Weight[c];
                            cornerBone.push_back(weight > 0 ? part.Skin.Index[c] : 0);
                            cornerShare.push_back(weight);
                            if (weight > 0) isUsed.insert(part.Skin.Index[c]);
                        }
                    }
                    _between[i * 3 + k] = known[corner];
                    _share[i * 3 + k] = (float)places.Shares[p * 3 + k];
                }
            }
            if (Size(cornerPoint) > begin) _ranges.push_back({ begin, Size(cornerPoint), part.Drawn });
        }
        auto corners = Size(cornerPoint);
        _cornerPoint = cornerPoint;
        _cornerRest = cornerRest;
        _cornerBone = cornerBone;
        _cornerShare = cornerShare;
        _cornerAt.assign(corners * 3, 0);
        for (const auto& b : isUsed) Bones.push_back(b);
        _turnStart.assign(corners + 1, 0);
        for (auto i = 0; i < count; i++) _turnStart[_between[i * 3] + 1]++;
        for (auto c = 0; c < corners; c++) _turnStart[c + 1] += _turnStart[c];
        _turned.assign(count, 0);
        auto filled = _turnStart;
        for (auto i = 0; i < count; i++) _turned[filled[_between[i * 3]]++] = i;

        At.assign(count * 3, 0);
        Normal.assign(count * 3, 0);
        AtBefore.assign(count * 3, 0);
        NormalBefore.assign(count * 3, 0);
        Table = CellTable(At, count, SeekWithin * spacing);
    }

public:
    // Puts every point where the bones carry it now. `matrices`: each bone's bind-to-scene matrix. `anew`: nothing was before.
    void Pose(const std::vector<float>& matrices, bool anew)
    {
        auto count = Count;
        auto& at = At;
        auto& normal = Normal;
        auto& cornerAt = _cornerAt;
        auto& turnStart = _turnStart;
        auto& turned = _turned;
        if (!anew)
        {
            AtBefore = at;
            NormalBefore = normal;
        }
        for (const auto& range : _ranges)
        {
            if (range.Drawn != nullptr)
            {
                const auto& drawnAt = range.Drawn->At;
                const auto& drawnNormal = range.Drawn->Normal;
                for (auto c = range.From; c < range.To; c++)
                {
                    auto v = _cornerPoint[c] * 3;
                    for (auto k = 0; k < 3; k++) cornerAt[c * 3 + k] = drawnAt[v + k];
                    for (auto q = turnStart[c]; q < turnStart[c + 1]; q++)
                    {
                        auto i = turned[q] * 3;
                        if (drawnNormal.empty())
                        {
                            for (auto k = 0; k < 3; k++) normal[i + k] = RestNormal[i + k];
                            continue;
                        }
                        auto size = Sqrt((double)drawnNormal[v] * drawnNormal[v] + (double)drawnNormal[v + 1] * drawnNormal[v + 1] + (double)drawnNormal[v + 2] * drawnNormal[v + 2]);
                        if (size == 0) size = 1;
                        for (auto k = 0; k < 3; k++) normal[i + k] = (float)(_way * drawnNormal[v + k] / size);
                    }
                }
                continue;
            }
            for (auto c = range.From; c < range.To; c++)
            {
                double x = _cornerRest[c * 3], y = _cornerRest[c * 3 + 1], z = _cornerRest[c * 3 + 2];
                double m0 = 0, m1 = 0, m2 = 0, m4 = 0, m5 = 0, m6 = 0, m8 = 0, m9 = 0, m10 = 0, m12 = 0, m13 = 0, m14 = 0;
                for (auto k = c * 4; k < c * 4 + 4; k++)
                {
                    double w = _cornerShare[k];
                    if (!(w > 0)) continue;
                    auto b = _cornerBone[k] * 16;
                    m0 += w * matrices[b];
                    m1 += w * matrices[b + 1];
                    m2 += w * matrices[b + 2];
                    m4 += w * matrices[b + 4];
                    m5 += w * matrices[b + 5];
                    m6 += w * matrices[b + 6];
                    m8 += w * matrices[b + 8];
                    m9 += w * matrices[b + 9];
                    m10 += w * matrices[b + 10];
                    m12 += w * matrices[b + 12];
                    m13 += w * matrices[b + 13];
                    m14 += w * matrices[b + 14];
                }
                cornerAt[c * 3] = (float)(m0 * x + m4 * y + m8 * z + m12);
                cornerAt[c * 3 + 1] = (float)(m1 * x + m5 * y + m9 * z + m13);
                cornerAt[c * 3 + 2] = (float)(m2 * x + m6 * y + m10 * z + m14);
                for (auto q = turnStart[c]; q < turnStart[c + 1]; q++)
                {
                    auto i = turned[q] * 3;
                    double nx = RestNormal[i], ny = RestNormal[i + 1], nz = RestNormal[i + 2];
                    auto tx = m0 * nx + m4 * ny + m8 * nz;
                    auto ty = m1 * nx + m5 * ny + m9 * nz;
                    auto tz = m2 * nx + m6 * ny + m10 * nz;
                    auto size = Sqrt(tx * tx + ty * ty + tz * tz);
                    if (size == 0) size = 1;
                    normal[i] = (float)(tx / size);
                    normal[i + 1] = (float)(ty / size);
                    normal[i + 2] = (float)(tz / size);
                }
            }
        }
        for (auto i = 0; i < count; i++)
        {
            auto a = _between[i * 3] * 3;
            auto b = _between[i * 3 + 1] * 3;
            auto c = _between[i * 3 + 2] * 3;
            double u = _share[i * 3], v = _share[i * 3 + 1], w = _share[i * 3 + 2];
            for (auto k = 0; k < 3; k++) at[i * 3 + k] = (float)(cornerAt[a + k] * u + cornerAt[b + k] * v + cornerAt[c + k] * w);
        }
        if (!anew) return;
        AtBefore = at;
        NormalBefore = normal;
    }

    // THE SKIN UNDER A PLACE, AS A PLANE. From point `from`, a walk along the trunk and
    // `limb` to the point nearest (x, y, z), `t` of the way from the last frame to this one,
    // `most` steps at most. Then the surface there, its points blended by how near they are, so cloth
    // sliding over it feels no steps. Written to `to` at `o` (`Plane`). Returns
    // the point walked to.
    //
    // `least`: how far out the cloth is to be. A place nearer than that, or inside, is looked for from where
    // it will be put out at. `scale`: how much larger the points are than in bind space.
    int Under(int from, int limb, double least, double scale, double x, double y, double z, double t, int most, std::vector<float>& to, int o)
    {
        auto& at = At;
        auto& atBefore = AtBefore;
        auto& normal = Normal;
        auto& normalBefore = NormalBefore;
        auto& start = Start;
        auto& beside = Beside;
        auto& limbs = Limb;
        auto& say = _say;
        auto u = 1 - t;
        auto here = from;
        auto qx = x;
        auto qy = y;
        auto qz = z;
        for (auto step = 0; step < most; step++)
        {
            auto g = here * 3;
            auto hx = atBefore[g] * u + at[g] * t;
            auto hy = atBefore[g + 1] * u + at[g + 1] * t;
            auto hz = atBefore[g + 2] * u + at[g + 2] * t;
            auto ax = normalBefore[g] * u + normal[g] * t;
            auto ay = normalBefore[g + 1] * u + normal[g + 1] * t;
            auto az = normalBefore[g + 2] * u + normal[g + 2] * t;
            auto lift = Max(0, least - ((x - hx) * ax + (y - hy) * ay + (z - hz) * az));
            qx = x + ax * lift;
            qy = y + ay * lift;
            qz = z + az * lift;
            auto near = (hx - qx) * (hx - qx) + (hy - qy) * (hy - qy) + (hz - qz) * (hz - qz);
            auto next = -1;
            for (auto k = start[here]; k < start[here + 1]; k++)
            {
                auto other = beside[k];
                if (limbs[other] != 0 && limbs[other] != limb) continue;
                auto j = other * 3;
                auto dx = atBefore[j] * u + at[j] * t - qx;
                auto dy = atBefore[j + 1] * u + at[j + 1] * t - qy;
                auto dz = atBefore[j + 2] * u + at[j + 2] * t - qz;
                auto apart = dx * dx + dy * dy + dz * dz;
                if (apart < near)
                {
                    near = apart;
                    next = other;
                }
            }
            if (next < 0) break;
            here = next;
        }

        /* The surface round there: each point's say falls to nothing two spacings off, past the nearest's own distance. */
        auto h = here * 3;
        auto first = start[here];
        auto end = start[here + 1];
        auto reach = 2 * Spacing * scale;
        double nearest = 0, sum = 0, px = 0, py = 0, pz = 0, nx = 0, ny = 0, nz = 0, mx = 0, my = 0, mz = 0, rx = 0, ry = 0, rz = 0;
        for (auto k = first - 1; k < end; k++)
        {
            // The point itself first.
            auto j = k < first ? h : beside[k] * 3;
            auto jx = atBefore[j] * u + at[j] * t;
            auto jy = atBefore[j + 1] * u + at[j + 1] * t;
            auto jz = atBefore[j + 2] * u + at[j + 2] * t;
            auto apart = Sqrt((jx - qx) * (jx - qx) + (jy - qy) * (jy - qy) + (jz - qz) * (jz - qz));
            if (k < first) nearest = apart;
            auto near = 1 - Max(0, apart - nearest) / reach;
            if (k >= first) say[k - first] = (float)near;
            if (near <= 0) continue;
            auto w = near * near * near;
            sum += w;
            px += w * jx;
            py += w * jy;
            pz += w * jz;
            nx += w * (normalBefore[j] * u + normal[j] * t);
            ny += w * (normalBefore[j + 1] * u + normal[j + 1] * t);
            nz += w * (normalBefore[j + 2] * u + normal[j + 2] * t);
            mx += w * ((double)at[j] - atBefore[j]);
            my += w * ((double)at[j + 1] - atBefore[j + 1]);
            mz += w * ((double)at[j + 2] - atBefore[j + 2]);
            rx += w * ((double)normal[j] - normalBefore[j]);
            ry += w * ((double)normal[j + 1] - normalBefore[j + 1]);
            rz += w * ((double)normal[j + 2] - normalBefore[j + 2]);
        }
        px /= sum;
        py /= sum;
        pz /= sum;
        auto size = Sqrt(nx * nx + ny * ny + nz * nz);
        if (size == 0) size = 1;
        nx /= size;
        ny /= size;
        nz /= size;
        double rise = 0;
        for (auto k = first - 1; k < end; k++)
        {
            double near = k < first ? 1 : say[k - first];
            if (near <= 0) continue;
            auto j = k < first ? h : beside[k] * 3;
            auto high = ((atBefore[j] * u + at[j] * t - px) * nx + (atBefore[j + 1] * u + at[j + 1] * t - py) * ny + (atBefore[j + 2] * u + at[j + 2] * t - pz) * nz) * near;
            if (high > rise) rise = high;
        }
        to[o] = (float)px;
        to[o + 1] = (float)py;
        to[o + 2] = (float)pz;
        to[o + 3] = (float)nx;
        to[o + 4] = (float)ny;
        to[o + 5] = (float)nz;
        to[o + 6] = (float)(mx / sum);
        to[o + 7] = (float)(my / sum);
        to[o + 8] = (float)(mz / sum);
        to[o + 9] = (float)(rx / size);
        to[o + 10] = (float)(ry / size);
        to[o + 11] = (float)(rz / size);
        to[o + 12] = (float)rise;
        return here;
    }

    // `Under` with the points at `at` and `normal` (the end of the frame, or as
    // bound), without what moves: a third of the work, for what is asked of thousands of points.
    int UnderNow(const std::vector<float>& at, const std::vector<float>& normal, int from, int limb, double least, double scale, double x, double y, double z, int most, std::vector<float>& to, int o)
    {
        auto& start = Start;
        auto& beside = Beside;
        auto& limbs = Limb;
        auto& say = _say;
        auto here = from;
        auto qx = x;
        auto qy = y;
        auto qz = z;
        for (auto step = 0;; step++)
        {
            auto g = here * 3;
            auto lift = Max(0, least - ((x - at[g]) * normal[g] + (y - at[g + 1]) * normal[g + 1] + (z - at[g + 2]) * normal[g + 2]));
            qx = x + normal[g] * lift;
            qy = y + normal[g + 1] * lift;
            qz = z + normal[g + 2] * lift;
            if (step >= most) break;
            auto near = (at[g] - qx) * (at[g] - qx) + (at[g + 1] - qy) * (at[g + 1] - qy) + (at[g + 2] - qz) * (at[g + 2] - qz);
            auto next = -1;
            for (auto k = start[here]; k < start[here + 1]; k++)
            {
                auto other = beside[k];
                auto dx = at[other * 3] - qx;
                auto dy = at[other * 3 + 1] - qy;
                auto dz = at[other * 3 + 2] - qz;
                auto apart = dx * dx + dy * dy + dz * dz;
                if (apart < near && (limbs[other] == 0 || limbs[other] == limb))
                {
                    near = apart;
                    next = other;
                }
            }
            if (next < 0) break;
            here = next;
        }
        auto h = here * 3;
        auto first = start[here];
        auto end = start[here + 1];
        auto reach = 2 * Spacing * scale;
        auto nearest = Sqrt((at[h] - qx) * (at[h] - qx) + (at[h + 1] - qy) * (at[h + 1] - qy) + (at[h + 2] - qz) * (at[h + 2] - qz));
        double sum = 1, px = at[h], py = at[h + 1], pz = at[h + 2], nx = normal[h], ny = normal[h + 1], nz = normal[h + 2];
        for (auto k = first; k < end; k++)
        {
            auto j = beside[k] * 3;
            auto dx = at[j] - qx;
            auto dy = at[j + 1] - qy;
            auto dz = at[j + 2] - qz;
            auto near = 1 - Max(0, Sqrt(dx * dx + dy * dy + dz * dz) - nearest) / reach;
            say[k - first] = (float)near;
            if (near <= 0) continue;
            auto w = near * near * near;
            sum += w;
            px += w * at[j];
            py += w * at[j + 1];
            pz += w * at[j + 2];
            nx += w * normal[j];
            ny += w * normal[j + 1];
            nz += w * normal[j + 2];
        }
        px /= sum;
        py /= sum;
        pz /= sum;
        auto size = Sqrt(nx * nx + ny * ny + nz * nz);
        if (size == 0) size = 1;
        nx /= size;
        ny /= size;
        nz /= size;
        auto rise = Max(0, (at[h] - px) * nx + (at[h + 1] - py) * ny + (at[h + 2] - pz) * nz);
        for (auto k = first; k < end; k++)
        {
            double near = say[k - first];
            if (near <= 0) continue;
            auto j = beside[k] * 3;
            auto high = ((at[j] - px) * nx + (at[j + 1] - py) * ny + (at[j + 2] - pz) * nz) * near;
            if (high > rise) rise = high;
        }
        to[o] = (float)px;
        to[o + 1] = (float)py;
        to[o + 2] = (float)pz;
        to[o + 3] = (float)nx;
        to[o + 4] = (float)ny;
        to[o + 5] = (float)nz;
        to[o + 12] = (float)rise;
        return here;
    }

    // How far a place is out of the plane at `o`, off what stands highest round there.
    static double HeightOver(const std::vector<float>& plane, int o, double x, double y, double z) { return (x - plane[o]) * plane[o + 3] + (y - plane[o + 1]) * plane[o + 4] + (z - plane[o + 2]) * plane[o + 5] - plane[o + 12]; }

    // How far apart two points of a mesh are.
    static double SideOf(const std::vector<float>& points, int a, int b)
    {
        auto dx = (double)points[a * 3] - points[b * 3];
        auto dy = (double)points[a * 3 + 1] - points[b * 3 + 1];
        auto dz = (double)points[a * 3 + 2] - points[b * 3 + 2];
        return Sqrt(dx * dx + dy * dy + dz * dz);
    }

    // The lowest corner of a cloud of points.
    static std::vector<double> Lowest(const std::vector<float>& points)
    {
        std::vector<double> low(3);
        for (auto k = 0; k < 3; k++) low[k] = Infinity;
        for (auto i = 0; i < Size(points); i += 3)
        for (auto k = 0; k < 3; k++) low[k] = Min(low[k], points[i + k]);
        return low;
    }

    // A mesh's normals worked out from its triangles, for one that has none.
    static std::vector<float> NormalsOf(const std::vector<float>& points, const std::vector<int>& index)
    {
        std::vector<double> sum(Size(points));
        auto corners = !index.empty() ? Size(index) : Size(points) / 3;
        for (auto f = 0; f + 2 < corners; f += 3)
        {
            auto a = (!index.empty() ? index[f] : f) * 3;
            auto b = (!index.empty() ? index[f + 1] : f + 1) * 3;
            auto c = (!index.empty() ? index[f + 2] : f + 2) * 3;
            auto ux = (double)points[b] - points[a];
            auto uy = (double)points[b + 1] - points[a + 1];
            auto uz = (double)points[b + 2] - points[a + 2];
            auto vx = (double)points[c] - points[a];
            auto vy = (double)points[c + 1] - points[a + 1];
            auto vz = (double)points[c + 2] - points[a + 2];
            for (auto k = 0; k < 3; k++)
            {
                auto i = k == 0 ? a : k == 1 ? b : c;
                sum[i] += uy * vz - uz * vy;
                sum[i + 1] += uz * vx - ux * vz;
                sum[i + 2] += ux * vy - uy * vx;
            }
        }
        std::vector<float> to(Size(points));
        for (auto i = 0; i < Size(to); i += 3)
        {
            auto size = Sqrt(sum[i] * sum[i] + sum[i + 1] * sum[i + 1] + sum[i + 2] * sum[i + 2]);
            if (size == 0) size = 1;
            for (auto k = 0; k < 3; k++) to[i + k] = (float)(sum[i + k] / size);
        }
        return to;
    }

private:
    // 1 for each point cloth could come to. The leg inside a boot, the wall inside a body where a part was cut out: looking
    // out from there, straight and to four sides, other skin is met at once. A thigh beside the other one still sees out to
    // the front and the back.
    static std::vector<uint8_t> OpenToCloth(const std::vector<float>& points, const std::vector<float>& normals, double spacing)
    {
        auto count = Size(points) / 3;
        std::vector<uint8_t> open(count);
        CellTable table(points, count, spacing);
        auto within = 0.75 * spacing;
        for (auto i = 0; i < count; i++)
        {
            double nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
            // Two ways across the normal.
            double ax = Abs(nx) < 0.8 ? 1 : 0;
            auto ay = 1 - ax;
            auto along = ax * nx + ay * ny;
            ax -= along * nx;
            ay -= along * ny;
            auto az = -along * nz;
            auto size = Sqrt(ax * ax + ay * ay + az * az);
            if (size == 0) size = 1;
            ax /= size;
            ay /= size;
            az /= size;
            auto bx = ny * az - nz * ay;
            auto by = nz * ax - nx * az;
            auto bz = nx * ay - ny * ax;
            auto shut = 0;
            for (auto way = 0; way < 5; way++)
            {
                double u = way == 1 ? 1 : way == 2 ? -1 : 0;
                double v = way == 3 ? 1 : way == 4 ? -1 : 0;
                auto c = way == 0 ? 1 : 0.64;
                auto s = way == 0 ? 0 : 0.77;
                auto dx = c * nx + s * (u * ax + v * bx);
                auto dy = c * ny + s * (u * ay + v * by);
                auto dz = c * nz + s * (u * az + v * bz);
                auto met = false;
                for (auto step = 2; step * 0.75 <= ShutIn && !met; step++)
                {
                    auto far = step * 0.75 * spacing;
                    auto found = table.Round(points[i * 3] + dx * far, points[i * 3 + 1] + dy * far, points[i * 3 + 2] + dz * far, within);
                    for (auto f = 0; f < found && !met; f++)
                    {
                        auto j = table.Found[f] * 3;
                        met = normals[j] * dx + normals[j + 1] * dy + normals[j + 2] * dz < -0.1;
                    }
                }
                if (met) shut++;
                // One way open already: it sees out.
                if (way - shut >= 1) break;
            }
            open[i] = shut >= 4 ? (uint8_t)0 : (uint8_t)1;
        }
        return open;
    }

    // 1 for each point of the outer face of what lies over `body`: the skin under it faces the same way. `inward`: its normals, turned inside out.
    static std::vector<uint8_t> OuterFace(const std::vector<float>& points, const std::vector<float>& inward, const Surface& body)
    {
        std::vector<uint8_t> outer(Size(points) / 3);
        CellTable close(body.Rest, body.Count, 3 * body.Spacing);
        CellTable wide(body.Rest, body.Count, 12 * body.Spacing);
        for (auto i = 0; i < Size(outer); i++)
        {
            auto best = Infinity;
            auto under = -1;
            for (auto t = 0; t < 2 && under < 0; t++)
            {
                auto& table = t == 0 ? close : wide;
                auto found = table.Round(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], (t == 0 ? 3 : 12) * body.Spacing);
                for (auto f = 0; f < found; f++)
                {
                    if (table.Apart[f] >= best) continue;
                    best = table.Apart[f];
                    under = table.Found[f];
                }
            }
            if (under < 0) continue;
            auto u = under * 3;
            if ((double)inward[i * 3] * body.RestNormal[u] + (double)inward[i * 3 + 1] * body.RestNormal[u + 1] + (double)inward[i * 3 + 2] * body.RestNormal[u + 2] < -0.2) outer[i] = 1;
        }
        return outer;
    }
};

// Where each handle of a garment is over a surface, `Each` places each.
class SurfaceTies
{
public:
    // The places a handle keeps on a surface: one for each of the two limbs nearest it.
    static constexpr int Each = 2;
    // How near a skin's face a handle must be to be tied to it on the way, in spacings.
    static constexpr double Touch = 1;

    std::shared_ptr<OpenCloth::Surface> Surface;
    // The surface point under each handle as it was made, and now: -1 for none.
    std::vector<int> Made;
    std::vector<int> Now;
    // The limb each may walk along, with the trunk.
    std::vector<int> Limb;
    // How far out of the skin each was made (negative: inside it), in bind space, off what stands highest round there.
    std::vector<float> Off;
    // And how high that stood: a handle made lower than it, but over the skin itself, is let be.
    std::vector<float> Rise;

    // WHERE EACH HANDLE WAS MADE OVER THE SURFACE, none further than `within` from it.
    // `points`: the handles as bound. `outside`: 1 for each that is not kept out of the
    // limbs in `arms` (an arm, for a robe).
    //
    // The nearest that FACES the handle, not the nearest: cloth lying on a thin sleeve is as near its inner face, and tied to
    // that one it would belong inside the arm.
    SurfaceTies(std::shared_ptr<OpenCloth::Surface> over, const std::vector<float>& points, double within, const std::vector<uint8_t>& outside = {}, const std::vector<uint8_t>& arms = {})
        : Surface(std::move(over))
    {
        auto count = Size(points) / 3;
        auto& surface = *Surface;
        auto& rest = surface.Rest;
        auto& restNormal = surface.RestNormal;
        auto& spacing = surface.Spacing;
        Made.assign(count * Each, 0);
        for (auto o = 0; o < Size(Made); o++) Made[o] = -1;
        Limb.assign(count * Each, 0);
        Off.assign(count * Each, 0);
        Rise.assign(count * Each, 0);
        std::vector<float> plane(OpenCloth::Surface::Plane);
        // Looked for near by first, and further off only where nothing was found.
        std::vector<double> steps;
        std::vector<CellTable> tables;
        for (auto k = 0; k < 3; k++)
        {
            auto step = k == 0 ? 2 * spacing : k == 1 ? Min(within, 7 * spacing) : within;
            if (Size(steps) > 0 && step <= steps[Size(steps) - 1]) continue;
            steps.push_back(step);
            tables.emplace_back(rest, surface.Count, step);
        }
        auto limbs = 1;
        for (auto j = 0; j < surface.Count; j++) limbs = Max(limbs, surface.Limb[j] + 1);
        // For each limb: the nearest that faces the handle and the nearest of any, and how far (squared).
        std::vector<int> facing(limbs);
        std::vector<double> facingApart(limbs);
        std::vector<int> any(limbs);
        std::vector<double> anyApart(limbs);
        for (auto i = 0; i < count; i++)
        {
            double x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
            for (auto l = 0; l < limbs; l++)
            {
                facing[l] = -1;
                facingApart[l] = Infinity;
                any[l] = -1;
                anyApart[l] = Infinity;
            }
            for (auto t = 0; t < Size(steps); t++)
            {
                auto& table = tables[t];
                auto found = table.Round(x, y, z, steps[t]);
                for (auto f = 0; f < found; f++)
                {
                    auto j = table.Found[f];
                    auto apart = table.Apart[f];
                    auto l = surface.Limb[j];
                    if (apart >= facingApart[l] && apart >= anyApart[l]) continue;
                    if (!outside.empty() && !arms.empty() && outside[i] != 0 && arms[l] != 0) continue;
                    if (apart < anyApart[l])
                    {
                        anyApart[l] = apart;
                        any[l] = j;
                    }
                    auto outward = (x - rest[j * 3]) * restNormal[j * 3] + (y - rest[j * 3 + 1]) * restNormal[j * 3 + 1] + (z - rest[j * 3 + 2]) * restNormal[j * 3 + 2];
                    // Straight out of it, more or less: not one it only stands beside.
                    if (outward <= 0 || outward * outward < 0.25 * apart || apart >= facingApart[l]) continue;
                    facingApart[l] = apart;
                    facing[l] = j;
                }
                auto known = 0;
                for (auto l = 1; l < limbs; l++)
                    if (facing[l] >= 0) known++;
                if (known >= Each) break;
            }
            auto last = -1;
            for (auto slot = 0; slot < Each; slot++)
            {
                auto l = -1;
                for (auto next = 1; next < limbs; next++)
                    if (next != last && any[next] >= 0 && (l < 0 || anyApart[next] < anyApart[l])) l = next;
                if (l < 0)
                {
                    // No limb near: the trunk alone.
                    if (slot > 0) break;
                    l = 0;
                }
                // The place on the trunk or on the limb, whichever is nearer.
                auto f = l > 0 && facingApart[l] < facingApart[0] ? l : 0;
                auto a = l > 0 && anyApart[l] < anyApart[0] ? l : 0;
                auto j = facing[f];
                // Skin it lies just inside of, much nearer than any that faces it: there it was made.
                if (any[a] >= 0 && (j < 0 || anyApart[a] * 9 < facingApart[f])) j = any[a];
                if (j >= 0)
                {
                    auto o = i * Each + slot;
                    Made[o] = j;
                    Limb[o] = l;
                    surface.UnderNow(rest, restNormal, j, l, 0, 1, x, y, z, 0, plane, 0);
                    Rise[o] = plane[12];
                    Off[o] = (float)OpenCloth::Surface::HeightOver(plane, 0, x, y, z);
                }
                if (l == 0) break;
                last = l;
            }
        }
        Now = Made;
    }

    // SKIN THAT COMES TO THE CLOTH FROM ELSEWHERE. A walk along the skin follows cloth that slides over it, and stays where it
    // is when a leg folds: the calf that swings up under a robe is a hand's breadth away and half a metre along the skin. So
    // once a frame each handle looks round itself for skin that is nearer at the END of the frame than what it is tied to, and
    // that it was on the outside of at the START.
    //
    // Only skin that is about to touch it and is plainly nearer is taken: between two folds as near as each other a handle
    // stays with the one it knows.
    //
    // After `Surface::Pose`, before the frame's steps. `at`: the handles. `baseNow`
    // and `baseBefore`: where the bones carry each, now and the frame before. `scale`: scene
    // units in one of bind space.
    void Seek(const std::vector<float>& at, const std::vector<float>& baseNow, const std::vector<float>& baseBefore, double scale)
    {
        auto& end = Surface->At;
        auto& from = Surface->AtBefore;
        auto& normal = Surface->Normal;
        auto& facing = Surface->NormalBefore;
        auto& limbs = Surface->Limb;
        auto& table = Surface->Table;
        table.Fill(scale);
        auto furthest = OpenCloth::Surface::SeekWithin * Surface->Spacing * scale;
        auto touch = Touch * Surface->Spacing * scale;
        for (auto o = 0; o < Size(Now); o++)
        {
            if (Now[o] < 0) continue;
            auto i = o / Each * 3;
            double x = at[i], y = at[i + 1], z = at[i + 2];
            auto h = Now[o] * 3;
            // Under the skin it is tied to: it is on its way out there, and nothing else is asked.
            if ((x - from[h]) * facing[h] + (y - from[h + 1]) * facing[h + 1] + (z - from[h + 2]) * facing[h + 2] < 0) continue;
            auto ex = x + ((double)baseNow[i] - baseBefore[i]);
            auto ey = y + ((double)baseNow[i + 1] - baseBefore[i + 1]);
            auto ez = z + ((double)baseNow[i + 2] - baseBefore[i + 2]);
            auto best = 0.5 * ((ex - end[h]) * (ex - end[h]) + (ey - end[h + 1]) * (ey - end[h + 1]) + (ez - end[h + 2]) * (ez - end[h + 2]));
            auto found = table.Round(ex, ey, ez, Min(furthest, Sqrt(best)));
            for (auto f = 0; f < found; f++)
            {
                auto j = table.Found[f];
                if (table.Apart[f] >= best || (limbs[j] != 0 && limbs[j] != Limb[o])) continue;
                auto v = j * 3;
                if ((ex - end[v]) * normal[v] + (ey - end[v + 1]) * normal[v + 1] + (ez - end[v + 2]) * normal[v + 2] > touch) continue;
                auto dx = x - from[v];
                auto dy = y - from[v + 1];
                auto dz = z - from[v + 2];
                auto outward = dx * facing[v] + dy * facing[v + 1] + dz * facing[v + 2];
                if (outward <= 0 || outward * outward < 0.25 * (dx * dx + dy * dy + dz * dz)) continue;
                best = table.Apart[f];
                Now[o] = j;
            }
        }
    }
};
}
