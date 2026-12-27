#pragma once

#include "BoneSet.h"
#include "ClothRig.h"

namespace OpenCloth
{
// HANDS STAY OUT OF THE CLOTH. The same code as `threejs/src/core/arms.ts`; keep the two the same.
//
// An arm is always OUTSIDE a robe, a skirt or a coat's tails: the cloth is between it and the body. As solids, a hand
// would put cloth out by its nearest side, as often over the hand as under it, and fingers would go between the handles.
// So the arms are a few PROBES (the forearm, the palm, each finger's knuckle and tip), each with the way out of the body
// where it is, and `ClothSolver` keeps cloth near one on the body's side of it. Not a sleeve, and nothing of
// a garment worn OVER the arm (a closed cloak): those keep the arm's solids.
class ClothArms
{
public:
    // Numbers a probe is each frame: where it is (3), the way out of the body there (3), how thick the arm is there (1).
    static constexpr int Probe = 7;


    // Half as thick as a palm, a finger, a wrist and an elbow are, of an adult's 1.8 m (metres).
    static constexpr double Palm = 0.018;
    static constexpr double Tip = 0.01;
    static constexpr double Wrist = 0.03;
    static constexpr double Elbow = 0.042;
    // Cloth this much an arm's is its sleeve.
    static constexpr double Sleeve = 0.2;
    // A garment lies over an arm when this share of its cloth beside the forearm is on the far side from the body.
    static constexpr double Over = 0.5;

    // A place between two bones (or past the first, away from its parent, when To is -1), and how thick the arm is there.
    struct Place
    {
        int From, To;
        double Along, Radius;
    };

    struct Arm
    {
        int Upper, Lower, Hand;
        std::vector<uint8_t> Bones;
        std::vector<Place> Probes;
    };

    std::vector<Arm> _arms;
    // The body's core, that "out" is measured from: pairs of bones (each thigh, each shin, hips to head last).
    std::vector<std::pair<int, int>> _core;
    std::vector<int> _parents;

    // How many probes there are.
    int Count = 0;

    // The arms of a skeleton, `metre` bind space units in a metre. Null where no arm or no core can be read.
    static std::unique_ptr<ClothArms> Find(const BoneSet& bones, double metre)
    {
        const auto& names = bones.Names;
        const auto& parents = bones.Parents;
        auto places = bones.RestPlaces();
        auto arms = std::make_unique<ClothArms>();
        arms->_parents = parents;
        std::vector<std::vector<int>> children(Size(parents));
        for (auto b = 0; b < Size(parents); b++)
            if (parents[b] >= 0) children[parents[b]].push_back(b);

        // The bone above, past the ones that only spread a twist.
        const auto Above = [&](int bone) -> int
        {
            auto parent = parents[bone];
            while (parent >= 0 && IsTwist(names[parent])) parent = parents[parent];
            return parent;
        };
        // The end bones a pattern names, the top-most of each limb only.
        const auto Ends = [&](bool (*is)(const std::string&), bool (*isNot)(const std::string&))
        {
            std::vector<int> found;
            for (auto bone = 0; bone < Size(names); bone++)
            {
                if (!is(names[bone]) || isNot(names[bone]) || IsTwist(names[bone])) continue;
                auto top = true;
                for (auto up = Above(bone); up >= 0 && top; up = Above(up))
                    if (is(names[up]) && !isNot(names[up])) top = false;
                if (top) found.push_back(bone);
            }
            return found;
        };

        for (const auto hand : Ends(IsHand, IsFinger))
        {
            auto lower = Above(hand);
            auto upper = lower >= 0 ? Above(lower) : -1;
            if (lower < 0 || upper < 0) continue;
            Arm arm{ upper, lower, hand, std::vector<uint8_t>(names.size()), {} };
            const std::function<void(int)> Mark = [&](int bone)
            {
                arm.Bones[bone] = true;
                for (const auto child : children[bone]) Mark(child);
            };
            Mark(upper);
            // As large as the arm is: a child's hand is not an adult's.
            auto forearm = Sqrt(
                Sq(places[lower * 3] - places[hand * 3]) + Sq(places[lower * 3 + 1] - places[hand * 3 + 1]) + Sq(places[lower * 3 + 2] - places[hand * 3 + 2]));
            auto size = Min(1.6, Max(0.4, forearm / (0.25 * metre))) * metre;
            const auto Add = [&](int from, int to, double along, double radius) -> void { return arm.Probes.push_back({ from, to, along, radius * size }); };
            Add(lower, hand, 0.35, Elbow);
            Add(lower, hand, 0.7, 0.5 * (Elbow + Wrist));
            Add(lower, hand, 1, Wrist);
            // Each finger: the bone it starts at, half way along it, and its end.
            std::vector<int> roots;
            const std::function<void(int)> Gather = [&](int bone)
            {
                for (const auto child : children[bone])
                {
                    if (IsFinger(names[child])) roots.push_back(child);
                    else Gather(child);
                }
            };
            Gather(hand);
            for (const auto root : roots)
            {
                std::vector<int> chain{ root };
                for (auto at = root; Size(children[at]) > 0;)
                {
                    at = children[at][0];
                    chain.push_back(at);
                }
                Add(hand, root, 0.6, Palm);
                Add(chain[Min(1, Size(chain) - 1)], -1, 0, Tip);
                // The last joint is a knuckle short of the tip: as far again past it as half the bone before it.
                Add(chain[Size(chain) - 1], -1, 0.6, Tip);
            }
            // A hand with no fingers: the palm runs on past the wrist, a third of the forearm.
            if (Size(roots) == 0)
            {
                Add(hand, -1, 0.17, Palm);
                Add(hand, -1, 0.34, Palm);
            }
            arms->Count += Size(arm.Probes);
            arms->_arms.push_back(std::move(arm));
        }
        if (Size(arms->_arms) == 0) return nullptr;

        /* THE CORE: down each leg, and from the bone the legs hang from to the head. */
        auto firstThigh = -1;
        for (const auto foot : Ends(IsFoot, IsToe))
        {
            auto shin = Above(foot);
            auto thigh = shin >= 0 ? Above(shin) : -1;
            if (shin < 0 || thigh < 0) continue;
            arms->_core.push_back({ thigh, shin });
            arms->_core.push_back({ shin, foot });
            if (firstThigh < 0) firstThigh = thigh;
        }
        auto heads = Ends(IsHead, IsHeadEnd);
        auto hips = firstThigh >= 0 ? Above(firstThigh) : -1;
        if (Size(heads) > 0 && hips >= 0) arms->_core.push_back({ hips, heads[0] });
        if (arms->_core.empty()) return nullptr;
        return arms;
    }

