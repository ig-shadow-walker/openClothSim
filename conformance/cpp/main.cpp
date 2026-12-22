/* Repeats the TypeScript cloth's recording (conformance/generate.ts) with the C++ core and compares. */
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iterator>
#include <sstream>

#include "Core/Garment.h"
#include "Core/Hold.h"

using namespace OpenCloth;

struct Record
{
    uint32_t Kind = 0;
    uint32_t Count = 0;
    std::vector<char> Bytes;
};

static std::map<std::string, Record> Records;
static bool Failed = false;

static bool Load(const char* path)
{
    std::ifstream file(path, std::ios::binary);
    if (!file) return false;
    const std::vector<char> all((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
    size_t at = 0;
    const auto Number = [&] { uint32_t v; std::memcpy(&v, &all[at], 4); at += 4; return v; };
    while (at < all.size())
    {
        const auto length = Number();
        const std::string name(&all[at], length);
        at += length;
        Record record;
        record.Kind = Number();
        record.Count = Number();
        const size_t bytes = record.Count * (record.Kind == 1 ? 8 : record.Kind == 0 || record.Kind == 2 ? 4 : 1);
        record.Bytes.assign(all.begin() + at, all.begin() + at + bytes);
        at += bytes;
        Records[name] = std::move(record);
    }
    return true;
}

template <typename T>
static std::vector<T> Get(const std::string& name)
{
    const auto& record = Records.at(name);
    std::vector<T> to(record.Bytes.size() / sizeof(T));
    if (!to.empty()) std::memcpy(to.data(), record.Bytes.data(), record.Bytes.size());
    return to;
}

static std::vector<std::string> Lines(const std::string& name)
{
    const auto& record = Records.at(name);
    std::istringstream text(std::string(record.Bytes.begin(), record.Bytes.end()));
    std::vector<std::string> to;
    for (std::string line; std::getline(text, line);) to.push_back(line);
    return to;
}

template <typename T, typename Got>
static void Compare(const std::string& name, const std::vector<Got>& got, double most)
{
    const auto want = Get<T>(name);
    double worst = want.size() == got.size() ? 0 : Infinity;
    for (size_t i = 0; i < want.size() && i < got.size(); i++)
    {
        if ((double)want[i] == (double)got[i]) continue;
        const auto off = std::fabs((double)want[i] - (double)got[i]);
        worst = Max(worst, std::isnan(off) ? Infinity : off);
    }
    const auto ok = worst <= most;
    if (!ok) Failed = true;
    std::printf("%s %-24s %8zu numbers, furthest off %.1e\n", ok ? "ok  " : "FAIL", name.c_str(), want.size(), worst);
}

int main(int count, char** args)
{
    if (count < 2 || !Load(args[1]))
    {
        std::printf("Give the recording: conformance/recording.bin (made by `npm run conformance` in threejs/)\n");
        return 2;
    }
    const auto names = Lines("names");
    const auto parents = Get<int>("parents");
    const auto SkinOf = [](const std::string& name) { return Skin{ Get<float>(name + ".points"), Get<int>(name + ".index"), Get<float>(name + ".weight") }; };
    const std::vector<double> back = { 0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, -0.15, 0.1, -0.05, 1 };
    const auto size = names.size() * 16;
    for (const auto& name : Lines("cases"))
    {
        const auto times = Get<double>(name + ".times");
        const auto all = Get<float>(name + ".worlds");
        const auto World = [&](size_t f) { return std::vector<float>(all.begin() + f * size, all.begin() + (f + 1) * size); };
        const auto first = World(0);
        std::vector<double> toBind;
        BoneSet bodySet;
        bodySet.AddSkin(names, Get<double>("bodyInverses"), toBind);
        bodySet.Parents = parents;
        const auto body = SkinOf("body");
        const auto solids = Body::Solids(bodySet, body, 1 / Garment::UnitOf(bodySet, body, first), Hold::UpOf(bodySet, first));
        std::vector<int> solidBones;
        std::vector<float> solidReach;
        for (const auto& entry : solids)
        {
            solidBones.push_back(entry.Bone);
            solidReach.insert(solidReach.end(), entry.Solid.Reach.begin(), entry.Solid.Reach.end());
        }
        Compare<int>(name + ".solidBones", solidBones, 0);
        Compare<float>(name + ".solidReach", solidReach, 1e-6);
        std::unique_ptr<Garment> under;
        for (const std::string part : { "dress", "cape" })
        {
            const auto dress = part == "dress";
            GarmentInput input;
            input.Bones.AddSkin(names, Get<double>("inverses"), toBind);
            input.Bones.AddSkin(names, Get<double>("bodyInverses"), toBind);
            input.Bones.Parents = parents;
            input.World = first;
            input.Skin = SkinOf(part);
            input.Normals = Get<float>(part + ".normals");
            input.Held = Hold::ByRegion(input.Bones, input.Skin, dress ? HoldTop | HoldChest | HoldWaist : HoldTop, dress ? 0.12 : 0.06, Hold::UpOf(input.Bones, first));
            if (dress && Get<uint8_t>(name + ".painted")[0] == 1) input.Freedom = Get<float>("dress.freedom");
            std::vector<Worn> worn;
            if (under) worn.push_back({ SkinOf("dress"), under->HeldPoints() });
            input.Solids = Body::SolidsOver(input.Bones, solids, worn);
            const auto held = input.Held;
            auto garment = Garment::Create(std::move(input));
            garment->Reset(first, 0);
            auto at = garment->Solver->At;
            for (size_t frame = 1; frame < times.size(); frame++)
            {
                garment->Step(times[frame], World(frame), 0);
                if (frame % 15 == 0) at.insert(at.end(), garment->Solver->At.begin(), garment->Solver->At.end());
            }
            garment->Draw(back);
            const auto id = name + "." + part + ".";
            Compare<double>(id + "toBind", toBind, 1e-9);
            Compare<uint8_t>(id + "held", held, 0);
            Compare<int>(id + "edges", garment->Rig.Edges, 0);
            Compare<float>(id + "rest", garment->Rig.Rest, 1e-6);
            Compare<float>(id + "along", garment->Rig.Along, 1e-6);
            Compare<int>(id + "near", garment->Rig.NearHandles, 0);
            Compare<float>(id + "weights", garment->Rig.Weights, 1e-5);
            Compare<float>(id + "probes", garment->ProbesNow, 1e-5);
            Compare<float>(id + "at", at, 1e-3);
            Compare<float>(id + "position", garment->Position(), 1e-3);
            Compare<float>(id + "normal", garment->Normal(), 2e-2);
            under = std::move(garment);
        }
    }
    std::printf(Failed ? "The C++ core differs from the TypeScript one.\n" : "The C++ core does what the TypeScript one does.\n");
    return Failed ? 1 : 0;
}
