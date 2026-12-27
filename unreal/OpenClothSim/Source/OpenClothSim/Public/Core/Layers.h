#pragma once

#include "Surface.h"

namespace OpenCloth
{
// A mesh as `Layers` reads it.
struct LayerMesh
{
    const std::vector<float>& Points;
    // Three point numbers a triangle; empty when every three points are one.
    const std::vector<int>& Triangles;
    // The bone that carries most of each point, and its limb.
    std::vector<int> Bone, Limb;
};

// WHAT OF THE BODY LIES OVER A GARMENT: belts and their buckles, pouches, buttons, a cape. The garment is kept UNDER these,
// where it is kept out of the rest. The same code as `threejs/src/core/layers.ts`; keep the two the same.
//
// BOTH WAYS ARE LOOKED: from a point in to its bone's line, and as far out the other way. Skin, and what is worn under a
// garment, have the garment outside them. What lies over it has it inside, and nothing of it outside. Points with both, or
// neither, say nothing. Then each PIECE of the mesh (what its triangles join) is as most of its points say, whole: half a
// belt is not under what the other half is over.
class Layers
{
    // Metres: how far in and out a garment is looked for, and how near the line it must be.
    static constexpr double Inward = 0.12;
    static constexpr double Outward = 0.3;
    static constexpr double BesideLine = 0.009;
    // How close the garment's points are taken to be, and the steps of a look along the line.
    static constexpr double Filled = 0.009;
    static constexpr double LookStep = 0.02;
    // About this many points of the body are asked.
    static constexpr double Asked = 7000;
    // With this share of its votes one way a piece is all that way; between, each point is as those near it (metres).
    static constexpr double ClearCut = 0.8;
    static constexpr double VotesNear = 0.05;

    double _metre, _step, _wide;
    const std::vector<float>& _lines;
    const std::vector<uint8_t>& _arms;
    // The garment as points so close together that no line passes between them, its sleeves apart from the rest.
    std::vector<float> _cloth[2];
    CellTable _tables[2];

public:
    Layers(const Layers&) = delete;
    Layers& operator=(const Layers&) = delete;

    // For each of `body`'s meshes, 1 for each point that lies over `garment`; empty for one
    // with none. `lines`: each bone's line, six numbers (from its joint to the next one's).
    // `arms`: 1 for each limb that is an arm: a sleeve says nothing of what lies on the hips beside it.
    // `metre`: bind space units in a metre.
    static std::vector<std::vector<uint8_t>> LyingOver(const std::vector<LayerMesh>& body, const LayerMesh& garment, const std::vector<float>& lines, const std::vector<uint8_t>& arms, double metre)
    {
        std::vector<std::vector<uint8_t>> over;
        auto total = 0;
        for (const auto& mesh : body) total += Size(mesh.Points) / 3;
        Layers layers(garment, lines, arms, metre);
        for (const auto& mesh : body) over.push_back(layers.Over(mesh, total));
        return over;
    }

private:
    Layers(const LayerMesh& garment, const std::vector<float>& lines, const std::vector<uint8_t>& arms, double metre)
        : _lines(lines), _arms(arms)
    {
        _metre = metre;
        auto spacing = Filled * metre;
        std::vector<float> every;
        std::vector<int> of;
        Fill(garment, spacing, every, of);
        int places;
        auto ids = CellTable::Weld(every, 0.6 * spacing, places);
        std::vector<float> body;
        std::vector<float> sleeves;
        for (int i = 0, kept = 0; i < Size(of); i++)
        {
            if (ids[i] != kept) continue;
            kept++;
            auto& to = arms[garment.Limb[of[i]]] != 0 ? sleeves : body;
            for (auto k = 0; k < 3; k++) to.push_back(every[i * 3 + k]);
        }
        _step = LookStep * metre;
        _wide = BesideLine * metre;
        _cloth[0] = body;
        _cloth[1] = sleeves;
        for (auto a = 0; a < 2; a++) _tables[a] = CellTable(_cloth[a], Size(_cloth[a]) / 3, _step);
    }

    // The nearest cloth along a line from a place, as far as `most`.
    double Look(int arm, double x, double y, double z, double dx, double dy, double dz, double most)
    {
        auto& points = _cloth[arm];
        auto& table = _tables[arm];
        auto nearest = Infinity;
        for (auto k = 0; k * _step <= most && std::isinf(nearest); k++)
        {
            auto s = k * _step;
            auto found = table.Round(x + dx * s, y + dy * s, z + dz * s, _step);
            for (auto f = 0; f < found; f++)
            {
                auto j = table.Found[f] * 3;
                auto gx = points[j] - x;
                auto gy = points[j + 1] - y;
                auto gz = points[j + 2] - z;
                auto along = gx * dx + gy * dy + gz * dz;
                if (along <= 0 || along >= nearest || gx * gx + gy * gy + gz * gz - along * along > _wide * _wide) continue;
                nearest = along;
            }
        }
        return nearest;
    }

