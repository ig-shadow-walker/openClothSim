using System;
using System.Collections.Generic;
using System.Linq;
using OpenClothSim.Core;
using UnityEngine;
using UnityEngine.Rendering;

namespace OpenClothSim
{
    /// <summary>
    /// Makes the garments of a skinned character move as cloth. Put it on the character's root and list the garments. Each
    /// frame, after the animation, it steps the cloth and draws it with a mesh of its own; the garment's own renderer is
    /// hidden while this is on, and is back as it was when this is turned off.
    /// </summary>
    [DefaultExecutionOrder(10000)]
    [DisallowMultipleComponent]
    [AddComponentMenu("Physics/Open Cloth")]
    public sealed class OpenCloth : MonoBehaviour
    {
        /// <summary>Where a garment's painted freedom is kept: 0 is held to the body, 1 is not painted.</summary>
        public enum FreedomSource { None, VertexColorRed, VertexColorAlpha, Uv4X }

        /// <summary>
        /// How the cloth meets the body's real skin, besides its solids. <c>Full</c>: cloth stays off the skin as it is bent now,
        /// and under what lies over it (a belt, a cape), and what is drawn is looked at once more against both. <c>Light</c>: the
        /// same with fewer points, for phones. <c>Off</c>: only the solids: the fastest, and skin can show where a joint bends out
        /// of its solid.
        /// </summary>
        public enum SkinContact { Full, Light, Off }

        [Serializable]
        public sealed class GarmentSettings
        {
            [Tooltip("The garment. Its mesh needs Read/Write turned on in its import settings.")]
            public SkinnedMeshRenderer renderer;
            [Tooltip("The body regions the garment is held at. The rest of it hangs.")]
            public HoldRegion hold = HoldRegion.Top;
            [Range(0, 1), Tooltip("The share of the garment's height that Top holds.")]
            public float top = (float)Hold.DefaultTop;
            public Fabric fabric = new Fabric();
            [Tooltip("What this garment is worn over, besides the body.")]
            public List<SkinnedMeshRenderer> over = new List<SkinnedMeshRenderer>();
            [Tooltip("Where the mesh keeps a painted freedom: 0 is held to the body, 1 is not painted.")]
            public FreedomSource painted = FreedomSource.None;
            [Tooltip("More points to hold, by vertex number.")]
            public List<int> pinned = new List<int>();
        }

        /// <summary>A cloth that is running.</summary>
        public sealed class Running
        {
            public SkinnedMeshRenderer Source { get; internal set; }
            /// <summary>The renderer drawn in the garment's place.</summary>
            public MeshRenderer Drawn { get; internal set; }
            public Mesh Mesh { get; internal set; }
            public Garment Garment { get; internal set; }
            internal Transform[] Bones;
            internal float[] World;
            internal Vector3[] Points, Normals;
            internal bool Tangents, WasOff;
        }

        public List<GarmentSettings> garments = new List<GarmentSettings>();
        [Tooltip("What of the character is its body. Every other skinned mesh under this object when empty.")]
        public List<SkinnedMeshRenderer> body = new List<SkinnedMeshRenderer>();
        [Tooltip("Colliders of your own that move with a bone (capsules, spheres and boxes), added to the body's.")]
        public List<Collider> extraColliders = new List<Collider>();
        [Min(0.0001f), Tooltip("Scene units in a metre. For a character of another size, its height divided by 1.8.")]
        public float metre = 1;
        [Tooltip("Metres per second squared.")]
        public float gravity = 9.81f;
        [Tooltip("Keep the cloth above a flat ground.")]
        public bool useGround;
        [Tooltip("The ground's height in the scene.")]
        public float ground;
        [Tooltip("Keep hands outside the cloth.")]
        public bool hands = true;
        [Tooltip("How the cloth meets the body's real skin, besides its solids. Light is for phones; Off is the fastest, and skin can show where a joint bends.")]
        public SkinContact skin = SkinContact.Full;
        [Min(0.005f), Tooltip("How far apart the simulated handles are, in metres.")]
        public float spacing = 0.036f;
        [Range(16, 2000), Tooltip("The most handles a garment has.")]
        public int maxHandles = 640;
        [Tooltip("Keep tangents right for normal maps. Costs a little each frame.")]
        public bool updateTangents = true;

