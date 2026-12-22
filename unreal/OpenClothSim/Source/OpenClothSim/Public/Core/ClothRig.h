#pragma once

#include "Common.h"

namespace OpenCloth
{
// A GARMENT'S HANDLES: what the cloth is simulated on. The same code as `threejs/src/core/rig.ts`, whose comments
// say why each rule is there; keep the two the same (`conformance/` checks that they are).
//
// The garment's own triangles are not simulated: a few hundred handles are spread evenly over it, each carried by the
// bones as the cloth round it is, and every drawn point follows the handles near it. "Near" is near in space AND carried
// alike (by the same limb), so a sleeve's handles do not pull the coat's side; and a point is put on its sheet before its
// handles are chosen, so a lining and the cloth over it cannot pass through each other.
class ClothRig
{
public:
    // Handles each drawn point follows.
    static constexpr int Near = 4;
    // Bones each handle is carried by.
    static constexpr int Carried = 6;

    static constexpr int Pool = 16000;
    static constexpr double CarriedApartSpacings = 2.2;
    static constexpr double CarriedAlike = 0.3;
    static constexpr double Sheet = 0.25;
    static constexpr int Joined = 8;
    static constexpr double JoinedWithin = 2.8;
    static constexpr double HeldShare = 0.5;
    static constexpr double DepthMost = 0.7;

    // How many handles.
    int Count = 0;
    // Where each handle rests, in the space the points were given in (three numbers each).
    std::vector<float> Rest;
    // The bones each handle is carried by (`Carried` each, as the points' own bone indices), and each one's share.
    std::vector<int> Bones;
    std::vector<float> Shares;
    // 1 where a handle is held to the body.
    std::vector<uint8_t> Held;
    // Pairs of handles joined in the net.
    std::vector<int> Edges;
    // How far along the cloth each handle is from the nearest held one (0 held; +∞ when none is).
    std::vector<float> Along;
    // That held handle, or -1.
    std::vector<int> Anchor;
    // How far each handle's own points reach off its patch, on either face: pleats, a lining.
    std::vector<float> Depth;
    // For each drawn point: the handle whose patch it is in.
    std::vector<int> Own;
    // For each drawn point: its `Near` handles and each one's share.
    std::vector<int> NearHandles;
    std::vector<float> Weights;
    // How far apart neighbouring handles are.
    double Spacing = 0;

    static double CarriedApartOf(double differ) { return differ <= CarriedAlike ? 0 : (differ - CarriedAlike) * 2 / (2 - CarriedAlike); }

    // Unit vector along the direction a symmetric 3×3 matrix squashes most: a patch's normal.
    static bool Thinnest(double xx, double yy, double zz, double xy, double xz, double yz, float* output)
    {
        auto off = xy * xy + xz * xz + yz * yz;
        auto q = (xx + yy + zz) / 3;
        auto p2 = (xx - q) * (xx - q) + (yy - q) * (yy - q) + (zz - q) * (zz - q) + 2 * off;
        if (p2 < 1e-18) return false;
        auto p = Sqrt(p2 / 6);
        auto a = (xx - q) / p;
        auto b = (yy - q) / p;
        auto c = (zz - q) / p;
        auto d = xy / p;
        auto e = xz / p;
        auto f = yz / p;
        auto half = Min(1, Max(-1, (a * (b * c - f * f) - d * (d * c - f * e) + e * (d * f - b * e)) / 2));
        auto least = q + 2 * p * Cos(Acos(half) / 3 + 2 * Pi / 3);
        const double rows[3][3] = { { xx - least, xy, xz }, { xy, yy - least, yz }, { xz, yz, zz - least } };
        const int pairs[3][2] = { { 0, 1 }, { 0, 2 }, { 1, 2 } };
        double best = 0;
        for (const auto& pair : pairs)
        {
            const double* u = rows[pair[0]];
            const double* v = rows[pair[1]];
            auto x = u[1] * v[2] - u[2] * v[1];
            auto y = u[2] * v[0] - u[0] * v[2];
            auto z = u[0] * v[1] - u[1] * v[0];
            auto size = x * x + y * y + z * z;
            if (size <= best) continue;
            best = size;
            output[0] = (float)x;
            output[1] = (float)y;
            output[2] = (float)z;
        }
        if (best < 1e-24) return false;
        auto length = Sqrt(best);
        output[0] = (float)(output[0] / length);
        output[1] = (float)(output[1] / length);
        output[2] = (float)(output[2] / length);
        return true;
    }

