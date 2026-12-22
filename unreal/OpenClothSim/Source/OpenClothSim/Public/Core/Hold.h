#pragma once

#include "Body.h"

namespace OpenCloth
{
// The body regions a garment may be held at. Top is the highest part of the garment itself.
enum HoldRegion : int
{
    HoldNone = 0,
    HoldTop = 1,
    HoldCollar = 2,
    HoldShoulders = 4,
    HoldChest = 8,
    HoldWaist = 16,
    HoldHips = 32,
    HoldArms = 64,
    HoldLegs = 128,
};

// WHAT OF A GARMENT IS HELD TO THE BODY. Held cloth moves with the bones, as any skinned mesh does; the rest hangs from it
// and swings. Snug cloth (a bodice, a sleeve) should be held: simulated, it sags the centimetre between it and the skin and
// the skin shows through. The same code as `threejs/src/core/hold.ts`; keep the two the same.
struct Hold
{
    // At or below this freedom a point is held.
    static constexpr double FreedomHeld = 0.02;
    // At or above this it is wholly free.
    static constexpr double FreedomFull = 0.995;
    // The share of a garment's height the region Top holds.
    static constexpr double DefaultTop = 0.12;

    // The body region a bone is in, by its name.
    static int RegionOfBone(const std::string& raw)
    {
        const auto colon = raw.find_last_of(":|");
        std::string name;
        for (const auto c : Lower(colon == std::string::npos ? raw : raw.substr(colon + 1)))
            if ((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) name += c;
        if (HasAny(name, { "neck", "head" })) return HoldCollar;
        if (HasAny(name, { "shoulder", "clavicle", "collar" })) return HoldShoulders;
        if (HasAny(name, { "thigh", "leg", "calf", "shin", "knee", "foot", "toe", "ankle" })) return HoldLegs;
        if (HasAny(name, { "arm", "elbow", "hand", "wrist", "finger", "thumb", "index", "middle", "ring", "pinky" })) return HoldArms;
        if (HasAny(name, { "chest" })) return HoldChest;
        // Spine1, Spine2, spine_01 and so on are the chest; a plain Spine is the waist.
        for (const char* numbered : { "spine1", "spine2", "spine3", "spine4", "spine5", "spine6", "spine7", "spine8", "spine9", "spine01", "spine02", "spine03", "spine04", "spine05", "spine06", "spine07", "spine08", "spine09" })
            if (name.find(numbered) != std::string::npos) return HoldChest;
        if (HasAny(name, { "spine" })) return HoldWaist;
        if (HasAny(name, { "hip", "pelvis", "root" })) return HoldHips;
        return HoldNone;
    }

    // 1 for each point the regions in `hold` hold. `up`: the way up in bind space, for Top.
    static std::vector<uint8_t> ByRegion(const BoneSet& bones, const Skin& skin, int hold, double top, const std::vector<double>& up)
    {
        const auto total = skin.Count();
        std::vector<uint8_t> held(total);
        const auto Height = [&](int i) { return skin.Points[i * 3] * up[0] + skin.Points[i * 3 + 1] * up[1] + skin.Points[i * 3 + 2] * up[2]; };
        double low = Infinity, high = -Infinity;
        for (auto i = 0; i < total; i++)
        {
            low = Min(low, Height(i));
            high = Max(high, Height(i));
        }
        const auto line = (hold & HoldTop) != 0 ? high - (high - low) * top : Infinity;
        std::vector<uint8_t> ofRegion(bones.Count());
        for (auto b = 0; b < bones.Count(); b++) ofRegion[b] = (RegionOfBone(bones.Names[b]) & hold) != 0;
        for (auto i = 0; i < total; i++)
        {
            const auto lead = skin.Lead(i);
            if (Height(i) >= line || (lead >= 0 && ofRegion[lead])) held[i] = 1;
        }
        return held;
    }

    // Each handle's freedom, the mean of its own points'; empty when nothing is held back.
    static std::vector<float> HandleFreedom(int count, const std::vector<int>& own, const std::vector<float>& freedom)
    {
        if (freedom.empty()) return {};
        auto any = false;
        std::vector<float> sum(count);
        std::vector<int> members(count);
        for (auto i = 0; i < Size(own); i++)
        {
            if (freedom[i] < FreedomFull) any = true;
            sum[own[i]] = (float)(sum[own[i]] + (freedom[i] >= FreedomFull ? 1.0 : Max(0.0, freedom[i])));
            members[own[i]]++;
        }
        if (!any) return {};
        for (auto n = 0; n < count; n++) sum[n] = members[n] > 0 ? (float)(sum[n] / (double)members[n]) : 1;
        return sum;
    }

    // The share of the way back to the body a partly held handle goes in `dt` seconds.
    static double FreedomPull(double freedom, double dt)
    {
        if (freedom >= 1) return 0;
        if (freedom <= FreedomHeld) return 1;
        return 1 - Exp(-6 * (1 - freedom) / freedom * dt);
    }

    // The world's up (y) as a garment's bind space has it, taken to the nearest axis. `skin`: a trunk bone's bind-to-scene matrix.
    static std::vector<double> BindUp(const std::vector<float>& skin)
    {
        std::vector<double> to(3);
        auto best = 0;
        double most = 0;
        for (auto axis = 0; axis < 3; axis++)
        {
            const double value = skin[axis * 4 + 1];
            if (Abs(value) <= Abs(most)) continue;
            most = value;
            best = axis;
        }
        to[best] = most < 0 ? -1 : 1;
        return to;
    }

    // The way up in a set's bind space, by its first trunk bone as it stands now.
    static std::vector<double> UpOf(const BoneSet& bones, const std::vector<float>& world)
    {
        auto trunk = 0;
        while (trunk < bones.Count() && !BoneSet::IsTrunk(bones.Names[trunk])) trunk++;
        if (trunk == bones.Count()) trunk = 0;
        std::vector<float> m(16);
        Matrix::Multiply(world, trunk * 16, bones.Inverses, trunk * 16, m, 0);
        return BindUp(m);
    }
};
}