        readonly List<Running> _running = new List<Running>();
        readonly double[] _into = new double[16];

        /// <summary>The garments that are running. One held all over is not here: it stays a skinned mesh.</summary>
        public IReadOnlyList<Running> Cloths => _running;

        void OnEnable() => Build();

        void OnDisable() => Clear();

        void LateUpdate()
        {
            if (Time.deltaTime > 0) Step(Time.deltaTime);
        }

        /// <summary>Makes the cloth again, after a change to the settings.</summary>
        public void Rebuild()
        {
            Clear();
            if (isActiveAndEnabled) Build();
        }

        /// <summary>Advances the cloth. Called each frame by itself; call it yourself only when you turn that off by pausing time.</summary>
        public void Step(float deltaTime) => Advance(deltaTime);

        /// <summary>Puts the cloth back on the body, hanging and still: after a teleport or a cut to another clip.</summary>
        public void ResetCloth() => Advance(null);

        void Advance(float? deltaTime)
        {
            Copy(transform.worldToLocalMatrix, _into, 0);
            var height = useGround ? ground : double.NegativeInfinity;
            foreach (var cloth in _running)
            {
                if (!ReadWorld(cloth.Bones, cloth.World)) continue;
                if (deltaTime.HasValue) cloth.Garment.Step(deltaTime.Value, cloth.World, height);
                else cloth.Garment.Reset(cloth.World, height);
                cloth.Garment.Draw(_into);
                Write(cloth.Garment.Position, cloth.Points);
                cloth.Mesh.SetVertices(cloth.Points);
                if (cloth.Normals != null)
                {
                    Write(cloth.Garment.Normal, cloth.Normals);
                    cloth.Mesh.SetNormals(cloth.Normals);
                }
                if (cloth.Tangents && updateTangents) cloth.Mesh.RecalculateTangents();
                cloth.Mesh.RecalculateBounds();
            }
        }

