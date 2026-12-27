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
        /* Each is put on and drawn before the next is made: a garment worn over a cloth one meets it where it is drawn. */
        const auto skinned = Get<int>(name + ".skin")[0];
        const auto MeshOf = [&](const std::string& part, std::shared_ptr<const DrawnCloth> drawn) { return WornMesh{ SkinOf(part), Get<float>(part + ".normals"), Get<int>(part + ".triangles"), std::move(drawn) }; };
        struct Made
        {
            std::string Part;
            std::vector<double> ToBind;
            std::vector<uint8_t> Held;
            std::unique_ptr<OpenCloth::Garment> Garment;
            std::vector<float> At;
        };
        std::vector<Made> worn;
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
            input.Triangles = Get<int>(part + ".triangles");
            input.Held = Hold::ByRegion(input.Bones, input.Skin, dress ? HoldTop | HoldChest | HoldWaist : HoldTop, dress ? 0.12 : 0.06, Hold::UpOf(input.Bones, first));
            if (dress && Get<uint8_t>(name + ".painted")[0] == 1) input.Freedom = Get<float>("dress.freedom");
            const auto* under = worn.empty() ? nullptr : worn[0].Garment.get();
            std::vector<Worn> beneath;
            if (under) beneath.push_back({ SkinOf("dress"), under->HeldPoints() });
            input.Solids = Body::SolidsOver(input.Bones, solids, beneath);
            if (skinned != 0)
            {
                auto contact = std::make_shared<Contact>();
                contact->Body = { MeshOf("bare", nullptr), MeshOf("belt", nullptr) };
                if (under) contact->Beneath = { MeshOf("dress", under->Drawn) };
                contact->Light = skinned == 1;
                input.Contact = contact;
            }
            const auto held = input.Held;
            auto garment = Garment::Create(std::move(input));
            garment->Reset(first, 0);
            garment->Draw(back);
            auto at = garment->Solver->At;
            worn.push_back({ part, toBind, held, std::move(garment), std::move(at) });
        }
        for (size_t frame = 1; frame < times.size(); frame++)
        {
            const auto world = World(frame);
            for (auto& entry : worn)
            {
                entry.Garment->Step(times[frame], world, 0);
                entry.Garment->Draw(back);
                if (frame % 15 == 0) entry.At.insert(entry.At.end(), entry.Garment->Solver->At.begin(), entry.Garment->Solver->At.end());
            }
        }
        for (const auto& entry : worn)
        {
            const auto& garment = entry.Garment;
            const auto id = name + "." + entry.Part + ".";
            std::vector<float> surface, facing, turned, off;
            std::vector<int> beside, made, over;
            const auto Join = [](auto& to, const auto& from) { to.insert(to.end(), from.begin(), from.end()); };
            for (const auto& ties : garment->Ties)
            {
                Join(surface, ties->Surface->Rest);
                Join(facing, ties->Surface->RestNormal);
                Join(turned, ties->Surface->Normal);
                Join(beside, ties->Surface->Beside);
                Join(made, ties->Made);
                Join(off, ties->Off);
                Join(over, ties->Now);
            }
            Compare<double>(id + "toBind", entry.ToBind, 1e-9);
            Compare<uint8_t>(id + "held", entry.Held, 0);
            Compare<int>(id + "edges", garment->Rig.Edges, 0);
            Compare<float>(id + "rest", garment->Rig.Rest, 1e-6);
            Compare<float>(id + "along", garment->Rig.Along, 1e-6);
            Compare<int>(id + "near", garment->Rig.NearHandles, 0);
            Compare<float>(id + "weights", garment->Rig.Weights, 1e-5);
            Compare<float>(id + "probes", garment->ProbesNow, 1e-5);
            Compare<float>(id + "surface", surface, 1e-6);
            Compare<float>(id + "facing", facing, 1e-5);
            Compare<float>(id + "turned", turned, 2e-2);
            Compare<int>(id + "beside", beside, 0);
            Compare<int>(id + "made", made, 0);
            Compare<float>(id + "off", off, 1e-5);
            Compare<int>(id + "over", over, 0);
            Compare<float>(id + "at", entry.At, 1e-3);
            Compare<float>(id + "position", garment->Position(), 1e-3);
            Compare<float>(id + "normal", garment->Normal(), 2e-2);
        }
    }
    std::printf(Failed ? "The C++ core differs from the TypeScript one.\n" : "The C++ core does what the TypeScript one does.\n");
    return Failed ? 1 : 0;
}