    // The handles for a garment. `points`: its points at rest (any space with the same measure as
    // `spacing`). `skinIndex`/`skinWeight`: the bones carrying each point,
    // four each. `pinned`: 1 for each point held to the body. `carrier`: for each bone, what it is part of (the trunk 0, each limb its own number).
    static ClothRig Build(const std::vector<float>& points, const std::vector<int>& skinIndex, const std::vector<float>& skinWeight, const std::vector<uint8_t>& pinned, double spacing, int most, const std::vector<int>& carrier)
    {
        auto total = Size(points) / 3;
        if (total == 0)
        {
            ClothRig none;
            none.Spacing = spacing;
            return none;
        }

        /* HOW EACH POINT IS CARRIED: its bones' carriers, each with its share. */
        auto kinIndex = skinIndex;
        auto kinWeight = skinWeight;
        if (!carrier.empty())
        {
            std::vector<int> index(total * 4);
            std::vector<float> weight(total * 4);
            for (auto i = 0; i < total; i++)
            {
                for (auto k = i * 4; k < i * 4 + 4; k++)
                {
                    if (!(skinWeight[k] > 0)) continue;
                    auto of = skinIndex[k] >= 0 && skinIndex[k] < Size(carrier) ? carrier[skinIndex[k]] : 0;
                    auto slot = i * 4;
                    while (weight[slot] > 0 && index[slot] != of) slot++;
                    index[slot] = of;
                    weight[slot] = (float)((double)weight[slot] + skinWeight[k]);
                }
            }
            kinIndex = index;
            kinWeight = weight;
        }

        /* WHERE THE HANDLES GO: each new one the point furthest from all the handles so far (in space and in carrying). */
        auto stride = Max(1, (int)Ceiling(total / (double)Pool));
        auto pool = (int)Ceiling(total / (double)stride);
        std::vector<float> reach(pool);
        std::vector<float> off(pool);
        std::vector<float> poolSize(pool);
        for (auto p = 0; p < pool; p++)
        {
            reach[p] = (float)Infinity;
            off[p] = (float)Infinity;
            for (auto k = 0; k < 4; k++)
            {
                double w = kinWeight[p * stride * 4 + k];
                poolSize[p] = (float)(poolSize[p] + w * w);
            }
        }
        auto carriedSeed = (CarriedApartSpacings * spacing) * (CarriedApartSpacings * spacing) / 2;
        std::vector<int> seeds;
        auto next = 0;
        for (auto p = 1; p < pool; p++)
            if (points[p * stride * 3 + 1] > points[next * stride * 3 + 1]) next = p;
        auto gap = Infinity;
        while (Size(seeds) < most)
        {
            auto seed = next * stride;
            seeds.push_back(seed);
            double sx = points[seed * 3], sy = points[seed * 3 + 1], sz = points[seed * 3 + 2];
            double seedSize = poolSize[next];
            double far = -1;
            for (auto p = 0; p < pool; p++)
            {
                auto i = p * stride * 3;
                auto dx = points[i] - sx;
                auto dy = points[i + 1] - sy;
                auto dz = points[i + 2] - sz;
                auto d = dx * dx + dy * dy + dz * dz;
                if (d < reach[p])
                {
                    auto j = p * stride * 4;
                    double shared = 0;
                    for (auto k = 0; k < 4; k++)
                    {
                        double share = kinWeight[j + k];
                        if (share <= 0) continue;
                        auto bone = kinIndex[j + k];
                        for (auto s = 0; s < 4; s++)
                            if (kinWeight[seed * 4 + s] > 0 && kinIndex[seed * 4 + s] == bone) shared += share * kinWeight[seed * 4 + s];
                    }
                    auto all = d + carriedSeed * CarriedApartOf(poolSize[p] + seedSize - 2 * shared);
                    if (all < reach[p])
                    {
                        reach[p] = (float)all;
                        off[p] = (float)d;
                    }
                }
                if (reach[p] > far)
                {
                    far = reach[p];
                    next = p;
                }
            }
            gap = Sqrt(Max(0, far));
            if (gap < spacing) break;
        }
        auto count = Size(seeds);
        double widest = 0;
        for (auto p = 0; p < pool; p++)
            if (off[p] > widest) widest = off[p];
        auto apart = Max(spacing, Min(gap, Sqrt(widest)));
        auto carriedApart = (CarriedApartSpacings * apart) * (CarriedApartSpacings * apart) / 2;

        auto boneCount = 0;
        for (auto i = 0; i < total * 4; i++)
            if (skinWeight[i] > 0 && skinIndex[i] >= boneCount) boneCount = skinIndex[i] + 1;
        boneCount = Max(1, boneCount);

        std::vector<float> rest(count * 3);
        std::vector<int> bones(count * Carried);
        std::vector<float> shares(count * Carried);
        std::vector<int> kin(count * Carried);
        std::vector<float> kinShares(count * Carried);
        std::vector<float> sizes(count);
        const auto CarriedBy = [&](int n) -> void
        {
            auto from = n * Carried;
            for (auto k = from; k < from + Carried; k++) kinShares[k] = 0;
            for (auto k = from; k < from + Carried; k++)
            {
                if (!(shares[k] > 0)) continue;
                auto of = !carrier.empty() ? (bones[k] < Size(carrier) ? carrier[bones[k]] : 0) : bones[k];
                auto slot = from;
                while (kinShares[slot] > 0 && kin[slot] != of) slot++;
                kin[slot] = of;
                kinShares[slot] = (float)((double)kinShares[slot] + shares[k]);
            }
            sizes[n] = 0;
            for (auto k = from; k < from + Carried; k++) sizes[n] = (float)(sizes[n] + (double)kinShares[k] * kinShares[k]);
        };
        for (auto n = 0; n < count; n++)
        {
            auto seed = seeds[n];
            rest[n * 3] = points[seed * 3];
            rest[n * 3 + 1] = points[seed * 3 + 1];
            rest[n * 3 + 2] = points[seed * 3 + 2];
            for (auto k = 0; k < 4; k++)
            {
                bones[n * Carried + k] = skinIndex[seed * 4 + k];
                shares[n * Carried + k] = skinWeight[seed * 4 + k];
            }
            CarriedBy(n);
        }

        /* A GRID OF THE HANDLES, to find the ones near a point without asking them all. */
        double lo[] = { Infinity, Infinity, Infinity };
        double hi[] = { -Infinity, -Infinity, -Infinity };
        for (auto i = 0; i < Size(points); i++)
        {
            auto axis = i % 3;
            if (points[i] < lo[axis]) lo[axis] = points[i];
            if (points[i] > hi[axis]) hi[axis] = points[i];
        }
        auto cell = JoinedWithin * apart;
        auto nx = Max(1, (int)Ceiling((hi[0] - lo[0]) / cell) + 1);
        auto ny = Max(1, (int)Ceiling((hi[1] - lo[1]) / cell) + 1);
        auto nz = Max(1, (int)Ceiling((hi[2] - lo[2]) / cell) + 1);
        const auto Clamp = [&](int v, int n) -> int { return Min(n - 1, Max(0, v)); };
        const auto CellOf = [&](double x, double y, double z) -> int { return Clamp((int)Floor((x - lo[0]) / cell), nx) + nx * (Clamp((int)Floor((y - lo[1]) / cell), ny) + ny * Clamp((int)Floor((z - lo[2]) / cell), nz)); };
        auto cells = nx * ny * nz;
        std::vector<int> starts(cells + 1);
        std::vector<int> listed(count);
        const auto Grid = [&]() -> void
        {
            std::fill(starts.begin(), starts.end(), 0);
            for (auto n = 0; n < count; n++) starts[CellOf(rest[n * 3], rest[n * 3 + 1], rest[n * 3 + 2]) + 1]++;
            for (auto c = 0; c < cells; c++) starts[c + 1] += starts[c];
            std::vector<int> fill(cells);
            std::copy_n((starts).begin(), cells, fill.begin());
            for (auto n = 0; n < count; n++) listed[fill[CellOf(rest[n * 3], rest[n * 3 + 1], rest[n * 3 + 2])]++] = n;
        };

        std::vector<int> found(Joined + 1);
        std::vector<double> foundSq(Joined + 1);
        const auto NearestTo = [&](double x, double y, double z, const std::vector<int>& b, const std::vector<float>& w, int from, int slots, double size, int want, int skip) -> int
        {
            auto got = 0;
            auto cx = Clamp((int)Floor((x - lo[0]) / cell), nx);
            auto cy = Clamp((int)Floor((y - lo[1]) / cell), ny);
            auto cz = Clamp((int)Floor((z - lo[2]) / cell), nz);
            for (auto gz = Max(0, cz - 1); gz <= Min(nz - 1, cz + 1); gz++)
            for (auto gy = Max(0, cy - 1); gy <= Min(ny - 1, cy + 1); gy++)
            for (auto gx = Max(0, cx - 1); gx <= Min(nx - 1, cx + 1); gx++)
            {
                auto c = gx + nx * (gy + ny * gz);
                for (auto at = starts[c]; at < starts[c + 1]; at++)
                {
                    auto n = listed[at];
                    if (n == skip) continue;
                    auto dx = rest[n * 3] - x;
                    auto dy = rest[n * 3 + 1] - y;
                    auto dz = rest[n * 3 + 2] - z;
                    auto d = dx * dx + dy * dy + dz * dz;
                    if (got == want && d >= foundSq[want - 1]) continue;
                    double shared = 0;
                    for (auto k = 0; k < slots; k++)
                    {
                        double share = w[from + k];
                        if (share <= 0) continue;
                        auto bone = b[from + k];
                        for (auto s = n * Carried; s < n * Carried + Carried; s++)
                            if (kinShares[s] > 0 && kin[s] == bone) shared += share * kinShares[s];
                    }
                    d += carriedApart * CarriedApartOf(size + sizes[n] - 2 * shared);
                    if (got == want && d >= foundSq[want - 1]) continue;
                    auto slot = got < want ? got++ : want - 1;
                    while (slot > 0 && foundSq[slot - 1] > d)
                    {
                        foundSq[slot] = foundSq[slot - 1];
                        found[slot] = found[slot - 1];
                        slot--;
                    }
                    foundSq[slot] = d;
                    found[slot] = n;
                }
            }
            return got;
        };
        const auto SizeOf = [&](int i) -> double
        {
            double s = 0;
            for (auto k = 0; k < 4; k++) s += (double)kinWeight[i * 4 + k] * kinWeight[i * 4 + k];
            return s;
        };

        /* EACH POINT'S HANDLE, and each handle moved to the middle of its points and carried as they are. */
        Grid();
        std::vector<int> own(total);
        std::vector<float> members(count);
        std::vector<double> middle(count * 3);
        std::vector<float> carried(count * boneCount);
        std::vector<float> votes(count);
        for (auto i = 0; i < total; i++)
        {
            auto got = NearestTo(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], kinIndex, kinWeight, i * 4, 4, SizeOf(i), 1, -1);
            auto n = got > 0 ? found[0] : -1;
            if (n < 0)
            {
                auto best = Infinity;
                for (auto c = 0; c < count; c++)
                {
                    auto d = Sq(rest[c * 3] - (double)points[i * 3]) + Sq(rest[c * 3 + 1] - (double)points[i * 3 + 1]) + Sq(rest[c * 3 + 2] - (double)points[i * 3 + 2]);
                    if (d < best)
                    {
                        best = d;
                        n = c;
                    }
                }
            }
            own[i] = n;
            members[n] += 1;
            middle[n * 3] += points[i * 3];
            middle[n * 3 + 1] += points[i * 3 + 1];
            middle[n * 3 + 2] += points[i * 3 + 2];
            votes[n] += pinned[i] != 0 ? 1 : 0;
            for (auto k = 0; k < 4; k++)
                if (skinWeight[i * 4 + k] > 0) carried[n * boneCount + skinIndex[i * 4 + k]] = (float)((double)carried[n * boneCount + skinIndex[i * 4 + k]] + skinWeight[i * 4 + k]);
        }
        std::vector<uint8_t> held(count);
        for (auto n = 0; n < count; n++)
        {
            if (members[n] == 0) continue;
            rest[n * 3] = (float)(middle[n * 3] / members[n]);
            rest[n * 3 + 1] = (float)(middle[n * 3 + 1] / members[n]);
            rest[n * 3 + 2] = (float)(middle[n * 3 + 2] / members[n]);
            held[n] = votes[n] >= HeldShare * members[n] ? 1 : 0;
            auto from = n * boneCount;
            double sum = 0;
            for (auto k = 0; k < Carried; k++)
            {
                auto best = -1;
                for (auto b = 0; b < boneCount; b++)
                    if (carried[from + b] > 0 && (best < 0 || carried[from + b] > carried[from + best])) best = b;
                bones[n * Carried + k] = best < 0 ? 0 : best;
                shares[n * Carried + k] = best < 0 ? 0 : carried[from + best];
                if (best >= 0)
                {
                    sum += carried[from + best];
                    carried[from + best] = 0;
                }
            }
            for (auto k = n * Carried; k < n * Carried + Carried; k++) shares[k] = sum > 0 ? (float)(shares[k] / sum) : k == n * Carried ? 1 : 0;
            CarriedBy(n);
        }