        void Build()
        {
            var wanted = garments.Where(garment => garment.renderer != null).ToList();
            foreach (var garment in wanted.ToArray())
                if (!IsUsable(garment.renderer)) wanted.Remove(garment);
            if (wanted.Count == 0) return;

            var notBody = new HashSet<SkinnedMeshRenderer>(wanted.Select(garment => garment.renderer).Concat(wanted.SelectMany(garment => garment.over)));
            var given = body.Where(renderer => renderer != null).ToList();
            var bodies = (given.Count > 0 ? given : GetComponentsInChildren<SkinnedMeshRenderer>().Where(renderer => !notBody.Contains(renderer))).Where(IsUsable).ToList();

            /* THE BODY'S SOLIDS, in their own bones' space: the same whatever space a garment was bound in. */
            var solids = new List<(Transform bone, Solid solid, bool skin)>();
            if (bodies.Count > 0)
            {
                var set = new BoneSet();
                var objects = new List<Transform>();
                var skin = Skin.Join(bodies.Select(renderer => ReadSkin(set, objects, renderer, out _, false)).ToList());
                LinkParents(set, objects);
                var world = new float[objects.Count * 16];
                ReadWorld(objects, world);
                foreach (var entry in Body.Solids(set, skin, metre / Garment.UnitOf(set, skin, world), Hold.UpOf(set, world))) solids.Add((objects[entry.Bone], entry.Solid, entry.Skin));
            }

            /* THE GARMENTS, those worn underneath first: one over another meets the lower one where it was just drawn. */
            var made = new Dictionary<SkinnedMeshRenderer, Garment>();
            foreach (var garment in wanted.OrderBy(garment => LayerOf(garment, wanted, new List<GarmentSettings>())))
            {
                var source = garment.renderer;
                var set = new BoneSet();
                var objects = new List<Transform>();
                var skin = ReadSkin(set, objects, source, out var normals, true);
                // The body's bones too: a skirt is often skinned to the hips alone, and the legs still push it.
                var isMet = this.skin != SkinContact.Off;
                var met = bodies.Select(renderer => ReadWorn(set, objects, renderer, null, isMet)).ToList();
                var beneath = new List<WornMesh>();
                var worn = new List<Worn>();
                foreach (var renderer in garment.over.Where(renderer => renderer != null && renderer != source && IsUsable(renderer)))
                {
                    made.TryGetValue(renderer, out var lower);
                    var mesh = ReadWorn(set, objects, renderer, lower?.Drawn, isMet);
                    beneath.Add(mesh);
                    worn.Add(new Worn { Skin = mesh.Skin, Use = lower?.HeldPoints() });
                }
                LinkParents(set, objects);
                var world = new float[objects.Count * 16];
                ReadWorld(objects, world);

                var held = Hold.ByRegion(set, skin, garment.hold, garment.top, Hold.UpOf(set, world));
                foreach (var pin in garment.pinned)
                    if (pin >= 0 && pin < held.Length) held[pin] = 1;
                var known = new List<BoneSolid>();
                foreach (var (bone, solid, isSkin) in solids)
                    if (set.IndexOf(bone) >= 0) known.Add(new BoneSolid(set.IndexOf(bone), solid, isSkin));
                foreach (var extra in extraColliders) AddCollider(set, extra, known);
                var cloth = Garment.Create(new GarmentInput
                {
                    Bones = set, World = world, Skin = skin, Normals = normals, Held = held, Freedom = ReadFreedom(source.sharedMesh, garment.painted),
                    Solids = Body.SolidsOver(set, known, worn), Fabric = garment.fabric, Metre = metre, G = gravity, Spacing = spacing, Most = maxHandles, Hands = hands,
                    Triangles = source.sharedMesh.triangles, Contact = isMet ? new Contact { Body = met, Beneath = beneath, Light = this.skin == SkinContact.Light } : null,
                });
                made[source] = cloth;
                if (cloth != null) _running.Add(Draw(source, cloth, objects.ToArray(), world));
            }
            ResetCloth();
        }

        /// <summary>How many of the garments that are cloth lie under this one, one over the other.</summary>
        static int LayerOf(GarmentSettings garment, List<GarmentSettings> wanted, List<GarmentSettings> past)
        {
            if (past.Contains(garment)) return 0;
            past.Add(garment);
            var most = 0;
            foreach (var other in wanted)
                if (other != garment && garment.over.Contains(other.renderer)) most = Mathf.Max(most, LayerOf(other, wanted, past) + 1);
            past.Remove(garment);
            return most;
        }

        /// <summary>A mesh the cloth meets. Its normals and triangles are read only when its skin is met.</summary>
        static WornMesh ReadWorn(BoneSet set, List<Transform> objects, SkinnedMeshRenderer renderer, DrawnCloth drawn, bool isMet)
        {
            var skin = ReadSkin(set, objects, renderer, out var normals, isMet);
            return new WornMesh { Skin = skin, Normals = normals, Triangles = isMet ? renderer.sharedMesh.triangles : null, Drawn = drawn };
        }

