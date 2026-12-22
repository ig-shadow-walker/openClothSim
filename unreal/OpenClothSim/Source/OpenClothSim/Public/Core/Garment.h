#pragma once

#include "ClothSolver.h"
#include "SmoothDraw.h"

namespace OpenCloth
{
// A cloth's fabric. Each is 0 to 1 except Gravity and MaxDistance.
struct Fabric
{
    // 0 stretches freely, 1 does not stretch at all.
    float Stiffness = 0.85f;
    // 0 folds freely, 1 holds its shape like card.
    float Bending = 0.2f;
    // 0 swings on and on, 1 settles at once.
    float Damping = 0.15f;
    // 0 slides over the body, 1 grips it.
    float Friction = 0.3f;
    // 1 is normal gravity, 0 floats.
    float Gravity = 1;
    // How far (metres) any of it may swing from where the bones carry it; 0 for no limit but the cloth's own.
    float MaxDistance = 0;
};

struct GarmentInput
{
    BoneSet Bones;
    // Each bone's own-space-to-scene matrix now, sixteen numbers each.
    std::vector<float> World;
    // The garment's points, in the bones' bind space, and its normals there (or empty).
    OpenCloth::Skin Skin;
    std::vector<float> Normals;
    // 1 for each point held to the body.
    std::vector<uint8_t> Held;
    // Each point's painted freedom, 0 (held) to 1, or empty. Exactly 1 is not painted and leaves Held as it is.
    std::vector<float> Freedom;
    std::vector<BoneSolid> Solids;
    OpenCloth::Fabric Fabric;
    // Scene units in a metre.
    double Metre = 1;
    // Metres per second squared.
    double G = 9.81;
    // How far apart handles are (metres), and how many at most.
    double Spacing = 0.036;
    int Most = 640;
    // Whether hands stay outside the cloth.
    bool Hands = true;
};

// ONE GARMENT'S CLOTH, whole: its handles, its solver and its drawing. Knows nothing of any engine. Each frame, give it the
// bones' matrices (`Step`), then have its points written (`Draw`). The same code as `threejs/src/core/garment.ts`; keep the
// two the same.
class Garment
{
public:
    ClothRig Rig;
    std::unique_ptr<ClothSolver> Solver;
    // The arms the cloth stays under, or null.
    std::unique_ptr<ClothArms> Arms;
    // The solids, smallest first: where a hand presses cloth on a hip, it is the hip that has the last word.
    std::vector<BoneSolid> Solids;
    // Each solid's matrix, and each probe, this frame.
    std::vector<float> SolidsNow;
    std::vector<float> ProbesNow;

    // The drawn points and normals, written by `Draw`.
    const std::vector<float>& Position() const { return _smooth ? _smooth->Position : _ownPosition; }
    const std::vector<float>& Normal() const { return _smooth ? _smooth->Normal : _ownNormal; }

    // Null when nothing of the garment is free to move: leave it a skinned mesh.
    static std::unique_ptr<Garment> Create(GarmentInput input)
    {
        if (!input.Freedom.empty())
            for (auto i = 0; i < Size(input.Held); i++)
                if (input.Freedom[i] < 1) input.Held[i] = input.Freedom[i] <= Hold::FreedomHeld ? 1 : 0;
        const auto unit = UnitOf(input.Bones, input.Skin, input.World);
        auto rig = ClothRig::Build(input.Skin.Points, input.Skin.Index, input.Skin.Weight, input.Held, input.Spacing * input.Metre / unit, input.Most, input.Bones.Carriers());
        if (rig.Count < 3 || std::find(rig.Held.begin(), rig.Held.end(), 0) == rig.Held.end()) return nullptr;
        return std::unique_ptr<Garment>(new Garment(std::move(input), std::move(rig), unit));
    }

    Garment(const Garment&) = delete;
    Garment& operator=(const Garment&) = delete;

    // Advances the cloth `dt` seconds to the pose `world` (each bone's matrix in the scene). `ground`: its height, -Infinity for none.
    void Step(double dt, const std::vector<float>& world, double ground = -Infinity)
    {
        Carry(world);
        Solver->Advance(dt, _base, SolidsNow, ground, Arms ? &ProbesNow : nullptr);
    }

    // Puts the cloth on the body, hanging and still: after a teleport or a cut to another clip.
    void Reset(const std::vector<float>& world, double ground = -Infinity)
    {
        Carry(world);
        Solver->Reset(_base, SolidsNow, ground, Arms ? &ProbesNow : nullptr);
    }

    // 1 for each drawn point that only follows held handles: what a garment worn over this one is kept off.
    std::vector<uint8_t> HeldPoints() const
    {
        std::vector<uint8_t> to(Rig.Own.size(), 1);
        for (auto i = 0; i < Size(to); i++)
            for (auto k = i * ClothRig::Near; k < i * ClothRig::Near + ClothRig::Near; k++)
                if (Rig.Weights[k] > 0 && !Rig.Held[Rig.NearHandles[k]]) to[i] = 0;
        return to;
    }