    // Puts 1 in `to` for each limb (as `BoneSet::Carriers` numbers them) that is one of these arms.
    void MarkLimbs(const std::vector<int>& limbOf, std::vector<uint8_t>& to) const
    {
        for (const auto& arm : _arms)
            if (limbOf[arm.Upper] > 0) to[limbOf[arm.Upper]] = 1;
    }

    // Fills `Probe` numbers a probe for the pose the bones are in. `world`: each bone's matrix in
    // the scene. `metre`: scene units in a metre; `unit`: scene units in one of bind space.
    void Read(const std::vector<float>& world, double metre, double unit, std::vector<float>& into) const
    {
        auto o = 0;
        for (const auto& arm : _arms)
        {
            for (const auto& probe : arm.Probes)
            {
                int f = probe.From * 16 + 12;
                double px = world[f], py = world[f + 1], pz = world[f + 2];
                if (probe.To >= 0)
                {
                    auto t = probe.To * 16 + 12;
                    px += (world[t] - px) * probe.Along;
                    py += (world[t + 1] - py) * probe.Along;
                    pz += (world[t + 2] - pz) * probe.Along;
                }
                else if (probe.Along > 0 && _parents[probe.From] >= 0)
                {
                    auto u = _parents[probe.From] * 16 + 12;
                    px += (px - world[u]) * probe.Along;
                    py += (py - world[u + 1]) * probe.Along;
                    pz += (pz - world[u + 2]) * probe.Along;
                }
                // OUT: away from the core. Each part of it has a say, the nearest nearly all of it, so the way turns
                // smoothly as a hand passes from the hip to the thigh.
                double sx = 0, sy = 0, sz = 0, nx = 0, ny = 0, nz = 0, least = Infinity;
                for (const auto& [a, b] : _core)
                {
                    double ax = world[a * 16 + 12], ay = world[a * 16 + 13], az = world[a * 16 + 14];
                    double lx = world[b * 16 + 12] - ax, ly = world[b * 16 + 13] - ay, lz = world[b * 16 + 14] - az;
                    double ox = px - ax, oy = py - ay, oz = pz - az;
                    auto t = Min(1, Max(0, (ox * lx + oy * ly + oz * lz) / Max(1e-20, lx * lx + ly * ly + lz * lz)));
                    ox -= lx * t;
                    oy -= ly * t;
                    oz -= lz * t;
                    auto far = Sqrt(ox * ox + oy * oy + oz * oz);
                    if (far < 1e-9) continue;
                    if (far < least)
                    {
                        least = far;
                        nx = ox / far;
                        ny = oy / far;
                        nz = oz / far;
                    }
                    auto close = far / metre + 0.01;
                    auto say = 1 / (far * (close * close * close * close * close * close));
                    sx += ox * say;
                    sy += oy * say;
                    sz += oz * say;
                }
                auto size = Sqrt(sx * sx + sy * sy + sz * sz);
                // Between the two legs they cancel out: the nearest alone.
                if (size > 1e-9 && sx * nx + sy * ny + sz * nz > 0.3 * size)
                {
                    nx = sx / size;
                    ny = sy / size;
                    nz = sz / size;
                }
                into[o] = (float)px;
                into[o + 1] = (float)py;
                into[o + 2] = (float)pz;
                into[o + 3] = (float)nx;
                into[o + 4] = (float)ny;
                into[o + 5] = (float)nz;
                into[o + 6] = (float)(probe.Radius * unit);
                o += Probe;
            }
        }
    }