        /// <summary>The mesh that is drawn: the garment's own triangles and materials, its points written each frame.</summary>
        Running Draw(SkinnedMeshRenderer source, Garment cloth, Transform[] bones, float[] world)
        {
            var mesh = Instantiate(source.sharedMesh);
            mesh.name = source.sharedMesh.name + " (cloth)";
            mesh.hideFlags = HideFlags.HideAndDontSave;
            mesh.ClearBlendShapes();
            mesh.boneWeights = null;
            mesh.bindposes = Array.Empty<Matrix4x4>();
            mesh.MarkDynamic();

            var holder = new GameObject(source.name + " (cloth)") { hideFlags = HideFlags.DontSave, layer = source.gameObject.layer };
            holder.transform.SetParent(transform, false);
            holder.AddComponent<MeshFilter>().sharedMesh = mesh;
            var drawn = holder.AddComponent<MeshRenderer>();
            drawn.sharedMaterials = source.sharedMaterials;
            drawn.shadowCastingMode = source.shadowCastingMode;
            drawn.receiveShadows = source.receiveShadows;
            drawn.lightProbeUsage = source.lightProbeUsage;
            drawn.reflectionProbeUsage = source.reflectionProbeUsage;
            drawn.probeAnchor = source.probeAnchor != null ? source.probeAnchor : source.rootBone;
            drawn.renderingLayerMask = source.renderingLayerMask;
            drawn.sortingLayerID = source.sortingLayerID;
            drawn.sortingOrder = source.sortingOrder;
            // What moves is the mesh, not the object: motion vectors made from the object would be wrong.
            drawn.motionVectorGenerationMode = MotionVectorGenerationMode.Camera;
            var running = new Running
            {
                Source = source, Drawn = drawn, Mesh = mesh, Garment = cloth, Bones = bones, World = world,
                Points = new Vector3[mesh.vertexCount], Normals = cloth.Normal != null ? new Vector3[mesh.vertexCount] : null,
                Tangents = mesh.HasVertexAttribute(VertexAttribute.Tangent), WasOff = source.forceRenderingOff,
            };
            source.forceRenderingOff = true;
            return running;
        }

        void Clear()
        {
            foreach (var cloth in _running)
            {
                if (cloth.Source != null) cloth.Source.forceRenderingOff = cloth.WasOff;
                if (cloth.Drawn != null) Remove(cloth.Drawn.gameObject);
                Remove(cloth.Mesh);
            }
            _running.Clear();
        }

        static void Remove(UnityEngine.Object thing)
        {
            if (Application.isPlaying) Destroy(thing);
            else DestroyImmediate(thing);
        }

        static bool IsUsable(SkinnedMeshRenderer renderer)
        {
            var mesh = renderer != null ? renderer.sharedMesh : null;
            if (mesh == null) return false;
            if (!mesh.isReadable)
            {
                Debug.LogWarning($"Open Cloth: the mesh \"{mesh.name}\" cannot be read. Turn on Read/Write in its import settings.", renderer);
                return false;
            }
            if (mesh.vertexCount > 0 && mesh.bindposes.Length > 0 && mesh.boneWeights.Length > 0 && renderer.bones.Length >= mesh.bindposes.Length) return true;
            Debug.LogWarning($"Open Cloth: \"{renderer.name}\" has no skin weights or bones. Cloth needs a mesh skinned to the character.", renderer);
            return false;
        }