        /* EACH HANDLE'S PATCH: the way through it, whether it is a sheet, and how far its points reach off it. */
        std::vector<double> spread(count * 6);
        for (auto i = 0; i < total; i++)
        {
            auto n = own[i];
            auto x = points[i * 3] - (double)rest[n * 3];
            auto y = points[i * 3 + 1] - (double)rest[n * 3 + 1];
            auto z = points[i * 3 + 2] - (double)rest[n * 3 + 2];
            spread[n * 6] += x * x;
            spread[n * 6 + 1] += y * y;
            spread[n * 6 + 2] += z * z;
            spread[n * 6 + 3] += x * y;
            spread[n * 6 + 4] += x * z;
            spread[n * 6 + 5] += y * z;
        }
        std::vector<float> normals(count * 3);
        std::vector<uint8_t> flat(count);
        std::vector<uint8_t> sheet(count);
        std::vector<float> normal(3);
        for (auto n = 0; n < count; n++)
        {
            if (members[n] < 3) continue;
            if (!Thinnest(spread[n * 6], spread[n * 6 + 1], spread[n * 6 + 2], spread[n * 6 + 3], spread[n * 6 + 4], spread[n * 6 + 5], normal.data())) continue;
            normals[n * 3] = normal[0];
            normals[n * 3 + 1] = normal[1];
            normals[n * 3 + 2] = normal[2];
            flat[n] = 1;
            auto through = spread[n * 6] * normal[0] * normal[0] + spread[n * 6 + 1] * normal[1] * normal[1] + spread[n * 6 + 2] * normal[2] * normal[2] +
                          2 * (spread[n * 6 + 3] * normal[0] * normal[1] + spread[n * 6 + 4] * normal[0] * normal[2] + spread[n * 6 + 5] * normal[1] * normal[2]);
            auto across = (spread[n * 6] + spread[n * 6 + 1] + spread[n * 6 + 2] - through) / 2;
            if (through <= Sheet * across) sheet[n] = 1;
        }

