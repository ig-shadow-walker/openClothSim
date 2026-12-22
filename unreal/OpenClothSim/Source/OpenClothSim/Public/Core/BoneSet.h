#pragma once

#include "Matrix.h"

namespace OpenCloth
{
inline std::string Lower(std::string name)
{
    for (auto& c : name)
        if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
    return name;
}

// Whether a name has any of `parts` (in small letters) in it, whatever its own letters are.
inline bool HasAny(const std::string& raw, std::initializer_list<const char*> parts)
{
    const auto name = Lower(raw);
    for (const auto* part : parts)
        if (name.find(part) != std::string::npos) return true;
    return false;
}

// Whether a name has `part` with a digit right after it.
inline bool HasDigitAfter(const std::string& raw, const std::string& part)
{
    const auto name = Lower(raw);
    for (auto at = name.find(part); at != std::string::npos; at = name.find(part, at + 1))
        if (at + part.size() < name.size() && name[at + part.size()] >= '0' && name[at + part.size()] <= '9') return true;
    return false;
}

// EVERY BONE THE CLOTH HAS TO KNOW, as numbers. A garment and the body it is worn on are often separate skins with
// separate bone lists, and not always bound in the same space. `AddSkin` joins them: bones are matched by name, and each
// later skin is carried into the first one's bind space by a bone the two share.
class BoneSet
{
public:
    std::vector<std::string> Names;
    // Each bone's parent in this set, or -1. Set by the engine glue once every skin is in.
    std::vector<int> Parents;
    // Bind space to each bone's own space, sixteen numbers each.
    std::vector<double> Inverses;

    int Count() const { return Size(Names); }

    int IndexOf(const std::string& name) const
    {
        const auto known = _keys.find(name);
        return known == _keys.end() ? -1 : known->second;
    }

    // Adds a skin's bones. Returns each one's number in this set; `toBind` is the matrix from this skin's bind space to the set's.
    std::vector<int> AddSkin(const std::vector<std::string>& names, const std::vector<double>& inverses, std::vector<double>& toBind)
    {
        toBind = { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };
        auto fromBind = toBind;
        for (auto b = 0; b < Size(names); b++)
        {
            const auto known = IndexOf(names[b]);
            if (known < 0) continue;
            Matrix::Multiply(Matrix::Invert(Inverses, known * 16), 0, inverses, b * 16, toBind, 0);
            fromBind = Matrix::Invert(toBind);
            break;
        }
        std::vector<int> map(names.size());
        std::vector<double> own(16);
        for (auto b = 0; b < Size(names); b++)
        {
            auto n = IndexOf(names[b]);
            if (n < 0)
            {
                n = Count();
                _keys.emplace(names[b], n);
                Names.push_back(names[b]);
                Parents.push_back(-1);
                Matrix::Multiply(inverses, b * 16, fromBind, 0, own, 0);
                Inverses.insert(Inverses.end(), own.begin(), own.end());
            }
            map[b] = n;
        }
        return map;
    }

    // Where each bone was as the skins were bound (three numbers each).
    std::vector<double> RestPlaces() const
    {
        std::vector<double> to(Count() * 3);
        for (auto b = 0; b < Count(); b++)
        {
            const auto rest = Matrix::Invert(Inverses, b * 16);
            for (auto k = 0; k < 3; k++) to[b * 3 + k] = rest[12 + k];
        }
        return to;
    }

    // Whether a bone is one of the body's trunk (hips to head), by its name.
    static bool IsTrunk(const std::string& name)
    {
        return HasAny(name, { "hips", "pelvis", "spine", "chest", "torso", "waist", "neck", "head", "root" }) &&
               !HasAny(name, { "arm", "leg", "hand", "foot", "toe", "finger", "thumb", "thigh", "calf", "shin", "knee", "elbow", "wrist", "ankle", "shoulder", "clavicle" });
    }

    // What each bone is part of: 0 for the trunk, and for any other bone the number of the arm, leg or tail it belongs to, all of one limb alike.
    std::vector<int> Carriers() const
    {
        std::vector<int> to(Count());
        for (auto n = 0; n < Count(); n++)
        {
            if (IsTrunk(Names[n])) continue;
            auto top = n;
            for (auto up = Parents[n]; up >= 0 && !IsTrunk(Names[up]); up = Parents[up]) top = up;
            to[n] = top + 1;
        }
        return to;
    }

private:
    std::unordered_map<std::string, int> _keys;
};
}
