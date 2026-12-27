using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using OpenClothSim;
using OpenClothSim.Core;
using UnityEngine;

/// <summary>
/// The Unity benchmark: times <see cref="OpenCloth.Step"/> over the frames in a scene file (benchmark/scene.ts), then quits.
/// <c>threejs/demo/benchmark.ts</c> does the same frames in three.js: keep the two the same.
/// Start the player with <c>-scene [file] -results [file]</c>.
/// </summary>
public sealed class ClothBenchmark : MonoBehaviour
{
    [RuntimeInitializeOnLoadMethod]
    static void Begin()
    {
        if (Argument("-scene") != null) new GameObject("Benchmark").AddComponent<ClothBenchmark>();
    }

    static string Argument(string name)
    {
        var all = Environment.GetCommandLineArgs();
        var at = Array.IndexOf(all, name);
        return at >= 0 && at + 1 < all.Length ? all[at + 1] : null;
    }

    void Start()
    {
        string results;
        try
        {
            results = Run(Argument("-scene"));
        }
        catch (Exception error)
        {
            results = error.ToString();
        }
        File.WriteAllText(Argument("-results"), results);
        Application.Quit();
    }

    static string Run(string path)
    {
        using var reader = new BinaryReader(File.OpenRead(path));
        float[] Floats()
        {
            var values = new float[reader.ReadInt32()];
            for (var i = 0; i < values.Length; i++) values[i] = reader.ReadSingle();
            return values;
        }
        int[] Ints()
        {
            var values = new int[reader.ReadInt32()];
            for (var i = 0; i < values.Length; i++) values[i] = reader.ReadInt32();
            return values;
        }
        Vector3 Vector(float[] from, int o) => new Vector3(from[o], from[o + 1], from[o + 2]);

        var names = Encoding.UTF8.GetString(reader.ReadBytes(reader.ReadInt32())).Split('\n');
        var parents = Ints();
        var places = Floats();
        var inverses = Floats();
        var root = new GameObject("Character");
        root.SetActive(false);
        var bones = names.Select(name => new GameObject(name).transform).ToArray();
        for (var b = 0; b < bones.Length; b++)
        {
            bones[b].SetParent(parents[b] < 0 ? root.transform : bones[parents[b]], false);
            bones[b].localPosition = Vector(places, b * 3);
        }
        var binds = bones.Select((_, b) =>
        {
            var m = new Matrix4x4();
            for (var k = 0; k < 16; k++) m[k] = inverses[b * 16 + k];
            return m;
        }).ToArray();
        SkinnedMeshRenderer Skinned(string name)
        {
            var points = Floats();
            var normals = Floats();
            var weight = Floats();
            var index = Ints();
            var triangles = Ints();
            var mesh = new Mesh { name = name, indexFormat = UnityEngine.Rendering.IndexFormat.UInt32 };
            mesh.vertices = Enumerable.Range(0, points.Length / 3).Select(i => Vector(points, i * 3)).ToArray();
            mesh.normals = Enumerable.Range(0, points.Length / 3).Select(i => Vector(normals, i * 3)).ToArray();
            mesh.triangles = triangles;
            mesh.boneWeights = Enumerable.Range(0, points.Length / 3).Select(i => new BoneWeight
            {
                boneIndex0 = index[i * 4], boneIndex1 = index[i * 4 + 1], boneIndex2 = index[i * 4 + 2], boneIndex3 = index[i * 4 + 3],
                weight0 = weight[i * 4], weight1 = weight[i * 4 + 1], weight2 = weight[i * 4 + 2], weight3 = weight[i * 4 + 3],
            }).ToArray();
            mesh.bindposes = binds;
            var holder = new GameObject(name);
            holder.transform.SetParent(root.transform, false);
            var renderer = holder.AddComponent<SkinnedMeshRenderer>();
            renderer.sharedMesh = mesh;
            renderer.bones = bones;
            renderer.rootBone = bones[0];
            return renderer;
        }
        var body = Skinned("Body");
        var dress = Skinned("Dress");
        var counts = Ints();
        int motions = counts[0], frames = counts[1], rate = counts[2];
        // Two numbers a round: the most handles, and how the dress meets the skin.
        var rounds = Ints();
        var poses = Floats();
        var size = 3 + bones.Length * 4;

        void Pose(int motion, int frame)
        {
            var o = (motion * (frames + 1) + frame) * size;
            bones[0].localPosition = Vector(poses, o);
            for (var b = 0; b < bones.Length; b++)
            {
                var q = o + 3 + b * 4;
                bones[b].localRotation = new Quaternion(poses[q], poses[q + 1], poses[q + 2], poses[q + 3]);
            }
        }

        var cloth = root.AddComponent<OpenCloth>();
        cloth.body.Add(body);
        cloth.garments.Add(new OpenCloth.GarmentSettings { renderer = dress, hold = HoldRegion.Top | HoldRegion.Chest | HoldRegion.Waist });
        cloth.useGround = true;
        var text = new StringBuilder($"{SystemInfo.processorType}, Unity {Application.unityVersion}, {(IsIl2Cpp ? "IL2CPP" : "Mono")}, {SystemInfo.graphicsDeviceType}\n");
        text.AppendLine("handles   skin  points  solids  median ms  95% under ms  check");
        var watch = new Stopwatch();
        // The first round is thrown away: the code is still being compiled, and it has every part of it.
        for (var round = -1; round < rounds.Length / 2; round++)
        {
            var from = round < 0 ? 2 : round;
            root.SetActive(false);
            for (var b = 0; b < bones.Length; b++) bones[b].localRotation = Quaternion.identity;
            bones[0].localPosition = Vector(places, 0);
            cloth.maxHandles = rounds[from * 2];
            cloth.skin = (OpenCloth.SkinContact)rounds[from * 2 + 1];
            root.SetActive(true);
            var garment = cloth.Cloths[0].Garment;
            var times = new double[motions * frames];
            for (var motion = 0; motion < motions; motion++)
            {
                Pose(motion, 0);
                cloth.ResetCloth();
                for (var frame = 1; frame <= frames; frame++)
                {
                    Pose(motion, frame);
                    watch.Restart();
                    cloth.Step(1f / rate);
                    watch.Stop();
                    times[motion * frames + frame - 1] = watch.Elapsed.TotalMilliseconds;
                }
            }
            if (round < 0) continue;
            Array.Sort(times);
            text.AppendLine(FormattableString.Invariant($"{garment.Rig.Count,7}  {cloth.skin.ToString().ToLowerInvariant(),5}  {garment.Position.Length / 3,6}  {garment.Solids.Count,6}  {times[times.Length / 2],9:0.00}  {times[(int)(times.Length * 0.95)],12:0.00}  {garment.Position.Sum(v => (double)v):0.0}"));
        }
        return text.ToString();
    }

#if ENABLE_IL2CPP
    const bool IsIl2Cpp = true;
#else
    const bool IsIl2Cpp = false;
#endif
}