    // What a point says: 1 over, -1 under, 0 nothing.
    int Ask(const LayerMesh& mesh, int i)
    {
        auto& lines = _lines;
        double x = mesh.Points[i * 3], y = mesh.Points[i * 3 + 1], z = mesh.Points[i * 3 + 2];
        auto b = mesh.Bone[i] * 6;
        auto ex = (double)lines[b + 3] - lines[b];
        auto ey = (double)lines[b + 4] - lines[b + 1];
        auto ez = (double)lines[b + 5] - lines[b + 2];
        auto size = ex * ex + ey * ey + ez * ez;
        auto t = size > 1e-18 ? Min(1, Max(0, ((x - lines[b]) * ex + (y - lines[b + 1]) * ey + (z - lines[b + 2]) * ez) / size)) : 0;
        auto dx = lines[b] + ex * t - x;
        auto dy = lines[b + 1] + ey * t - y;
        auto dz = lines[b + 2] + ez * t - z;
        auto far = Sqrt(dx * dx + dy * dy + dz * dz);
        if (far < 0.01 * _metre) return 0;
        dx /= far;
        dy /= far;
        dz /= far;
        auto arm = _arms[mesh.Limb[i]] != 0 ? 1 : 0;
        auto outward = Look(arm, x, y, z, -dx, -dy, -dz, Outward * _metre);
        auto inward = Look(arm, x, y, z, dx, dy, dz, Min(far, Inward * _metre));
        auto isIn = !std::isinf(inward);
        auto isOut = !std::isinf(outward);
        if (isIn && isOut)
        {
            // Cloth on both sides: only right against it, and then whichever is plainly nearer.
            if (Min(inward, outward) > 0.02 * _metre) return 0;
            return inward * 3 < outward ? 1 : outward * 3 < inward ? -1 : 0;
        }
        return isIn ? 1 : isOut ? -1 : 0;
    }

    std::vector<uint8_t> Over(const LayerMesh& mesh, int total)
    {
        auto& points = mesh.Points;
        auto& index = mesh.Triangles;
        auto count = Size(points) / 3;
        /* ITS PIECES: the points its triangles join. */
        int welded;
        auto ids = CellTable::Weld(points, 1e-4 * _metre, welded);
        std::vector<int> root(welded);
        for (auto i = 0; i < welded; i++) root[i] = i;
        auto corners = !index.empty() ? Size(index) : count;
        for (auto f = 0; f + 2 < corners; f += 3)
        {
            auto a = Top(root, ids[!index.empty() ? index[f] : f]);
            for (auto k = 1; k < 3; k++) root[Top(root, ids[!index.empty() ? index[f + k] : f + k])] = a;
        }
        std::vector<int> size(welded);
        std::vector<int> piece(count);
        for (auto i = 0; i < count; i++)
        {
            piece[i] = Top(root, ids[i]);
            size[piece[i]]++;
        }

        /* A few points of each piece are asked: more of a large one, and enough of a small one. */
        std::vector<int> met(welded);
        std::vector<int> yes(welded);
        std::vector<int> no(welded);
        std::vector<float> asked;
        std::vector<int> said;
        std::vector<int> ofPiece;
        for (auto i = 0; i < count; i++)
        {
            auto p = piece[i];
            auto each = (int)Max(1, Floor(size[p] / Max(16, Asked * size[p] / total)));
            met[p]++;
            if (met[p] % each != 0) continue;
            auto vote = Ask(mesh, i);
            if (vote == 0) continue;
            if (vote > 0) yes[p]++;
            else no[p]++;
            for (auto k = 0; k < 3; k++) asked.push_back(points[i * 3 + k]);
            said.push_back(vote);
            ofPiece.push_back(p);
        }

        auto near = VotesNear * _metre;
        CellTable votes(asked, Size(said), near);
        std::vector<uint8_t> over(count);
        auto any = false;
        for (auto i = 0; i < count; i++)
        {
            auto p = piece[i];
            auto all = yes[p] + no[p];
            if (yes[p] == 0) continue;
            if (yes[p] >= ClearCut * all) over[i] = 1;
            else if (no[p] < ClearCut * all)
            {
                // One piece of both: a body made in one with its belt. Each point as those of the piece near it said.
                double sum = 0;
                auto found = votes.Round(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], near);
                for (auto f = 0; f < found; f++)
                    if (ofPiece[votes.Found[f]] == p) sum += said[votes.Found[f]] * (1 - Sqrt(votes.Apart[f]) / near);
                if (sum > 0) over[i] = 1;
            }
            if (over[i] != 0) any = true;
        }
        if (!any) over.clear();
        return over;
    }

    static int Top(std::vector<int>& root, int from)
    {
        auto i = from;
        while (root[i] != i)
        {
            root[i] = root[root[i]];
            i = root[i];
        }
        return i;
    }

    // A mesh's points, and more inside each triangle with a side longer than `spacing`. `of`: the point of the mesh nearest each.
    static void Fill(const LayerMesh& mesh, double spacing, std::vector<float>& at, std::vector<int>& of)
    {
        auto& points = mesh.Points;
        auto& index = mesh.Triangles;
        auto total = Size(points) / 3;
        for (auto i = 0; i < total; i++)
        {
            for (auto k = 0; k < 3; k++) at.push_back(points[i * 3 + k]);
            of.push_back(i);
        }
        auto corners = !index.empty() ? Size(index) : total;
        for (auto f = 0; f + 2 < corners && Size(of) < total + 400000; f += 3)
        {
            auto a = !index.empty() ? index[f] : f;
            auto b = !index.empty() ? index[f + 1] : f + 1;
            auto c = !index.empty() ? index[f + 2] : f + 2;
            auto longest = Max(Max(Surface::SideOf(points, a, b), Surface::SideOf(points, b, c)), Surface::SideOf(points, a, c));
            auto steps = (int)Min(64, Ceiling(longest / spacing));
            for (auto i = 0; steps > 1 && i <= steps; i++)
            for (auto j = 0; j <= steps - i; j++)
            {
                auto k = steps - i - j;
                if (i == steps || j == steps || k == steps) continue;
                auto u = (double)i / steps;
                auto v = (double)j / steps;
                auto w = (double)k / steps;
                for (auto r = 0; r < 3; r++) at.push_back((float)(points[a * 3 + r] * u + points[b * 3 + r] * v + points[c * 3 + r] * w));
                of.push_back(u >= v && u >= w ? a : v >= w ? b : c);
            }
        }
    }
};
}
