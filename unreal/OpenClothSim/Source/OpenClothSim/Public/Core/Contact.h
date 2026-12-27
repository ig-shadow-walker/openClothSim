#pragma once

#include "ClothArms.h"
#include "ClothRig.h"
#include "Layers.h"

namespace OpenCloth
{
// A mesh the cloth meets, in the bones' bind space.
struct WornMesh
{
    OpenCloth::Skin Skin;
    // Its normals there; worked out from its triangles when empty.
    std::vector<float> Normals;
    // Three point numbers a triangle; empty when every three points are one.
    std::vector<int> Triangles;
    // For a garment that is cloth: where it was last drawn (`Garment::Drawn`). It is met there.
    std::shared_ptr<const DrawnCloth> Drawn;
};

// The skin a garment meets, besides the solids. The same code as `threejs/src/core/contact.ts`; keep the two the same.
struct Contact
{
    // The body's meshes, what lies over the garment (a belt, a cape) among them.
    std::vector<WornMesh> Body;
    // The garments it is worn over.
    std::vector<WornMesh> Beneath;
    // Fewer points of the skin, for a phone.
    bool Light = false;

    // How far apart a surface's points are (metres), and how many times that on a phone.
    static constexpr double Spacing = 0.015;
    static constexpr double LightTimes = 1.4;
    // Skin further than this (metres) from the garment is left out; and what lies over it, further than this.
    static constexpr double Reach = 0.3;
    static constexpr double OverReach = 0.12;
    // A handle is tied to skin this near it as it was made (metres), and to what lies over it this near.
    static constexpr double SkinWithin = 0.3;
    static constexpr double OverWithin = 0.06;
    // Cloth this much an arm's is its sleeve: it is kept out of the arm. The rest is not: the arms are outside it (`ClothArms`).
    static constexpr double Sleeve = 0.2;

    // What a garment's handles are tied to: what lies over it first, then the skin it lies on, which has the last word. Empty
    // when there is none. `metre`: bind space units in a metre. `arms`: the skeleton's, or
    // nullptr. `underArms`: whether hands and forearms stay outside the garment.
    std::vector<std::shared_ptr<SurfaceTies>> Tie(const ClothRig& rig, const BoneSet& bones, const WornMesh& garment, const ClothArms* arms, bool underArms, double metre) const
    {
        std::vector<std::shared_ptr<SurfaceTies>> ties;
        auto limbOf = bones.Carriers();
        std::vector<uint8_t> isArm(bones.Count() + 1);
        if (arms) arms->MarkLimbs(limbOf, isArm);
        auto spacing = Spacing * metre * (Light ? LightTimes : 1);

        /* WHAT LIES OVER IT, and the rest. */
        std::vector<LayerMesh> layers;
        for (const auto& mesh : Body) layers.push_back(LayerOf(mesh, limbOf));
        auto apart = Layers::LyingOver(layers, LayerOf(garment, limbOf), BoneLines(bones, layers), isArm, metre);
        std::vector<SurfacePart> parts;
        std::vector<SurfacePart> lying;
        for (auto m = 0; m < Size(Body); m++)
        {
            parts.push_back(PartOf(Body[m], layers[m].Limb, apart[m]));
            if (apart[m].empty()) continue;
            std::vector<uint8_t> rest(Size(apart[m]));
            for (auto i = 0; i < Size(rest); i++) rest[i] = apart[m][i] != 0 ? (uint8_t)0 : (uint8_t)1;
            lying.push_back(PartOf(Body[m], layers[m].Limb, rest));
        }
        for (const auto& mesh : Beneath) parts.push_back(PartOf(mesh, LayerOf(mesh, limbOf).Limb, {}));
        auto under = Surface::Create(parts, spacing, garment.Skin.Points, Reach * metre);
        if (under == nullptr) return ties;
        auto over = Size(lying) > 0 ? Surface::Create(lying, spacing, garment.Skin.Points, OverReach * metre, under.get()) : nullptr;

        /* A robe is not tied to the arms; a sleeve is, to its own. */
        std::vector<uint8_t> outside(rig.Count);
        for (auto n = 0; n < rig.Count; n++)
        {
            double sleeve = 0;
            for (auto k = n * ClothRig::Carried; k < n * ClothRig::Carried + ClothRig::Carried; k++)
                if (rig.Shares[k] > 0 && isArm[limbOf[rig.Bones[k]]] != 0) sleeve += rig.Shares[k];
            outside[n] = underArms && sleeve <= Sleeve ? (uint8_t)1 : (uint8_t)0;
        }
        if (over != nullptr) ties.push_back(std::make_shared<SurfaceTies>(over, rig.Rest, OverWithin * metre, outside, isArm));
        ties.push_back(std::make_shared<SurfaceTies>(under, rig.Rest, SkinWithin * metre, outside, isArm));
        return ties;
    }

private:
    static SurfacePart PartOf(const WornMesh& mesh, const std::vector<int>& limb, const std::vector<uint8_t>& skip)
    {
        return { mesh.Skin, mesh.Normals.empty() ? Surface::NormalsOf(mesh.Skin.Points, mesh.Triangles) : mesh.Normals, mesh.Triangles, limb, skip, mesh.Drawn };
    }

    static LayerMesh LayerOf(const WornMesh& mesh, const std::vector<int>& limbOf)
    {
        auto total = Size(mesh.Skin.Points) / 3;
        std::vector<int> bone(total);
        std::vector<int> limb(total);
        for (auto i = 0; i < total; i++)
        {
            bone[i] = Max(0, mesh.Skin.Lead(i));
            limb[i] = limbOf[bone[i]];
        }
        return { mesh.Skin.Points, mesh.Triangles, std::move(bone), std::move(limb) };
    }

    // Each bone's line as bound: from its joint to the next one's, or to the middle of what it carries where it has no one next.
    static std::vector<float> BoneLines(const BoneSet& bones, const std::vector<LayerMesh>& meshes)
    {
        auto count = bones.Count();
        auto places = bones.RestPlaces();
        std::vector<double> middle(count * 4);
        for (const auto& mesh : meshes)
        {
            for (auto i = 0; i < Size(mesh.Bone); i++)
            {
                auto b = mesh.Bone[i] * 4;
                for (auto k = 0; k < 3; k++) middle[b + k] += mesh.Points[i * 3 + k];
                middle[b + 3] += 1;
            }
        }
        std::vector<int> children(count);
        std::vector<int> next(count);
        for (auto b = 0; b < count; b++) next[b] = -1;
        for (auto b = 0; b < count; b++)
        {
            auto parent = bones.Parents[b];
            if (parent < 0) continue;
            children[parent]++;
            next[parent] = b;
        }
        std::vector<float> lines(count * 6);
        for (auto b = 0; b < count; b++)
        for (auto k = 0; k < 3; k++)
        {
            lines[b * 6 + k] = (float)places[b * 3 + k];
            if (children[b] == 1) lines[b * 6 + 3 + k] = (float)places[next[b] * 3 + k];
            else if (middle[b * 4 + 3] > 0) lines[b * 6 + 3 + k] = (float)(middle[b * 4 + k] / middle[b * 4 + 3]);
            else lines[b * 6 + 3 + k] = (float)places[b * 3 + k];
        }
        return lines;
    }
};
}