        /// <summary>Adds a renderer's bones to <paramref name="set"/> and reads its points into the set's bind space.</summary>
        static Skin ReadSkin(BoneSet set, List<Transform> objects, SkinnedMeshRenderer renderer, out float[] normals, bool wantNormals)
        {
            var mesh = renderer.sharedMesh;
            var bindposes = mesh.bindposes;
            var bones = new Transform[bindposes.Length];
            var inverses = new double[bones.Length * 16];
            for (var b = 0; b < bones.Length; b++)
            {
                // A bone that is missing: Unity draws what it carries at the renderer, so that stands in for it.
                bones[b] = renderer.bones[b] != null ? renderer.bones[b] : renderer.transform;
                Copy(bindposes[b], inverses, b * 16);
            }
            var map = set.AddSkin(bones, bones.Select(bone => bone.name).ToList(), inverses, out var m);
            for (var b = 0; b < bones.Length; b++)
            {
                while (objects.Count <= map[b]) objects.Add(null);
                objects[map[b]] = bones[b];
            }

            var points = mesh.vertices;
            var weights = mesh.boneWeights;
            var own = wantNormals ? mesh.normals : null;
            normals = own != null && own.Length == points.Length ? new float[points.Length * 3] : null;
            var skin = new Skin { Points = new float[points.Length * 3], Index = new int[points.Length * 4], Weight = new float[points.Length * 4] };
            for (var i = 0; i < points.Length; i++)
            {
                var p = points[i];
                for (var r = 0; r < 3; r++) skin.Points[i * 3 + r] = (float)(m[r] * p.x + m[4 + r] * p.y + m[8 + r] * p.z + m[12 + r]);
                if (normals != null)
                {
                    var n = own[i];
                    var turned = new Vector3((float)(m[0] * n.x + m[4] * n.y + m[8] * n.z), (float)(m[1] * n.x + m[5] * n.y + m[9] * n.z), (float)(m[2] * n.x + m[6] * n.y + m[10] * n.z)).normalized;
                    for (var r = 0; r < 3; r++) normals[i * 3 + r] = turned[r];
                }
                var w = weights[i];
                Share(skin, map, i * 4, w.boneIndex0, w.weight0);
                Share(skin, map, i * 4 + 1, w.boneIndex1, w.weight1);
                Share(skin, map, i * 4 + 2, w.boneIndex2, w.weight2);
                Share(skin, map, i * 4 + 3, w.boneIndex3, w.weight3);
                float sum = 0;
                for (var k = i * 4; k < i * 4 + 4; k++) sum += skin.Weight[k];
                if (sum > 0) for (var k = i * 4; k < i * 4 + 4; k++) skin.Weight[k] /= sum;
                else skin.Weight[i * 4] = 1;
            }
            return skin;
        }

        static void Share(Skin skin, int[] map, int slot, int bone, float weight)
        {
            if (!(weight > 0) || bone >= map.Length) return;
            skin.Index[slot] = map[bone];
            skin.Weight[slot] = weight;
        }

        static void LinkParents(BoneSet set, List<Transform> objects)
        {
            for (var n = 0; n < objects.Count; n++)
            {
                var up = objects[n].parent;
                while (up != null && set.IndexOf(up) < 0) up = up.parent;
                set.Parents[n] = up != null ? set.IndexOf(up) : -1;
            }
        }

        /// <summary>A collider as a solid of the nearest bone above it.</summary>
        void AddCollider(BoneSet set, Collider collider, List<BoneSolid> to)
        {
            if (collider == null) return;
            var bone = collider.transform;
            while (bone != null && set.IndexOf(bone) < 0) bone = bone.parent;
            if (bone == null)
            {
                Debug.LogWarning($"Open Cloth: the collider \"{collider.name}\" is under no bone of the character, so it is left out.", collider);
                return;
            }
            var toBone = bone.worldToLocalMatrix * collider.transform.localToWorldMatrix;
            var points = new List<float>();
            void Add(Vector3 local)
            {
                var p = toBone.MultiplyPoint3x4(local);
                points.Add(p.x);
                points.Add(p.y);
                points.Add(p.z);
            }
            // Unity keeps spheres and capsules round under an uneven scale, by the largest side: taken back out here.
            var scale = collider.transform.lossyScale;
            scale = new Vector3(Mathf.Max(Mathf.Abs(scale.x), 1e-6f), Mathf.Max(Mathf.Abs(scale.y), 1e-6f), Mathf.Max(Mathf.Abs(scale.z), 1e-6f));
            void Ball(Vector3 centre, float worldRadius)
            {
                var d = Solid.Directions;
                for (var s = 0; s < Solid.Sides; s++) Add(centre + new Vector3(d[s * 3] * worldRadius / scale.x, d[s * 3 + 1] * worldRadius / scale.y, d[s * 3 + 2] * worldRadius / scale.z));
            }
            switch (collider)
            {
                case BoxCollider box:
                    for (var k = 0; k < 8; k++) Add(box.center + Vector3.Scale(box.size / 2, new Vector3((k & 1) * 2 - 1, (k & 2) - 1, (k & 4) / 2 - 1)));
                    break;
                case SphereCollider sphere:
                    Ball(sphere.center, sphere.radius * Mathf.Max(scale.x, scale.y, scale.z));
                    break;
                case CapsuleCollider capsule:
                    var axis = capsule.direction;
                    var radius = capsule.radius * Mathf.Max(scale[(axis + 1) % 3], scale[(axis + 2) % 3]);
                    var half = Vector3.zero;
                    half[axis] = Mathf.Max(0, capsule.height * scale[axis] / 2 - radius) / scale[axis];
                    Ball(capsule.center + half, radius);
                    Ball(capsule.center - half, radius);
                    break;
                default:
                    Debug.LogWarning($"Open Cloth: \"{collider.name}\" is not a capsule, sphere or box, so it is left out.", collider);
                    return;
            }
            to.Add(new BoneSolid(set.IndexOf(bone), Solid.FromPoints(points.ToArray())));
        }

