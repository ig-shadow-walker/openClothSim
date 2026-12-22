using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using OpenClothSim.Core;

/// <summary>Repeats the TypeScript cloth's recording (conformance/generate.ts) with the C# core and compares.</summary>
static class Program
{
    static readonly Dictionary<string, Array> Records = new Dictionary<string, Array>();
    static bool _failed;

    static T[] Get<T>(string name) => (T[])Records[name];

    static void Load(string path)
    {
        using var reader = new BinaryReader(File.OpenRead(path));
        while (reader.BaseStream.Position < reader.BaseStream.Length)
        {
            var name = Encoding.UTF8.GetString(reader.ReadBytes(reader.ReadInt32()));
            var kind = reader.ReadInt32();
            var count = reader.ReadInt32();
            Records[name] = kind switch
            {
                0 => MemoryMarshal.Cast<byte, float>(reader.ReadBytes(count * 4)).ToArray(),
                1 => MemoryMarshal.Cast<byte, double>(reader.ReadBytes(count * 8)).ToArray(),
                2 => MemoryMarshal.Cast<byte, int>(reader.ReadBytes(count * 4)).ToArray(),
                3 => reader.ReadBytes(count),
                _ => Encoding.UTF8.GetString(reader.ReadBytes(count)).Split('\n'),
            };
        }
    }

    static void Compare(string name, IEnumerable<double> got, double most)
    {
        var want = Records[name].Cast<object>().Select(Convert.ToDouble).ToArray();
        var have = got.ToArray();
        double worst = have.Length == want.Length ? 0 : double.PositiveInfinity;
        for (var i = 0; i < want.Length && i < have.Length; i++)
            if (!want[i].Equals(have[i])) worst = Math.Max(worst, double.IsNaN(have[i]) ? double.PositiveInfinity : Math.Abs(want[i] - have[i]));
        var ok = worst <= most;
        if (!ok) _failed = true;
        Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name,-24} {want.Length,8} numbers, furthest off {worst:0.0e+0}");
    }

    static int Main(string[] args)
    {
        Load(args[0]);
        var names = Get<string>("names");
        var parents = Get<int>("parents");
        Skin SkinOf(string name) => new Skin { Points = Get<float>(name + ".points"), Index = Get<int>(name + ".index"), Weight = Get<float>(name + ".weight") };
        var back = new[] { 0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, -0.15, 0.1, -0.05, 1 };
        foreach (var name in Get<string>("cases"))
        {
            var times = Get<double>(name + ".times");
            var worlds = Enumerable.Range(0, times.Length).Select(f => Get<float>(name + ".worlds").Skip(f * names.Length * 16).Take(names.Length * 16).ToArray()).ToArray();
            var bodySet = new BoneSet();
            bodySet.AddSkin(names, names, Get<double>("bodyInverses"), out _);
            for (var b = 0; b < names.Length; b++) bodySet.Parents[b] = parents[b];
            var body = SkinOf("body");
            var solids = Body.Solids(bodySet, body, 1 / Garment.UnitOf(bodySet, body, worlds[0]), Hold.UpOf(bodySet, worlds[0]));
            Compare(name + ".solidBones", solids.Select(s => (double)s.Bone), 0);
            Compare(name + ".solidReach", solids.SelectMany(s => s.Solid.Reach).Select(v => (double)v), 1e-6);
            Garment under = null;
            foreach (var part in new[] { "dress", "cape" })
            {
                var set = new BoneSet();
                set.AddSkin(names, names, Get<double>("inverses"), out _);
                set.AddSkin(names, names, Get<double>("bodyInverses"), out var toBind);
                for (var b = 0; b < names.Length; b++) set.Parents[b] = parents[b];
                var skin = SkinOf(part);
                var held = Hold.ByRegion(set, skin, part == "dress" ? HoldRegion.Top | HoldRegion.Chest | HoldRegion.Waist : HoldRegion.Top, part == "dress" ? 0.12 : 0.06, Hold.UpOf(set, worlds[0]));
                var worn = under == null ? new Worn[0] : new[] { new Worn { Skin = SkinOf("dress"), Use = under.HeldPoints() } };
                var garment = Garment.Create(new GarmentInput
                {
                    Bones = set, World = worlds[0], Skin = skin, Normals = Get<float>(part + ".normals"), Held = held,
                    Freedom = part == "dress" && Get<byte>(name + ".painted")[0] == 1 ? Get<float>("dress.freedom") : null,
                    Solids = Body.SolidsOver(set, solids, worn),
                });
                garment.Reset(worlds[0], 0);
                var at = new List<float>(garment.Solver.At);
                for (var frame = 1; frame < times.Length; frame++)
                {
                    garment.Step(times[frame], worlds[frame], 0);
                    if (frame % 15 == 0) at.AddRange(garment.Solver.At);
                }
                garment.Draw(back);
                var id = $"{name}.{part}.";
                Compare(id + "toBind", toBind, 1e-9);
                Compare(id + "held", held.Select(v => (double)v), 0);
                Compare(id + "edges", garment.Rig.Edges.Select(v => (double)v), 0);
                Compare(id + "rest", garment.Rig.Rest.Select(v => (double)v), 1e-6);
                Compare(id + "along", garment.Rig.Along.Select(v => (double)v), 1e-6);
                Compare(id + "near", garment.Rig.NearHandles.Select(v => (double)v), 0);
                Compare(id + "weights", garment.Rig.Weights.Select(v => (double)v), 1e-5);
                Compare(id + "probes", garment.ProbesNow.Select(v => (double)v), 1e-5);
                Compare(id + "at", at.Select(v => (double)v), 1e-3);
                Compare(id + "position", garment.Position.Select(v => (double)v), 1e-3);
                Compare(id + "normal", garment.Normal.Select(v => (double)v), 2e-2);
                under = garment;
            }
        }
        Console.WriteLine(_failed ? "The C# core differs from the TypeScript one." : "The C# core does what the TypeScript one does.");
        return _failed ? 1 : 0;
    }
}
