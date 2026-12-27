using System.Collections.Generic;
using System.Linq;
using NUnit.Framework;
using OpenClothSim.Core;
using UnityEngine;

namespace OpenClothSim.Tests
{
    /// <summary>A small person made of tubes, in a skirt carried by the hips alone.</summary>
    public sealed class OpenClothTests
    {
        const int Around = 24;
        GameObject _root;
        Transform _hips, _spine, _thighL, _thighR, _shinL, _shinR;
        SkinnedMeshRenderer _body, _skirt;
        OpenCloth _cloth;

        Transform Bone(string name, Transform parent, Vector3 at)
        {
            var bone = new GameObject(name).transform;
            bone.SetParent(parent, false);
            bone.position = at;
            return bone;
        }

        /// <summary>Tubes down the y axis: each has where its axis is, its rings' heights and radii, and the bone that carries it.</summary>
        SkinnedMeshRenderer Tubes(string name, params (Vector2 axis, float[] heights, float[] radii, Transform bone)[] tubes)
        {
            var bones = tubes.Select(tube => tube.bone).Distinct().ToArray();
            var points = new List<Vector3>();
            var weights = new List<BoneWeight>();
            var triangles = new List<int>();
            foreach (var (axis, heights, radii, bone) in tubes)
            {
                var first = points.Count;
                for (var ring = 0; ring < heights.Length; ring++)
                for (var a = 0; a < Around; a++)
                {
                    var angle = a * Mathf.PI * 2 / Around;
                    points.Add(new Vector3(axis.x + Mathf.Cos(angle) * radii[ring], heights[ring], axis.y + Mathf.Sin(angle) * radii[ring]));
                    weights.Add(new BoneWeight { boneIndex0 = System.Array.IndexOf(bones, bone), weight0 = 1 });
                    if (ring == 0) continue;
                    int here = first + ring * Around + a, next = first + ring * Around + (a + 1) % Around;
                    triangles.AddRange(new[] { here - Around, here, next - Around, here, next, next - Around });
                }
            }
            var mesh = new Mesh { name = name, vertices = points.ToArray(), triangles = triangles.ToArray(), boneWeights = weights.ToArray() };
            mesh.bindposes = bones.Select(bone => bone.worldToLocalMatrix).ToArray();
            mesh.RecalculateNormals();
            var renderer = new GameObject(name).AddComponent<SkinnedMeshRenderer>();
            renderer.transform.SetParent(_root.transform, false);
            renderer.sharedMesh = mesh;
            renderer.bones = bones;
            renderer.rootBone = _hips;
            return renderer;
        }

        static float[] Between(float from, float to, int count) => Enumerable.Range(0, count).Select(i => Mathf.Lerp(from, to, i / (count - 1f))).ToArray();

        [SetUp]
        public void Make()
        {
            _root = new GameObject("Person");
            _root.SetActive(false);
            _hips = Bone("Hips", _root.transform, new Vector3(0, 1, 0));
            _spine = Bone("Spine", _hips, new Vector3(0, 1.15f, 0));
            _thighL = Bone("LeftUpLeg", _hips, new Vector3(-0.09f, 0.95f, 0));
            _shinL = Bone("LeftLeg", _thighL, new Vector3(-0.09f, 0.52f, 0));
            _thighR = Bone("RightUpLeg", _hips, new Vector3(0.09f, 0.95f, 0));
            _shinR = Bone("RightLeg", _thighR, new Vector3(0.09f, 0.52f, 0));
            _body = Tubes("Body",
                (Vector2.zero, Between(0.93f, 1.12f, 6), Between(0.15f, 0.14f, 6), _hips),
                (Vector2.zero, Between(1.12f, 1.45f, 8), Between(0.13f, 0.15f, 8), _spine),
                (new Vector2(-0.09f, 0), Between(0.52f, 0.95f, 12), Between(0.055f, 0.08f, 12), _thighL),
                (new Vector2(-0.09f, 0), Between(0.08f, 0.52f, 12), Between(0.04f, 0.055f, 12), _shinL),
                (new Vector2(0.09f, 0), Between(0.52f, 0.95f, 12), Between(0.055f, 0.08f, 12), _thighR),
                (new Vector2(0.09f, 0), Between(0.08f, 0.52f, 12), Between(0.04f, 0.055f, 12), _shinR));
            _skirt = Tubes("Skirt", (Vector2.zero, Between(0.45f, 1.1f, 26), Between(0.3f, 0.165f, 26), _hips));
            _cloth = _root.AddComponent<OpenCloth>();
            _cloth.garments.Add(new OpenCloth.GarmentSettings { renderer = _skirt });
        }

        [TearDown]
        public void Remove()
        {
            _cloth.enabled = false;
            Object.DestroyImmediate(_root);
        }