    // 1 for each handle the arms stay outside of: none of a sleeve's, and empty for a garment worn over an arm.
    std::vector<uint8_t> Under(const ClothRig& rig, const BoneSet& bones) const
    {
        std::vector<uint8_t> under(rig.Count);
        auto any = false;
        for (auto n = 0; n < rig.Count; n++)
        {
            double sleeve = 0;
            for (auto k = n * ClothRig::Carried; k < n * ClothRig::Carried + ClothRig::Carried; k++)
                if (rig.Shares[k] > 0 && OfArm(rig.Bones[k])) sleeve += rig.Shares[k];
            if (sleeve > Sleeve || rig.Held[n] != 0) continue;
            under[n] = 1;
            any = true;
        }
        if (!any) return {};
        auto places = bones.RestPlaces();
        for (const auto& arm : _arms)
            if (Covers(rig, under, arm, places)) return {};
        return under;
    }

    // Whether a garment's cloth (not its sleeves) lies over the lower half of an arm as it was made: a closed cloak.
    bool Covers(const ClothRig& rig, const std::vector<uint8_t>& under, const Arm& arm, const std::vector<double>& places) const
    {
        int elbow = arm.Lower * 3, wrist = arm.Hand * 3, spine = _core[Size(_core) - 1].first * 3;
        double lx = places[wrist] - places[elbow], ly = places[wrist + 1] - places[elbow + 1], lz = places[wrist + 2] - places[elbow + 2];
        auto sq = lx * lx + ly * ly + lz * lz;
        if (sq < 1e-24) return false;
        int beside = 0, over = 0;
        for (auto n = 0; n < rig.Count; n++)
        {
            if (under[n] == 0) continue;
            double x = rig.Rest[n * 3], y = rig.Rest[n * 3 + 1], z = rig.Rest[n * 3 + 2];
            auto t = ((x - places[elbow]) * lx + (y - places[elbow + 1]) * ly + (z - places[elbow + 2]) * lz) / sq;
            if (t < 0 || t > 1.2) continue;
            double ox = places[elbow] + lx * t, oy = places[elbow + 1] + ly * t, oz = places[elbow + 2] + lz * t;
            double dx = x - ox, dy = y - oy, dz = z - oz;
            if (dx * dx + dy * dy + dz * dz > 0.45 * 0.45 * sq) continue;
            beside++;
            // Out of the body from the arm there: across the forearm, away from the spine.
            double wx = ox - places[spine], wy = oy - places[spine + 1], wz = oz - places[spine + 2];
            auto along = (wx * lx + wy * ly + wz * lz) / sq;
            wx -= lx * along;
            wy -= ly * along;
            wz -= lz * along;
            if (dx * wx + dy * wy + dz * wz > 0) over++;
        }
        return beside >= 6 && over > Over * beside;
    }

    bool OfArm(int bone) const
    {
        for (const auto& arm : _arms)
            if (arm.Bones[bone]) return true;
        return false;
    }

    // Whether a bone is part of an arm below the elbow: the solids that probes stand in for.
    bool IsLowerArm(int bone) const
    {
        for (const auto& arm : _arms)
        {
            for (auto up = bone; up >= 0; up = _parents[up])
            {
                if (up == arm.Lower) return true;
                if (up == arm.Upper) break;
            }
        }
        return false;
    }

private:
    static bool IsHand(const std::string& name) { return HasAny(name, { "hand", "wrist" }); }
    static bool IsFinger(const std::string& name) { return HasAny(name, { "index", "middle", "ring", "pinky", "little", "thumb", "finger" }) || HasDigitAfter(name, "mid"); }
    static bool IsTwist(const std::string& name) { return HasAny(name, { "twist", "roll", "share", "helper" }); }
    static bool IsHead(const std::string& name) { return HasAny(name, { "head" }); }
    static bool IsHeadEnd(const std::string& name) { return HasAny(name, { "top", "end", "tip" }); }
    static bool IsFoot(const std::string& name) { return HasAny(name, { "foot", "ankle" }); }
    static bool IsToe(const std::string& name) { return HasAny(name, { "toe", "ball" }); }
};

// The arms, to a garment's solver: the handles they stay outside of, the solids that are theirs (which those handles then leave alone), and how many probes there are.
struct ClothUnderArms
{
    std::vector<uint8_t> Under;
    std::vector<uint8_t> Solids;
    int Count = 0;
};
}