        static float[] ReadFreedom(Mesh mesh, FreedomSource source)
        {
            if (source == FreedomSource.None) return null;
            if (source == FreedomSource.Uv4X)
            {
                var uvs = mesh.uv4;
                return uvs.Length == mesh.vertexCount ? uvs.Select(uv => Mathf.Clamp01(uv.x)).ToArray() : null;
            }
            var colors = mesh.colors;
            return colors.Length == mesh.vertexCount ? colors.Select(color => Mathf.Clamp01(source == FreedomSource.VertexColorRed ? color.r : color.a)).ToArray() : null;
        }

        /// <summary>False when a bone is gone: the character is being taken down.</summary>
        static bool ReadWorld(IReadOnlyList<Transform> bones, float[] world)
        {
            for (var b = 0; b < bones.Count; b++)
            {
                if (bones[b] == null) return false;
                var m = bones[b].localToWorldMatrix;
                for (var k = 0; k < 16; k++) world[b * 16 + k] = m[k];
            }
            return true;
        }

        static void Write(float[] from, Vector3[] to)
        {
            for (var i = 0; i < to.Length; i++) to[i] = new Vector3(from[i * 3], from[i * 3 + 1], from[i * 3 + 2]);
        }

        static void Copy(Matrix4x4 from, double[] to, int o)
        {
            for (var k = 0; k < 16; k++) to[o + k] = from[k];
        }

        void OnDrawGizmosSelected()
        {
            foreach (var cloth in _running)
            {
                var solids = cloth.Garment.Solids;
                for (var c = 0; c < solids.Count; c++)
                {
                    var solid = solids[c].Solid;
                    var m = Matrix4x4.identity;
                    for (var k = 0; k < 16; k++) m[k] = cloth.Garment.SolidsNow[c * 16 + k];
                    Gizmos.color = new Color(0.2f, 0.8f, 1, 0.5f);
                    // Each side's point furthest out along it: the solid's own shape, near enough to check it by.
                    for (var s = 0; s < Solid.Sides; s++)
                    {
                        var d = new Vector3(Solid.Directions[s * 3], Solid.Directions[s * 3 + 1], Solid.Directions[s * 3 + 2]);
                        var centre = new Vector3((float)solid.CentreX, (float)solid.CentreY, (float)solid.CentreZ);
                        var at = centre + d * (solid.Reach[s] - Vector3.Dot(centre, d));
                        Gizmos.DrawLine(m.MultiplyPoint3x4(at), m.MultiplyPoint3x4(at * 0.97f + centre * 0.03f));
                    }
                }
                var handles = cloth.Garment.Solver.At;
                for (var n = 0; n < handles.Length / 3; n++)
                {
                    Gizmos.color = cloth.Garment.Rig.Held[n] == 1 ? Color.red : Color.yellow;
                    Gizmos.DrawSphere(new Vector3(handles[n * 3], handles[n * 3 + 1], handles[n * 3 + 2]), 0.004f * metre);
                }
            }
        }
    }
}