        std::vector<float> depth(count);
        for (auto i = 0; i < total; i++)
        {
            auto n = own[i];
            if (flat[n] == 0) continue;
            auto reachOff = Abs(
                ((double)points[i * 3] - rest[n * 3]) * normals[n * 3] + ((double)points[i * 3 + 1] - rest[n * 3 + 1]) * normals[n * 3 + 1] + ((double)points[i * 3 + 2] - rest[n * 3 + 2]) * normals[n * 3 + 2]);
            if (reachOff > depth[n]) depth[n] = (float)reachOff;
        }
        for (auto n = 0; n < count; n++) depth[n] = (float)Min(depth[n], DepthMost * apart);

        /* EACH POINT'S HANDLES: the NEAR nearest to where the point is on the sheet, each with less of a say the further it is. */
        Grid();
        std::vector<int> near(total * Near);
        std::vector<float> weights(total * Near);
        auto offMost = DepthMost * apart;
        const auto EdgeOf = [&](int got) -> double { return got > Near ? Sqrt(foundSq[Near]) : Sqrt(foundSq[got - 1]) * 1.5 + 1e-9; };
        for (auto i = 0; i < total; i++)
        {
            double x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
            auto size = SizeOf(i);
            auto got = NearestTo(x, y, z, kinIndex, kinWeight, i * 4, 4, size, Near + 1, -1);
            if (got > 0)
            {
                auto edge = EdgeOf(got);
                double sum = 0, ox = 0, oy = 0, oz = 0;
                for (auto k = 0; k < Min(Near, got); k++)
                {
                    auto share = Sq(Max(0, 1 - Sqrt(foundSq[k]) / edge));
                    sum += share;
                    auto n = found[k];
                    if (sheet[n] == 0) continue;
                    auto offset = (x - rest[n * 3]) * normals[n * 3] + (y - rest[n * 3 + 1]) * normals[n * 3 + 1] + (z - rest[n * 3 + 2]) * normals[n * 3 + 2];
                    auto farOff = (Abs(offset) / offMost - 0.5) * 2;
                    if (farOff >= 1) continue;
                    auto taken = share * offset * (farOff <= 0 ? 1 : 1 - farOff * farOff * (3 - 2 * farOff));
                    ox += taken * normals[n * 3];
                    oy += taken * normals[n * 3 + 1];
                    oz += taken * normals[n * 3 + 2];
                }
                if (sum > 0 && (ox != 0 || oy != 0 || oz != 0))
                {
                    x -= ox / sum;
                    y -= oy / sum;
                    z -= oz / sum;
                    got = NearestTo(x, y, z, kinIndex, kinWeight, i * 4, 4, size, Near + 1, -1);
                }
            }
            if (got == 0)
            {
                near[i * Near] = own[i];
                weights[i * Near] = 1;
                continue;
            }
            auto kept = Min(Near, got);
            auto edgeAt = EdgeOf(got);
            double total2 = 0;
            for (auto k = 0; k < kept; k++)
            {
                auto share = Sq(Max(0, 1 - Sqrt(foundSq[k]) / edgeAt));
                near[i * Near + k] = found[k];
                weights[i * Near + k] = (float)share;
                total2 += share;
            }
            if (total2 <= 0)
            {
                weights[i * Near] = 1;
                total2 = 1;
            }
            for (auto k = 0; k < kept; k++) weights[i * Near + k] = (float)(weights[i * Near + k] / total2);
        }