        /// <summary>OnEnable does not run for a plain component in edit mode, so the tests make the cloth themselves.</summary>
        OpenCloth.Running Start()
        {
            _root.SetActive(true);
            _cloth.Rebuild();
            return _cloth.Cloths.Single();
        }

        /// <summary>How deep the deepest drawn point is inside a leg's tube, in metres.</summary>
        float Deepest(OpenCloth.Running cloth)
        {
            float worst = 0;
            foreach (var local in cloth.Mesh.vertices)
            {
                var p = cloth.Drawn.transform.TransformPoint(local);
                foreach (var (bone, length, top, bottom) in new[] { (_thighL, 0.43f, 0.08f, 0.055f), (_thighR, 0.43f, 0.08f, 0.055f), (_shinL, 0.44f, 0.055f, 0.04f), (_shinR, 0.44f, 0.055f, 0.04f) })
                {
                    var q = bone.InverseTransformPoint(p);
                    if (q.y > 0 || q.y < -length) continue;
                    worst = Mathf.Max(worst, Mathf.Lerp(top, bottom, -q.y / length) - new Vector2(q.x, q.z).magnitude);
                }
            }
            return worst;
        }

        [Test]
        public void HangsStillAtRest()
        {
            var cloth = Start();
            Assert.That(_skirt.forceRenderingOff, Is.True, "the garment's own renderer is hidden");
            for (var frame = 0; frame < 120; frame++) _cloth.Step(1f / 60);
            var before = cloth.Mesh.vertices;
            _cloth.Step(1f / 60);
            var moved = cloth.Mesh.vertices.Zip(before, Vector3.Distance).Max();
            Assert.That(moved, Is.LessThan(0.002f));
            Assert.That(Deepest(cloth), Is.LessThan(0.005f));
            Assert.That(cloth.Mesh.normals.Zip(cloth.Mesh.vertices, (n, p) => Vector3.Dot(n, new Vector3(p.x, 0, p.z).normalized)).Average(), Is.GreaterThan(0.85f), "normals face out");
        }

        [Test]
        public void ALiftedKneeCarriesTheSkirt()
        {
            var cloth = Start();
            float worst = 0, front = 0;
            for (var frame = 0; frame < 120; frame++)
            {
                var lift = Mathf.Sin(Mathf.Min(1, frame / 40f) * Mathf.PI / 2) * 75;
                // Forward is +z in Unity.
                _thighL.localRotation = Quaternion.Euler(-lift, 0, 0);
                _shinL.localRotation = Quaternion.Euler(lift, 0, 0);
                _cloth.Step(1f / 60);
                worst = Mathf.Max(worst, Deepest(cloth));
                front = cloth.Mesh.vertices.Max(p => p.z);
            }
            Assert.That(worst, Is.LessThan(0.03f), "the leg does not go through");
            Assert.That(front, Is.GreaterThan(0.42f), "the skirt is lifted by the knee");
        }

        [Test]
        public void WorksForAScaledTurnedAndMovedCharacter()
        {
            _root.transform.SetPositionAndRotation(new Vector3(40, 3, -20), Quaternion.Euler(0, 130, 0));
            _root.transform.localScale = Vector3.one * 2;
            _cloth.metre = 2;
            var cloth = Start();
            for (var frame = 0; frame < 60; frame++) _cloth.Step(1f / 60);
            var off = cloth.Mesh.vertices.Zip(_skirt.sharedMesh.vertices, Vector3.Distance).Max();
            Assert.That(off, Is.LessThan(0.12f), "still on the body");
            Assert.That(cloth.Mesh.vertices.All(p => !float.IsNaN(p.x)), Is.True);
        }

        [TestCase(true)]
        [TestCase(false)]
        public void ColliderOfYourOwnPushesTheCloth(bool isUsed)
        {
            // Clear of the skirt as it is made, then swung into its front by the leg.
            var ball = new GameObject("Ball").AddComponent<SphereCollider>();
            ball.transform.SetParent(_thighR, false);
            ball.transform.position = new Vector3(0.09f, 0.75f, 0.42f);
            ball.radius = 0.1f;
            if (isUsed) _cloth.extraColliders.Add(ball);
            var cloth = Start();
            for (var frame = 0; frame < 90; frame++)
            {
                _thighR.localRotation = Quaternion.Euler(Mathf.Min(1, frame / 60f) * 30, 0, 0);
                _cloth.Step(1f / 60);
            }
            var deepest = cloth.Mesh.vertices.Max(p => 0.1f - Vector3.Distance(p, ball.transform.position));
            if (isUsed) Assert.That(deepest, Is.LessThan(0.02f));
            else Assert.That(deepest, Is.GreaterThan(0.05f), "without it, the skirt goes through the ball");
        }