    // Scene units in one of the bind space's, by the bone that carries the garment's first point.
    static double UnitOf(const BoneSet& bones, const Skin& skin, const std::vector<float>& world)
    {
        auto lead = 0;
        for (auto k = 1; k < 4; k++)
            if (skin.Weight[k] > skin.Weight[lead]) lead = k;
        std::vector<float> m(16);
        Matrix::Multiply(world, skin.Index[lead] * 16, bones.Inverses, skin.Index[lead] * 16, m, 0);
        const auto scale = Matrix::ScaleOf(m, 0);
        return scale > 0 ? scale : 1;
    }

private:
    BoneSet _bones;
    Skin _skin;
    std::vector<float> _normals;
    std::unique_ptr<SmoothDraw> _smooth;
    double _metre;
    double _unit;
    std::vector<int> _used;
    std::vector<float> _skinMatrix, _boneTurn, _base, _carried, _handles, _all, _ownPosition, _ownNormal;

    Garment(GarmentInput input, ClothRig rig, double unit)
        : Rig(std::move(rig)), _bones(std::move(input.Bones)), _skin(std::move(input.Skin)), _normals(std::move(input.Normals)), _metre(input.Metre), _unit(unit)
    {
        std::vector<double> sizes;
        for (const auto& entry : input.Solids)
        {
            const auto size = entry.Solid.Radius * Matrix::ScaleOf(input.World, entry.Bone * 16);
            auto at = Size(sizes);
            while (at > 0 && sizes[at - 1] > size) at--;
            sizes.insert(sizes.begin() + at, size);
            Solids.insert(Solids.begin() + at, entry);
        }

        std::unique_ptr<ClothUnderArms> underArms;
        if (input.Hands) Arms = ClothArms::Find(_bones, _metre / unit);
        if (Arms)
        {
            auto under = Arms->Under(Rig, _bones);
            if (under.empty()) Arms.reset();
            else
            {
                underArms = std::make_unique<ClothUnderArms>();
                underArms->Under = std::move(under);
                underArms->Count = Arms->Count;
                for (const auto& entry : Solids) underArms->Solids.push_back(Arms->IsLowerArm(entry.Bone) ? 1 : 0);
            }
        }
        ProbesNow.assign(Arms ? Arms->Count * ClothArms::Probe : 0, 0);
        std::vector<Solid> shapes;
        for (const auto& entry : Solids) shapes.push_back(entry.Solid);
        ClothFeel feel;
        feel.Metre = _metre;
        feel.Stiffness = input.Fabric.Stiffness;
        feel.Bending = input.Fabric.Bending;
        feel.Damping = input.Fabric.Damping;
        feel.Friction = input.Fabric.Friction;
        feel.Gravity = input.Fabric.Gravity;
        feel.G = input.G;
        feel.MaxDistance = input.Fabric.MaxDistance * _metre;
        Solver = std::make_unique<ClothSolver>(Rig, feel, std::move(shapes), unit, Hold::HandleFreedom(Rig.Count, Rig.Own, input.Freedom), std::move(underArms));
        std::vector<float> places(Rig.Count * 3);
        for (auto c = 0; c < Size(Solids); c++)
        {
            for (auto n = 0; n < Rig.Count; n++) Body::ToBone(_bones.Inverses, Solids[c].Bone, Rig.Rest[n * 3], Rig.Rest[n * 3 + 1], Rig.Rest[n * 3 + 2], places, n * 3);
            Solver->Fit(c, places);
        }

        std::unordered_set<int> isUsed;
        for (auto k = 0; k < Size(Rig.Shares); k++)
            if (Rig.Shares[k] > 0 && isUsed.insert(Rig.Bones[k]).second) _used.push_back(Rig.Bones[k]);
        _skinMatrix.assign(_bones.Count() * 16, 0);
        _boneTurn.assign(_bones.Count() * 4, 0);
        _base.assign(Rig.Count * 3, 0);
        _carried.assign(Rig.Count * 4, 0);
        _handles.assign(Rig.Count * 16, 0);
        SolidsNow.assign(Solids.size() * 16, 0);
        _smooth = SmoothDraw::Create(Rig, _skin.Points, _normals);
        if (_smooth) return;
        _all.assign(Rig.Count * 16, 0);
        _ownPosition.assign(_skin.Points.size(), 0);
        _ownNormal.assign(_normals.size(), 0);
    }

private:
    // Where the bones carry every handle now, and where the solids and the hands are.
    void Carry(const std::vector<float>& world)
    {
        const auto& rig = Rig;
        auto& e = _skinMatrix;
        auto& turns = _boneTurn;
        for (auto c = 0; c < Size(Solids); c++) std::copy_n(world.begin() + Solids[c].Bone * 16, 16, SolidsNow.begin() + c * 16);
        for (auto u = 0; u < Size(_used); u++)
        {
            auto b = _used[u];
            Matrix::Multiply(world, b * 16, _bones.Inverses, b * 16, e, b * 16);
            auto scale = Matrix::RotationOf(e, b * 16, turns, b * 4);
            if (u == 0) _unit = scale > 0 ? scale : 1;
        }
        if (Arms) Arms->Read(world, _metre, _unit, ProbesNow);
        for (auto n = 0; n < rig.Count; n++)
        {
            double rx = rig.Rest[n * 3], ry = rig.Rest[n * 3 + 1], rz = rig.Rest[n * 3 + 2];
            double x = 0, y = 0, z = 0, qx = 0, qy = 0, qz = 0, qw = 0;
            for (auto k = n * ClothRig::Carried; k < n * ClothRig::Carried + ClothRig::Carried; k++)
            {
                double share = rig.Shares[k];
                if (share <= 0) continue;
                auto b = rig.Bones[k] * 16;
                x += share * (e[b] * rx + e[b + 4] * ry + e[b + 8] * rz + e[b + 12]);
                y += share * (e[b + 1] * rx + e[b + 5] * ry + e[b + 9] * rz + e[b + 13]);
                z += share * (e[b + 2] * rx + e[b + 6] * ry + e[b + 10] * rz + e[b + 14]);
                // The bones' turns, blended: each the same way round as those before it.
                auto t = rig.Bones[k] * 4;
                auto way = qx * turns[t] + qy * turns[t + 1] + qz * turns[t + 2] + qw * turns[t + 3] < 0 ? -share : share;
                qx += way * turns[t];
                qy += way * turns[t + 1];
                qz += way * turns[t + 2];
                qw += way * turns[t + 3];
            }
            auto size = Sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
            auto whole = size > 1e-9;
            _base[n * 3] = (float)x;
            _base[n * 3 + 1] = (float)y;
            _base[n * 3 + 2] = (float)z;
            _carried[n * 4] = whole ? (float)(qx / size) : 0;
            _carried[n * 4 + 1] = whole ? (float)(qy / size) : 0;
            _carried[n * 4 + 2] = whole ? (float)(qz / size) : 0;
            _carried[n * 4 + 3] = whole ? (float)(qw / size) : 1;
        }
    }

public:
    // Writes `Position()` and `Normal()` from where the cloth is. `into`: the matrix from the scene to the space they are drawn in.
    void Draw(const std::vector<double>& into)
    {
        const auto& rig = Rig;
        const auto& turn = Solver->Turn;
        const auto& at = Solver->At;
        auto& to = _handles;
        auto s = _unit;
        for (auto n = 0; n < rig.Count; n++)
        {
            // A handle's whole turn: as the bones carry it, then as the cloth has turned from there.
            double ax = turn[n * 4], ay = turn[n * 4 + 1], az = turn[n * 4 + 2], aw = turn[n * 4 + 3];
            double bx = _carried[n * 4], by = _carried[n * 4 + 1], bz = _carried[n * 4 + 2], bw = _carried[n * 4 + 3];
            auto x = ax * bw + aw * bx + ay * bz - az * by;
            auto y = ay * bw + aw * by + az * bx - ax * bz;
            auto z = az * bw + aw * bz + ax * by - ay * bx;
            auto w = aw * bw - ax * bx - ay * by - az * bz;
            auto o = n * 16;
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
        if (_smooth) _smooth->Update(at, to, into);
        else DrawByHandles(into);
    }

private:
    // A garment with no triangle in its net (a strap, a cord): each point follows its handles.
    void DrawByHandles(const std::vector<double>& into)
    {
        const auto& rig = Rig;
        auto& normal = _ownNormal;
        const auto& p = _skin.Points;
        std::vector<double> m(16);
        for (auto n = 0; n < rig.Count; n++)
        for (auto col = 0; col < 4; col++)
        for (auto row = 0; row < 3; row++)
        {
            auto h = n * 16 + col * 4;
            _all[h + row] = (float)(into[row] * _handles[h] + into[4 + row] * _handles[h + 1] + into[8 + row] * _handles[h + 2] + (col == 3 ? into[12 + row] : 0));
        }
        for (auto i = 0; i < Size(p) / 3; i++)
        {
            std::fill(m.begin(), m.end(), 0);
            for (auto k = i * ClothRig::Near; k < i * ClothRig::Near + ClothRig::Near; k++)
            for (auto c = 0; c < 16; c++) m[c] += (double)rig.Weights[k] * _all[rig.NearHandles[k] * 16 + c];
            for (auto r = 0; r < 3; r++)
            {
                _ownPosition[i * 3 + r] = (float)(m[r] * p[i * 3] + m[4 + r] * p[i * 3 + 1] + m[8 + r] * p[i * 3 + 2] + m[12 + r]);
                if (!normal.empty()) normal[i * 3 + r] = (float)(m[r] * _normals[i * 3] + m[4 + r] * _normals[i * 3 + 1] + m[8 + r] * _normals[i * 3 + 2]);
            }
            if (normal.empty()) continue;
            double nx = normal[i * 3], ny = normal[i * 3 + 1], nz = normal[i * 3 + 2];
            auto size = Sqrt(nx * nx + ny * ny + nz * nz);
            if (size == 0) size = 1;
            for (auto r = 0; r < 3; r++) normal[i * 3 + r] = (float)(normal[i * 3 + r] / size);
        }
    }
};
}