        /* THE NET: each handle joined to those near it, and every loose piece of it to the rest. */
        std::vector<int64_t> pairList;
        std::unordered_set<int64_t> pairSet;
        const auto AddPair = [&](int64_t key) -> void
        {
            if (pairSet.insert(key).second) pairList.push_back(key);
        };
        auto within = (JoinedWithin * apart) * (JoinedWithin * apart);
        for (auto n = 0; n < count; n++)
        {
            auto got = NearestTo(rest[n * 3], rest[n * 3 + 1], rest[n * 3 + 2], kin, kinShares, n * Carried, Carried, sizes[n], Joined, n);
            for (auto k = 0; k < got; k++)
            {
                if (foundSq[k] > within) break;
                auto other = found[k];
                AddPair(n < other ? (int64_t)n * count + other : (int64_t)other * count + n);
            }
        }
        std::vector<int> group(count);
        for (auto n = 0; n < count; n++) group[n] = n;
        const auto Top = [&](int n) -> int
        {
            while (group[n] != n)
            {
                group[n] = group[group[n]];
                n = group[n];
            }
            return n;
        };
        for (const auto pair : pairList) group[Top((int)(pair / count))] = Top((int)(pair % count));
        for (auto pass = 0; pass < count; pass++)
        {
            auto first = -1;
            for (auto n = 0; n < count && first < 0; n++)
                if (Top(n) != Top(0)) first = Top(n);
            if (first < 0) break;
            auto best = Infinity;
            int a = -1, b = -1;
            for (auto n = 0; n < count; n++)
            {
                if (Top(n) != first) continue;
                for (auto o = 0; o < count; o++)
                {
                    if (Top(o) == first) continue;
                    auto d = Sq(rest[n * 3] - (double)rest[o * 3]) + Sq(rest[n * 3 + 1] - (double)rest[o * 3 + 1]) + Sq(rest[n * 3 + 2] - (double)rest[o * 3 + 2]);
                    if (d < best)
                    {
                        best = d;
                        a = n;
                        b = o;
                    }
                }
            }
            if (a < 0) break;
            AddPair(a < b ? (int64_t)a * count + b : (int64_t)b * count + a);
            group[Top(a)] = Top(b);
        }
        std::vector<int> edges(Size(pairList) * 2);
        for (auto i = 0; i < Size(pairList); i++)
        {
            edges[i * 2] = (int)(pairList[i] / count);
            edges[i * 2 + 1] = (int)(pairList[i] % count);
        }