        /// <summary>How far the furthest drawn point is outside a garment worn over it, by the plane at that one's nearest point. Below its hem (its first ring) nothing covers it.</summary>
        static float Outside(OpenCloth.Running inner, OpenCloth.Running outer)
        {
            var points = outer.Mesh.vertices;
            var normals = outer.Mesh.normals;
            float worst = 0;
            foreach (var p in inner.Mesh.vertices)
            {
                var nearest = 0;
                for (var i = 1; i < points.Length; i++)
                    if ((points[i] - p).sqrMagnitude < (points[nearest] - p).sqrMagnitude) nearest = i;
                if (nearest >= Around && (points[nearest] - p).magnitude < 0.05f) worst = Mathf.Max(worst, Vector3.Dot(p - points[nearest], normals[nearest]));
            }
            return worst;
        }

        [TestCase(OpenCloth.SkinContact.Full)]
        [TestCase(OpenCloth.SkinContact.Light)]
        [TestCase(OpenCloth.SkinContact.Off)]
        public void StaysUnderABelt(OpenCloth.SkinContact skin)
        {
            const float belt = 0.2f;
            Tubes("Belt", (Vector2.zero, Between(0.97f, 1.03f, 5), new[] { belt, belt, belt, belt, belt }, _hips));
            _cloth.skin = skin;
            var cloth = Start();
            Assert.That(cloth.Garment.Ties.Count, Is.EqualTo(skin == OpenCloth.SkinContact.Off ? 0 : 2), "tied to the belt and to the skin");
            float through = 0;
            for (var frame = 0; frame < 120; frame++)
            {
                _hips.localPosition = new Vector3(Mathf.Sin(frame * 0.2f) * 0.15f, 1, 0);
                _thighL.localRotation = Quaternion.Euler(-Mathf.Sin(Mathf.Min(1, frame / 40f) * Mathf.PI / 2) * 50, 0, 0);
                _cloth.Step(1f / 60);
                foreach (var point in cloth.Mesh.vertices)
                {
                    var p = _hips.InverseTransformPoint(point);
                    if (Mathf.Abs(p.y) < 0.03f) through = Mathf.Max(through, new Vector2(p.x, p.z).magnitude - belt);
                }
            }
            if (skin == OpenCloth.SkinContact.Off) Assert.That(through, Is.GreaterThan(0.015f), "without it, the skirt swings through the belt");
            else Assert.That(through, Is.LessThan(0.002f));
        }

        [Test]
        public void AGarmentOverAnotherIsMadeAfterItAndStaysOutsideIt()
        {
            var coat = Tubes("Coat", (Vector2.zero, Between(0.5f, 1.12f, 26), Between(0.31f, 0.18f, 26), _hips));
            // Listed first, and still made after what it is worn over.
            _cloth.garments.Insert(0, new OpenCloth.GarmentSettings { renderer = coat, over = { _skirt } });
            _root.SetActive(true);
            _cloth.Rebuild();
            Assert.That(_cloth.Cloths.Select(cloth => cloth.Source), Is.EqualTo(new[] { _skirt, coat }));
            float worst = 0;
            for (var frame = 0; frame < 120; frame++)
            {
                _thighL.localRotation = Quaternion.Euler(-Mathf.Sin(Mathf.Min(1, frame / 40f) * Mathf.PI / 2) * 60, 0, 0);
                _cloth.Step(1f / 60);
                if (frame % 4 == 0) worst = Mathf.Max(worst, Outside(_cloth.Cloths[0], _cloth.Cloths[1]));
            }
            Assert.That(worst, Is.LessThan(0.003f));
        }

        [Test]
        public void HeldAllOverStaysASkinnedMesh()
        {
            _cloth.garments[0].hold = HoldRegion.Hips;
            _root.SetActive(true);
            _cloth.Rebuild();
            Assert.That(_cloth.Cloths, Is.Empty);
            Assert.That(_skirt.forceRenderingOff, Is.False);
        }

        [Test]
        public void PaintedPointsAreHeld()
        {
            // Upper half painted held, the rest not painted.
            _skirt.sharedMesh.colors = _skirt.sharedMesh.vertices.Select(p => p.y > 0.8f ? new Color(0, 0, 0, 1) : Color.white).ToArray();
            _cloth.garments[0].painted = OpenCloth.FreedomSource.VertexColorRed;
            var cloth = Start();
            var rig = cloth.Garment.Rig;
            for (var n = 0; n < rig.Count; n++)
                if (rig.Rest[n * 3 + 1] > 0.85f) Assert.That(rig.Held[n], Is.EqualTo(1));
            Assert.That(rig.Held.Count(held => held == 0), Is.GreaterThan(20));
        }

        [Test]
        public void TurningItOffPutsTheGarmentBack()
        {
            var cloth = Start();
            var drawn = cloth.Drawn;
            _cloth.enabled = false;
            _cloth.Rebuild();
            Assert.That(_skirt.forceRenderingOff, Is.False);
            Assert.That(drawn == null, Is.True);
        }
    }
}
