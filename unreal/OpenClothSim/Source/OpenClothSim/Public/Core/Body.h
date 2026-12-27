#pragma once

#include "BoneSet.h"
#include "PointTree.h"
#include "Solid.h"

namespace OpenCloth
{
// Skinned points in a `BoneSet`'s bind space: three numbers, four bones and four shares each.
struct Skin
{
    std::vector<float> Points;
    std::vector<int> Index;
    std::vector<float> Weight;

    int Count() const { return Size(Points) / 3; }

    // The bone that carries the most of point `i`, or -1.
    int Lead(int i) const
    {
        auto best = -1;
        float most = 0;
        for (auto k = i * 4; k < i * 4 + 4; k++)
        {
            if (!(Weight[k] > most)) continue;
            most = Weight[k];
            best = Index[k];
        }
        return best;
    }

    void Append(const Skin& other)
    {
        Points.insert(Points.end(), other.Points.begin(), other.Points.end());
        Index.insert(Index.end(), other.Index.begin(), other.Index.end());
        Weight.insert(Weight.end(), other.Weight.begin(), other.Weight.end());
    }
};

// What a garment is worn over. `Use`: 1 for each point to count, or empty for all.
struct Worn
{
    OpenCloth::Skin Skin;
    std::vector<uint8_t> Use;
};

// THE BODY, SOLID: a convex hull of the skin each bone carries, moved by that bone. The same code as
// `threejs/src/core/body.ts`; keep the two the same. Each hull also takes in the points just across its joints, or
// cloth slips into the gap between one bone's skin and the next. Hair is not the body: what the head carries below the
// shoulders is left out, or the head's hull is a wall down the back.
struct Body
{
    // Solids at most: the bones with the most skin.
    static constexpr int Most = 80;
    // A bone with fewer points than this has no solid.
    static constexpr int LeastPoints = 24;
    // Nor has one whose skin is smaller than this across (metres): finger joints.
    static constexpr double LeastSize = 0.072;
    // Solids are drawn in by this much, so cloth lying on the skin starts outside them.
    static constexpr double Shrink = 0.99;

    // `metre`: bind space units in a metre. `up`: the way up in bind space.
    static std::vector<BoneSolid> Solids(const BoneSet& bones, const Skin& skin, double metre, const std::vector<double>& up)
    {
        const auto total = skin.Count();
        const auto& points = skin.Points;
        std::vector<int> lead(total);
        for (auto i = 0; i < total; i++) lead[i] = skin.Lead(i);

        /* HAIR: carried by the head, below both shoulders. */
        const auto rest = bones.RestPlaces();
        auto shoulders = Infinity;
        std::vector<uint8_t> ofHead(bones.Count());
        for (auto b = 0; b < bones.Count(); b++)
            for (auto at = b; at >= 0 && !ofHead[b]; at = bones.Parents[at])
                if (HasAny(bones.Names[at], { "head", "neck" })) ofHead[b] = 1;
        for (auto b = 0; b < bones.Count(); b++)
            if (HasAny(bones.Names[b], { "arm" }) && !HasAny(bones.Names[b], { "fore", "lower", "armature" }) && !ofHead[b])
                shoulders = Min(shoulders, rest[b * 3] * up[0] + rest[b * 3 + 1] * up[1] + rest[b * 3 + 2] * up[2]);
        if (!std::isinf(shoulders))
        {
            std::vector<int> hair;
            for (auto i = 0; i < total; i++)
                if (lead[i] >= 0 && ofHead[lead[i]] && points[i * 3] * up[0] + points[i * 3 + 1] * up[1] + points[i * 3 + 2] * up[2] < shoulders - 0.036 * metre) hair.push_back(i);
            // Nearly everything: a skeleton read wrongly, not a head of hair.
            if (Size(hair) <= 0.6 * total)
                for (const auto i : hair) lead[i] = -1;
        }

        std::vector<std::vector<int>> all(bones.Count());
        std::vector<int> use;
        for (auto i = 0; i < total; i++)
        {
            if (lead[i] < 0) continue;
            all[lead[i]].push_back(i);
            use.push_back(i);
        }
        std::vector<int> owned(bones.Count());
        for (auto b = 0; b < bones.Count(); b++) owned[b] = Size(all[b]);

        /* ACROSS THE JOINTS: a point lends its own bone the nearest points that are another's. */
        PointTree tree(points, use);
        std::vector<int> found(6);
        std::vector<double> foundSq(6);
        std::vector<std::unordered_set<int>> lent(bones.Count());
        for (const auto i : use)
        {
            const auto got = tree.Nearest(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], 6, found, foundSq);
            for (auto k = 0; k < got; k++)
                if (lead[found[k]] != lead[i] && lent[lead[i]].insert(found[k]).second) all[lead[i]].push_back(found[k]);
        }