        /* HOW FAR ALONG THE CLOTH each handle is from one that is held. */
        std::vector<float> along(count);
        std::vector<int> anchor(count);
        for (auto n = 0; n < count; n++)
        {
            along[n] = (float)Infinity;
            anchor[n] = -1;
        }
        auto edgeCount = Size(edges) / 2;
        std::vector<float> lengths(edgeCount);
        std::vector<int> linkStart(count + 1);
        for (auto e = 0; e < edgeCount; e++)
        {
            int a = edges[e * 2], b = edges[e * 2 + 1];
            lengths[e] = (float)Sqrt(Sq(rest[a * 3] - (double)rest[b * 3]) + Sq(rest[a * 3 + 1] - (double)rest[b * 3 + 1]) + Sq(rest[a * 3 + 2] - (double)rest[b * 3 + 2]));
            linkStart[a + 1]++;
            linkStart[b + 1]++;
        }
        for (auto n = 0; n < count; n++) linkStart[n + 1] += linkStart[n];
        std::vector<int> linkFill(count);
        std::copy_n((linkStart).begin(), count, linkFill.begin());
        std::vector<int> linkTo(Size(edges));
        std::vector<float> linkLength(Size(edges));
        for (auto e = 0; e < edgeCount; e++)
        {
            int a = edges[e * 2], b = edges[e * 2 + 1];
            linkLength[linkFill[a]] = lengths[e];
            linkTo[linkFill[a]++] = b;
            linkLength[linkFill[b]] = lengths[e];
            linkTo[linkFill[b]++] = a;
        }
        for (auto n = 0; n < count; n++)
        {
            if (held[n] == 0) continue;
            along[n] = 0;
            anchor[n] = n;
        }
        std::vector<uint8_t> settled(count);
        for (auto pass = 0; pass < count; pass++)
        {
            auto at = -1;
            for (auto n = 0; n < count; n++)
                if (settled[n] == 0 && !std::isinf(along[n]) && (at < 0 || along[n] < along[at])) at = n;
            if (at < 0) break;
            settled[at] = 1;
            for (auto l = linkStart[at]; l < linkStart[at + 1]; l++)
            {
                auto to = linkTo[l];
                auto d = (double)along[at] + linkLength[l];
                if (d < along[to])
                {
                    along[to] = (float)d;
                    anchor[to] = anchor[at];
                }
            }
        }

        ClothRig rig;
        rig.Count = count;
        rig.Rest = rest;
        rig.Bones = bones;
        rig.Shares = shares;
        rig.Held = held;
        rig.Edges = edges;
        rig.Along = along;
        rig.Anchor = anchor;
        rig.Depth = depth;
        rig.Own = own;
        rig.NearHandles = near;
        rig.Weights = weights;
        rig.Spacing = apart;
        return rig;
    }


};
}