        std::vector<BoneSolid> made;
        std::vector<int> weights;
        for (auto bone = 0; bone < bones.Count(); bone++)
        {
            if (owned[bone] < LeastPoints) continue;
            double low[] = { Infinity, Infinity, Infinity };
            double high[] = { -Infinity, -Infinity, -Infinity };
            std::vector<float> inBone(all[bone].size() * 3);
            for (auto n = 0; n < Size(all[bone]); n++)
            {
                const auto i = all[bone][n];
                for (auto axis = 0; axis < 3; axis++)
                {
                    low[axis] = Min(low[axis], points[i * 3 + axis]);
                    high[axis] = Max(high[axis], points[i * 3 + axis]);
                }
                ToBone(bones.Inverses, bone, points[i * 3], points[i * 3 + 1], points[i * 3 + 2], inBone, n * 3);
            }
            if (Sqrt(Sq(high[0] - low[0]) + Sq(high[1] - low[1]) + Sq(high[2] - low[2])) < LeastSize * metre) continue;
            // Kept in order, the bone with the most skin first; of two alike, the one found first.
            auto at = Size(weights);
            while (at > 0 && weights[at - 1] < Size(all[bone])) at--;
            weights.insert(weights.begin() + at, Size(all[bone]));
            made.insert(made.begin() + at, { bone, Solid::FromPoints(inBone, Shrink), true });
        }
        if (Size(made) > Most) made.resize(Most);
        return made;
    }

    // The solids with what is worn under a garment added to them.
    static std::vector<BoneSolid> SolidsOver(const BoneSet& bones, const std::vector<BoneSolid>& solids, const std::vector<Worn>& worn)
    {
        std::unordered_map<int, int> solidOf;
        std::vector<std::vector<float>> more(solids.size());
        for (auto c = 0; c < Size(solids); c++) solidOf.emplace(solids[c].Bone, c);
        std::vector<float> p(3);
        for (const auto& under : worn)
        {
            const auto& skin = under.Skin;
            for (auto i = 0; i < skin.Count(); i++)
            {
                if (!under.Use.empty() && !under.Use[i]) continue;
                // A bone with no solid of its own (a twist bone, a finger): the nearest above it that has one.
                auto bone = skin.Lead(i);
                while (bone >= 0 && !solidOf.count(bone)) bone = bones.Parents[bone];
                if (bone < 0) continue;
                ToBone(bones.Inverses, bone, skin.Points[i * 3], skin.Points[i * 3 + 1], skin.Points[i * 3 + 2], p, 0);
                auto& list = more[solidOf[bone]];
                list.insert(list.end(), p.begin(), p.end());
            }
        }
        auto to = solids;
        for (auto c = 0; c < Size(solids); c++)
            if (!more[c].empty()) to[c].Solid = solids[c].Solid.With(more[c]);
        return to;
    }

    // A bind space point in bone `b`'s own space, into `to` at `o`.
    static void ToBone(const std::vector<double>& inverses, int b, double x, double y, double z, std::vector<float>& to, int o)
    {
        const auto e = b * 16;
        to[o] = (float)(inverses[e] * x + inverses[e + 4] * y + inverses[e + 8] * z + inverses[e + 12]);
        to[o + 1] = (float)(inverses[e + 1] * x + inverses[e + 5] * y + inverses[e + 9] * z + inverses[e + 13]);
        to[o + 2] = (float)(inverses[e + 2] * x + inverses[e + 6] * y + inverses[e + 10] * z + inverses[e + 14]);
    }
};
}
