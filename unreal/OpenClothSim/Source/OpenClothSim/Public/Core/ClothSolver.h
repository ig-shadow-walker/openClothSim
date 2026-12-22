#pragma once

#include "ClothArms.h"
#include "ClothRig.h"
#include "Hold.h"
#include "Matrix.h"
#include "SmoothDraw.h"
#include "Solid.h"

namespace OpenCloth
{
// How a cloth behaves: its fabric (each 0 to 1) in the scene's measure.
struct ClothFeel
{
    // Scene units in a metre.
    double Metre = 0;
    double Stiffness = 0;
    double Bending = 0;
    double Damping = 0;
    double Friction = 0;
    // 1 is normal gravity; 0 floats.
    double Gravity = 0;
    // Metres per second squared.
    double G = 0;
    // How far (scene units) any handle may swing from where the bones carry it; 0 for no limit but the cloth's own.
    double MaxDistance = 0;
};

// THE CLOTH'S MOTION: extended position-based dynamics on a garment's handles. The same code as
// `threejs/src/core/solver.ts`; keep the two the same (`conformance/` checks that they are). Several small steps
// a frame: STRETCH (neighbours keep their length, may buckle closer), BEND (pairs two apart, softly), TETHER (never further
// from the handle that holds it than the cloth between), ANCHOR (never further from where the bones carry it than a reach
// that grows down the cloth), HANDS (`ClothArms`), and SOLIDS LAST: out of the body by the side it came in by,
// the handles and the middle of every three joined ones (a lifted knee would come out between them).
// Plain arrays, no allocation while it runs.
class ClothSolver
{
public:
    static constexpr double Step = 1.0 / 240;
    static constexpr int StepsMost = 8;
    static constexpr double LongestFrame = 0.1;
    static constexpr double StretchSoft = 4e-6;
    static constexpr double StretchStiff = 0;
    static constexpr double BendSoft = 4e-4;
    static constexpr double BendStiff = 2e-6;
    static constexpr double Buckle = 0.8;
    static constexpr double Tether = 1;
    static constexpr double Free = 0.9;
    static constexpr double DragLeast = 0.6;
    static constexpr double DragMost = 9;
    static constexpr double Air = 0.15;
    static constexpr double Clear = 0.012;
    static constexpr double Grip = 0.6;
    // Cloth further out of the body than an arm by this much (metres) is not what lies under it.
    static constexpr double ArmBeyond = 0.15;
    // The most an arm moves cloth in one small step (metres): cloth it takes hold of comes under it over a frame or two, never in a jump.
    static constexpr double ArmPush = 0.01;
    // A hand may press cloth this far (metres) into a solid: a solid is a convex hull, fuller than the body in its hollows.
    static constexpr double ArmGive = 0.02;
    static constexpr double Jump = 0.75;
    static constexpr int TurnPasses = 3;

    // Where each handle is (scene space, three numbers each).
    std::vector<float> At;
    // How each handle has turned from where the body carries it: a quaternion each (x, y, z, w).
    std::vector<float> Turn;

private:
    const ClothRig& _rig;
    ClothFeel _feel;
    std::vector<Solid> _shapes;
    std::vector<float> _freedom;
    const std::vector<float>& _directions = Solid::Directions();
    int _count;
    double _metre;
    double _unit;
    std::vector<float> _prev, _speed, _baseBefore, _baseNow, _baseStepBefore, _moved;
    std::vector<uint8_t> _touched;
    const std::vector<uint8_t>& _held;
    bool _started = false;

    int _edgeCount;
    std::vector<float> _edgeRest;
    std::vector<int> _bends;
    std::vector<float> _bendRest;
    std::vector<int> _neighbourStart, _neighbourList;
    double _stretchAlpha, _bendAlpha, _drag, _grip, _fall;

    int _solidCount;
    std::vector<float> _solidsBefore, _solidsStep, _solidsStepBefore, _madeOutside, _solidScene;
    // The net's triangles, but those held all round: their middles are kept out of the solids too.
    std::vector<int> _triangles;
    int _triCount;
    std::vector<double> _middle;
    // The triangles round each handle: those of handle n are _round[_roundStart[n]] to _round[_roundStart[n + 1]].
    std::vector<int> _roundStart, _round;
    std::vector<float> _middleMadeOutside;
    // The side of each solid each triangle's middle was last outside of: tried first, as it nearly always still is.
    std::vector<uint8_t> _middleSide;
    double _scale;

    std::unique_ptr<ClothUnderArms> _arms;
    int _probes;
    std::vector<float> _armsBefore, _armsStep;
    std::vector<int> _underArms;

public:
    // `freedom`: each handle's, or empty. `arms`: the arms (`ClothArms`), for a garment they are kept out of; null for none.
    ClothSolver(const ClothRig& rig, const ClothFeel& feel, std::vector<Solid> shapes, double unit, const std::vector<float>& freedom, std::unique_ptr<ClothUnderArms> arms)
        : _rig(rig), _feel(feel), _shapes(std::move(shapes)), _freedom(std::move(freedom)), _held(rig.Held), _arms(std::move(arms))
    {
        _count = rig.Count;
        _metre = feel.Metre;
        _unit = unit;
        At.assign(_count * 3, 0);
        Turn.assign(_count * 4, 0);
        for (auto n = 0; n < _count; n++) Turn[n * 4 + 3] = 1;
        _prev.assign(_count * 3, 0);
        _speed.assign(_count * 3, 0);
        _baseBefore.assign(_count * 3, 0);
        _baseNow.assign(_count * 3, 0);
        _baseStepBefore.assign(_count * 3, 0);
        _touched.assign(_count, 0);
        _moved.assign(_count, 0);

        /* THE NET: neighbours (stretch), pairs two apart (bend), and each handle's neighbours for its turn. */
        _edgeCount = Size(rig.Edges) / 2;
        _edgeRest.assign(_edgeCount, 0);
        std::vector<std::vector<int>> linked(_count);
        for (auto e = 0; e < _edgeCount; e++)
        {
            int a = rig.Edges[e * 2], b = rig.Edges[e * 2 + 1];
            _edgeRest[e] = (float)RestOf(a, b);
            linked[a].push_back(b);
            linked[b].push_back(a);
        }
        std::unordered_set<int64_t> near;
        for (auto e = 0; e < _edgeCount; e++)
            near.insert((int64_t)Min(rig.Edges[e * 2], rig.Edges[e * 2 + 1]) * _count + Max(rig.Edges[e * 2], rig.Edges[e * 2 + 1]));
        std::vector<int> bendPairs;
        std::unordered_set<int64_t> seen;
        for (auto b = 0; b < _count; b++)
        {
            const auto& around = linked[b];
            for (auto i = 0; i < Size(around); i++)
            for (auto j = i + 1; j < Size(around); j++)
            {
                auto a = Min(around[i], around[j]);
                auto c = Max(around[i], around[j]);
                auto key = (int64_t)a * _count + c;
                if (near.count(key) || seen.count(key)) continue;
                seen.insert(key);
                bendPairs.push_back(a);
                bendPairs.push_back(c);
            }
        }
        _bends = bendPairs;
        _bendRest.assign(Size(_bends) / 2, 0);
        for (auto k = 0; k < Size(_bendRest); k++) _bendRest[k] = (float)RestOf(_bends[k * 2], _bends[k * 2 + 1]);
        _neighbourStart.assign(_count + 1, 0);
        for (auto n = 0; n < _count; n++) _neighbourStart[n + 1] = _neighbourStart[n] + Size(linked[n]);
        _neighbourList.assign(_neighbourStart[_count], 0);
        for (int n = 0, k = 0; n < _count; n++)
            for (const auto m : linked[n]) _neighbourList[k++] = m;

        _stretchAlpha = StretchSoft + (StretchStiff - StretchSoft) * Clamp01(feel.Stiffness);
        _bendAlpha = BendSoft + (BendStiff - BendSoft) * Clamp01(feel.Bending);
        _drag = DragLeast + (DragMost - DragLeast) * Clamp01(feel.Damping);
        _grip = Grip * Clamp01(feel.Friction);
        _fall = (double)feel.G * feel.Gravity * _metre;

        _solidCount = Size(_shapes);
        _solidsBefore.assign(_solidCount * 16, 0);
        _solidsStep.assign(_solidCount * 16, 0);
        _solidsStepBefore.assign(_solidCount * 16, 0);
        _madeOutside.assign(_solidCount * _count, 0);
        for (auto i = 0; i < Size(_madeOutside); i++) _madeOutside[i] = (float)Infinity;
        _solidScene.assign(_solidCount * 4, 0);
        const auto net = SmoothDraw::NetTriangles(rig);
        for (auto t = 0; t < Size(net); t += 3)
        {
            if (_held[net[t]] != 0 && _held[net[t + 1]] != 0 && _held[net[t + 2]] != 0) continue;
            _triangles.push_back(net[t]);
            _triangles.push_back(net[t + 1]);
            _triangles.push_back(net[t + 2]);
        }
        _triCount = Size(_triangles) / 3;
        _middle.assign(_triCount * 3, 0);
        _roundStart.assign(_count + 1, 0);
        _round.assign(Size(_triangles), 0);
        for (auto k = 0; k < Size(_triangles); k++) _roundStart[_triangles[k] + 1]++;
        for (auto n = 0; n < _count; n++) _roundStart[n + 1] += _roundStart[n];
        auto filled = _roundStart;
        for (auto k = 0; k < Size(_triangles); k++) _round[filled[_triangles[k]]++] = k / 3;
        _middleMadeOutside.assign(_solidCount * _triCount, (float)Infinity);
        _middleSide.assign(_solidCount * _triCount, 0);
        _scale = unit;

        _probes = _arms ? _arms->Count : 0;
        _armsBefore.assign(_probes * ClothArms::Probe, 0);
        _armsStep.assign(_probes * ClothArms::Probe, 0);
        std::vector<int> under;
        if (_arms)
            for (auto n = 0; n < _count; n++)
                if (_arms->Under[n] == 1 && _held[n] == 0) under.push_back(n);
        _underArms = under;
    }

    // How many handles move (not held).
    int FreeCount() const
    {
        auto free = 0;
        for (auto n = 0; n < _count; n++)
            if (_held[n] == 0) free++;
        return free;
    }

private:
    double RestOf(int a, int b)
    {
        const auto& r = _rig.Rest;
        auto dx = (double)r[a * 3] - r[b * 3];
        auto dy = (double)r[a * 3 + 1] - r[b * 3 + 1];
        auto dz = (double)r[a * 3 + 2] - r[b * 3 + 2];
        return Sqrt(dx * dx + dy * dy + dz * dz);
    }

    double OutsideOf(const Solid& solid, double x, double y, double z, int& which)
    {
        const auto& reach = solid.Reach;
        auto most = -Infinity;
        which = 0;
        for (auto s = 0; s < Size(reach); s++)
        {
            auto value = x * _directions[s * 3] + y * _directions[s * 3 + 1] + z * _directions[s * 3 + 2] - reach[s];
            if (value > most)
            {
                most = value;
                which = s;
            }
        }
        return most;
    }

    // The face by which the path from a to b (the solid's own space) came into it, standing `least` off it; -1 when it did not.
    int EntryFace(const Solid& solid, double ax, double ay, double az, double bx, double by, double bz, double least, bool through)
    {
        const auto& reach = solid.Reach;
        auto enter = -Infinity;
        auto leave = Infinity;
        auto inFace = -1;
        auto outFace = -1;
        for (auto f = 0; f < Size(reach); f++)
        {
            double fx = _directions[f * 3], fy = _directions[f * 3 + 1], fz = _directions[f * 3 + 2];
            auto va = ax * fx + ay * fy + az * fz - reach[f] - least;
            auto vb = bx * fx + by * fy + bz * fz - reach[f] - least;
            if (va >= 0)
            {
                if (vb >= 0) return -1;
                auto t = va / (va - vb);
                if (t > enter)
                {
                    enter = t;
                    inFace = f;
                }
            }
            else if (vb >= 0)
            {
                auto t = va / (va - vb);
                if (t < leave)
                {
                    leave = t;
                    outFace = f;
                }
            }
        }
        if (inFace < 0 || enter > leave) return -1;
        if (through)
        {
            if (outFace < 0) return -1;
            int i = inFace * 3, o = outFace * 3;
            if ((double)_directions[i] * _directions[o] + (double)_directions[i + 1] * _directions[o + 1] + (double)_directions[i + 2] * _directions[o + 2] >= 0) return -1;
        }
        return inFace;
    }

    double ScaleNow(const std::vector<float>& baseNow)
    {
        double made = 0, now = 0;
        for (auto e = 0; e < _edgeCount; e += 4)
        {
            int a = _rig.Edges[e * 2] * 3, b = _rig.Edges[e * 2 + 1] * 3;
            made += _edgeRest[e];
            now += Sqrt(Sq((double)baseNow[a] - baseNow[b]) + Sq((double)baseNow[a + 1] - baseNow[b + 1]) + Sq((double)baseNow[a + 2] - baseNow[b + 2]));
        }
        return made > 1e-12 ? now / made : _unit;
    }

    void FindMiddle(int t)
    {
        int i = _triangles[t * 3] * 3, j = _triangles[t * 3 + 1] * 3, k = _triangles[t * 3 + 2] * 3;
        _middle[t * 3] = ((double)At[i] + At[j] + At[k]) / 3;
        _middle[t * 3 + 1] = ((double)At[i + 1] + At[j + 1] + At[k + 1]) / 3;
        _middle[t * 3 + 2] = ((double)At[i + 2] + At[j + 2] + At[k + 2]) / 3;
    }

    // Handle n was moved: so were the middles round it.
    void FindMiddlesRound(int n)
    {
        for (auto r = _roundStart[n]; r < _roundStart[n + 1]; r++) FindMiddle(_round[r]);
    }

    void PushOutOfSolids(const std::vector<float>& solids, const std::vector<float>* before, double ground, bool middles)
    {
        if (middles)
        {
            for (auto t = 0; t < _triCount; t++) FindMiddle(t);
        }
        auto& at = At;
        if (before != nullptr)
        {
            for (auto n = 0; n < _count; n++)
            {
                auto i = n * 3;
                _moved[n] = (float)Sqrt(Sq((double)at[i] - _prev[i]) + Sq((double)at[i + 1] - _prev[i + 1]) + Sq((double)at[i + 2] - _prev[i + 2]));
            }
        }
        for (auto c = 0; c < _solidCount; c++)
        {
            auto m = c * 16;
            auto s = Matrix::ScaleOf(solids, m);
            if (!(s > 1e-12)) continue;
            auto sb = before != nullptr ? Matrix::ScaleOf(*before, m) : 0;
            const auto& from = before ? *before : solids;
            auto came = before != nullptr && sb > 1e-12;
            auto invBefore = came ? 1 / (sb * sb) : 0;
            const auto& shape = _shapes[c];
            double cx = shape.CentreX, cy = shape.CentreY, cz = shape.CentreZ;
            _solidScene[c * 4] = (float)(solids[m] * cx + solids[m + 4] * cy + solids[m + 8] * cz + solids[m + 12]);
            _solidScene[c * 4 + 1] = (float)(solids[m + 1] * cx + solids[m + 5] * cy + solids[m + 9] * cz + solids[m + 13]);
            _solidScene[c * 4 + 2] = (float)(solids[m + 2] * cx + solids[m + 6] * cy + solids[m + 10] * cz + solids[m + 14]);
            auto clear = Clear * _metre / s;
            auto ball = (shape.Radius + clear) * s;
            auto inv = 1 / (s * s);
            auto ofArm = _arms && _arms->Solids[c] == 1;
            for (auto n = 0; n < _count; n++)
            {
                if (_held[n] != 0 || (ofArm && _arms->Under[n] != 0)) continue;
                double px = at[n * 3], py = at[n * 3 + 1], pz = at[n * 3 + 2];
                auto dx = px - _solidScene[c * 4];
                auto dy = py - _solidScene[c * 4 + 1];
                auto dz = pz - _solidScene[c * 4 + 2];
                auto far = dx * dx + dy * dy + dz * dz;
                if (far > ball * ball)
                {
                    // Not near it now; but a handle that went clean past it this step was near it on the way.
                    if (!came || far > Sq(ball + _moved[n])) continue;
                    auto ex = px - _prev[n * 3];
                    auto ey = py - _prev[n * 3 + 1];
                    auto ez = pz - _prev[n * 3 + 2];
                    auto length = ex * ex + ey * ey + ez * ez;
                    if (length < 1e-12) continue;
                    auto t = Min(1, Max(0, -(dx * ex + dy * ey + dz * ez) / length + 1));
                    auto qx = dx - ex * (1 - t);
                    auto qy = dy - ey * (1 - t);
                    auto qz = dz - ez * (1 - t);
                    if (qx * qx + qy * qy + qz * qz > ball * ball) continue;
                }
                // Into the solid's own space: its matrix is a turn and one scale.
                auto ox = px - solids[m + 12];
                auto oy = py - solids[m + 13];
                auto oz = pz - solids[m + 14];
                auto lx = (solids[m] * ox + solids[m + 1] * oy + solids[m + 2] * oz) * inv;
                auto ly = (solids[m + 4] * ox + solids[m + 5] * oy + solids[m + 6] * oz) * inv;
                auto lz = (solids[m + 8] * ox + solids[m + 9] * oy + solids[m + 10] * oz) * inv;
                int nearestSide;
                auto value = OutsideOf(shape, lx, ly, lz, nearestSide);
                // A handle made inside the solid may stay as deep as it was made.
                auto least = Min(clear, _madeOutside[c * _count + n] - clear);
                auto face = -1;
                if (came)
                {
                    auto rx = (double)_prev[n * 3] - from[m + 12];
                    auto ry = (double)_prev[n * 3 + 1] - from[m + 13];
                    auto rz = (double)_prev[n * 3 + 2] - from[m + 14];
                    face = EntryFace(
                        shape,
                        (from[m] * rx + from[m + 1] * ry + from[m + 2] * rz) * invBefore,
                        (from[m + 4] * rx + from[m + 5] * ry + from[m + 6] * rz) * invBefore,
                        (from[m + 8] * rx + from[m + 9] * ry + from[m + 10] * rz) * invBefore,
                        lx, ly, lz, least, value >= least);
                }
                if (face < 0)
                {
                    if (value >= least) continue;
                    face = nearestSide;
                }
                auto d = face * 3;
                auto push = least - (lx * _directions[d] + ly * _directions[d + 1] + lz * _directions[d + 2] - shape.Reach[face]);
                if (!(push > 0)) continue;
                auto wx = _directions[d] * push;
                auto wy = _directions[d + 1] * push;
                auto wz = _directions[d + 2] * push;
                at[n * 3] = (float)(at[n * 3] + (solids[m] * wx + solids[m + 4] * wy + solids[m + 8] * wz));
                at[n * 3 + 1] = (float)(at[n * 3 + 1] + (solids[m + 1] * wx + solids[m + 5] * wy + solids[m + 9] * wz));
                at[n * 3 + 2] = (float)(at[n * 3 + 2] + (solids[m + 2] * wx + solids[m + 6] * wy + solids[m + 10] * wz));
                _touched[n] = 1;
                if (middles) FindMiddlesRound(n);
            }
            if (!middles) continue;
            // THE CLOTH BETWEEN: a triangle's middle found inside takes its three handles out with it.
            const auto& reach = shape.Reach;
            for (auto t = 0; t < _triCount; t++)
            {
                auto px = _middle[t * 3];
                auto py = _middle[t * 3 + 1];
                auto pz = _middle[t * 3 + 2];
                auto dx = px - _solidScene[c * 4];
                auto dy = py - _solidScene[c * 4 + 1];
                auto dz = pz - _solidScene[c * 4 + 2];
                if (dx * dx + dy * dy + dz * dz > ball * ball) continue;
                auto a = _triangles[t * 3];
                auto b = _triangles[t * 3 + 1];
                auto e = _triangles[t * 3 + 2];
                if (ofArm && (_arms->Under[a] != 0 || _arms->Under[b] != 0 || _arms->Under[e] != 0)) continue;
                auto ox = px - solids[m + 12];
                auto oy = py - solids[m + 13];
                auto oz = pz - solids[m + 14];
                auto lx = (solids[m] * ox + solids[m + 1] * oy + solids[m + 2] * oz) * inv;
                auto ly = (solids[m + 4] * ox + solids[m + 5] * oy + solids[m + 6] * oz) * inv;
                auto lz = (solids[m + 8] * ox + solids[m + 9] * oy + solids[m + 10] * oz) * inv;
                auto own = c * _triCount + t;
                auto least = Min(clear, _middleMadeOutside[own] - clear);
                auto last = _middleSide[own];
                if (lx * _directions[last * 3] + ly * _directions[last * 3 + 1] + lz * _directions[last * 3 + 2] - reach[last] >= least) continue;
                int nearestSide = 0;
                auto value = OutsideOf(shape, lx, ly, lz, nearestSide);
                auto face = nearestSide;
                if (value >= least)
                {
                    _middleSide[own] = (uint8_t)face;
                    continue;
                }
                // Only cloth lying along that side: a fold with its corners on different sides of the solid is left alone.
                auto along = true;
                for (auto q = t * 3; q < t * 3 + 3 && along; q++)
                {
                    auto n = _triangles[q] * 3;
                    auto hx = (double)at[n] - solids[m + 12];
                    auto hy = (double)at[n + 1] - solids[m + 13];
                    auto hz = (double)at[n + 2] - solids[m + 14];
                    int cornerSide = 0;
                    OutsideOf(
                        shape,
                        (solids[m] * hx + solids[m + 1] * hy + solids[m + 2] * hz) * inv,
                        (solids[m + 4] * hx + solids[m + 5] * hy + solids[m + 6] * hz) * inv,
                        (solids[m + 8] * hx + solids[m + 9] * hy + solids[m + 10] * hz) * inv,
                        cornerSide);
                    auto u = cornerSide * 3;
                    auto f = face * 3;
                    along = (double)_directions[u] * _directions[f] + (double)_directions[u + 1] * _directions[f + 1] + (double)_directions[u + 2] * _directions[f + 2] > 0.3;
                }
                if (!along) continue;
                if (came)
                {
                    auto i = a * 3;
                    auto j = b * 3;
                    auto k = e * 3;
                    auto qx = ((double)_prev[i] + _prev[j] + _prev[k]) / 3 - from[m + 12];
                    auto qy = ((double)_prev[i + 1] + _prev[j + 1] + _prev[k + 1]) / 3 - from[m + 13];
                    auto qz = ((double)_prev[i + 2] + _prev[j + 2] + _prev[k + 2]) / 3 - from[m + 14];
                    auto entry = EntryFace(
                        shape,
                        (from[m] * qx + from[m + 1] * qy + from[m + 2] * qz) * invBefore,
                        (from[m + 4] * qx + from[m + 5] * qy + from[m + 6] * qz) * invBefore,
                        (from[m + 8] * qx + from[m + 9] * qy + from[m + 10] * qz) * invBefore,
                        lx, ly, lz, least, false);
                    if (entry >= 0) face = entry;
                }
                auto d = face * 3;
                auto push = least - (lx * _directions[d] + ly * _directions[d + 1] + lz * _directions[d + 2] - reach[face]);
                auto wx = _directions[d] * push;
                auto wy = _directions[d + 1] * push;
                auto wz = _directions[d + 2] * push;
                auto x = solids[m] * wx + solids[m + 4] * wy + solids[m + 8] * wz;
                auto y = solids[m + 1] * wx + solids[m + 5] * wy + solids[m + 9] * wz;
                auto z = solids[m + 2] * wx + solids[m + 6] * wy + solids[m + 10] * wz;
                for (auto q = t * 3; q < t * 3 + 3; q++)
                {
                    auto n = _triangles[q];
                    if (_held[n] != 0) continue;
                    at[n * 3] = (float)(at[n * 3] + x);
                    at[n * 3 + 1] = (float)(at[n * 3 + 1] + y);
                    at[n * 3 + 2] = (float)(at[n * 3 + 2] + z);
                    _touched[n] = 1;
                    FindMiddlesRound(n);
                }
            }
        }
        if (std::isfinite(ground))
        {
            auto floor = ground + Clear * _metre;
            for (auto n = 0; n < _count; n++)
            {
                if (_held[n] == 0 && at[n * 3 + 1] < floor)
                {
                    at[n * 3 + 1] = (float)floor;
                    _touched[n] = 1;
                }
            }
        }
    }

    // THE ARMS: cloth near a probe is no further out of the body than the probe's inner side. The bound is a bowl round the
    // way out — lowest at the probe, rising as the square of how far to the side — so it takes hold of nothing suddenly,
    // and it is as wide as the handles are apart. No handle is moved more than `push`.
    void KeepUnderArms(double push)
    {
        auto& at = At;
        auto wide = _rig.Spacing * _scale;
        auto beyond = ArmBeyond * _metre;
        const auto& depth = _rig.Depth;
        for (auto c = 0; c < _probes; c++)
        {
            auto o = c * ClothArms::Probe;
            double px = _armsStep[o], py = _armsStep[o + 1], pz = _armsStep[o + 2];
            double dx = _armsStep[o + 3], dy = _armsStep[o + 4], dz = _armsStep[o + 5];
            auto least = _armsStep[o + 6] + Clear * _metre;
            for (auto u = 0; u < Size(_underArms); u++)
            {
                auto i = _underArms[u] * 3;
                auto vx = at[i] - px;
                auto vy = at[i + 1] - py;
                auto vz = at[i + 2] - pz;
                auto outward = vx * dx + vy * dy + vz * dz;
                auto thick = least + depth[_underArms[u]] * _scale;
                // Under the bowl's lowest point already, or so far out that it is not this arm's to press.
                if (outward <= -thick || outward > beyond) continue;
                auto aside = vx * vx + vy * vy + vz * vz - outward * outward;
                auto most = aside / (2 * Max(thick, wide)) - thick;
                if (outward <= most) continue;
                auto back = Min(push, outward - most);
                at[i] = (float)(at[i] - dx * back);
                at[i + 1] = (float)(at[i + 1] - dy * back);
                at[i + 2] = (float)(at[i + 2] - dz * back);
                _touched[_underArms[u]] = 1;
            }
        }
    }

    void Pair(int a, int b, double rest, double alpha, bool buckle, double h2)
    {
        double wa = _held[a] != 0 ? 0 : 1, wb = _held[b] != 0 ? 0 : 1;
        if (wa + wb == 0) return;
        auto& at = At;
        int ia = a * 3, ib = b * 3;
        auto dx = (double)at[ia] - at[ib];
        auto dy = (double)at[ia + 1] - at[ib + 1];
        auto dz = (double)at[ia + 2] - at[ib + 2];
        auto length = Sqrt(dx * dx + dy * dy + dz * dz);
        if (length < 1e-12) return;
        auto c = length - rest;
        if (buckle && c < 0)
        {
            c = length - rest * Buckle;
            if (c >= 0) return;
        }
        auto lambda = -c / (wa + wb + alpha / h2);
        auto k = lambda / length;
        at[ia] = (float)(at[ia] + wa * k * dx);
        at[ia + 1] = (float)(at[ia + 1] + wa * k * dy);
        at[ia + 2] = (float)(at[ia + 2] + wa * k * dz);
        at[ib] = (float)(at[ib] - wb * k * dx);
        at[ib + 1] = (float)(at[ib + 1] - wb * k * dy);
        at[ib + 2] = (float)(at[ib + 2] - wb * k * dz);
    }

    // One small step, the body moving from `fromBase` to `toBase` over it.
    void Substep(double h, const std::vector<float>& fromBase, const std::vector<float>& toBase, const std::vector<float>& solidsFrom, const std::vector<float>& solids, double ground)
    {
        auto& at = At;
        auto h2 = h * h;
        auto keepBody = Exp(-_drag * h);
        auto keepAir = Exp(-Air * h);
        for (auto n = 0; n < _count; n++)
        {
            auto i = n * 3;
            if (_held[n] != 0)
            {
                _prev[i] = at[i];
                _prev[i + 1] = at[i + 1];
                _prev[i + 2] = at[i + 2];
                at[i] = toBase[i];
                at[i + 1] = toBase[i + 1];
                at[i + 2] = toBase[i + 2];
                continue;
            }
            auto bx = ((double)toBase[i] - fromBase[i]) / h;
            auto by = ((double)toBase[i + 1] - fromBase[i + 1]) / h;
            auto bz = ((double)toBase[i + 2] - fromBase[i + 2]) / h;
            auto vx = (bx + (_speed[i] - bx) * keepBody) * keepAir;
            auto vy = (by + (_speed[i + 1] - by) * keepBody) * keepAir - _fall * h;
            auto vz = (bz + (_speed[i + 2] - bz) * keepBody) * keepAir;
            _prev[i] = at[i];
            _prev[i + 1] = at[i + 1];
            _prev[i + 2] = at[i + 2];
            at[i] = (float)(at[i] + vx * h);
            at[i + 1] = (float)(at[i + 1] + vy * h);
            at[i + 2] = (float)(at[i + 2] + vz * h);
        }

        // SOLIDS first too: the cloth's own limits then work from outside the body.
        PushOutOfSolids(solids, &solidsFrom, ground, false);

        for (auto e = 0; e < _edgeCount; e++) Pair(_rig.Edges[e * 2], _rig.Edges[e * 2 + 1], _edgeRest[e] * _scale, _stretchAlpha, true, h2);
        for (auto k = 0; k < Size(_bendRest); k++) Pair(_bends[k * 2], _bends[k * 2 + 1], _bendRest[k] * _scale, _bendAlpha, false, h2);

        // TETHER to the handle that holds it, and ANCHOR near where the bones carry it.
        auto cap = _feel.MaxDistance > 0 ? _feel.MaxDistance : Infinity;
        for (auto n = 0; n < _count; n++)
        {
            if (_held[n] != 0) continue;
            auto i = n * 3;
            auto along = _rig.Along[n] * _scale;
            auto anchor = _rig.Anchor[n];
            auto finite = !std::isinf(along) && !std::isnan(along);
            if (anchor >= 0 && finite)
            {
                auto j = anchor * 3;
                ClampWithin(at, i, at[j], at[j + 1], at[j + 2], along * Tether);
            }
            if (!_freedom.empty() && _freedom[n] < 1)
            {
                auto pull = Hold::FreedomPull(_freedom[n], h);
                at[i] = (float)(at[i] + (toBase[i] - (double)at[i]) * pull);
                at[i + 1] = (float)(at[i + 1] + (toBase[i + 1] - (double)at[i + 1]) * pull);
                at[i + 2] = (float)(at[i + 2] + (toBase[i + 2] - (double)at[i + 2]) * pull);
            }
            auto reach = Min(cap, finite ? along * Free : cap) * (!_freedom.empty() ? _freedom[n] : 1);
            if (!std::isinf(reach) && !std::isnan(reach)) ClampWithin(at, i, toBase[i], toBase[i + 1], toBase[i + 2], reach);
        }

        // THE ARMS, then the SOLIDS: cloth pressed by a hand stops at the skin, give or take a hull's hollows.
        std::fill(_touched.begin(), _touched.end(), 0);
        if (_probes > 0) KeepUnderArms(ArmPush * _metre);
        PushOutOfSolids(solids, &solidsFrom, ground, true);
        if (_probes > 0) KeepUnderArms(ArmGive * _metre);

        for (auto n = 0; n < _count; n++)
        {
            auto i = n * 3;
            _speed[i] = (float)(((double)at[i] - _prev[i]) / h);
            _speed[i + 1] = (float)(((double)at[i + 1] - _prev[i + 1]) / h);
            _speed[i + 2] = (float)(((double)at[i + 2] - _prev[i + 2]) / h);
            if (_touched[n] != 0 && _grip > 0)
            {
                auto bx = ((double)toBase[i] - fromBase[i]) / h;
                auto by = ((double)toBase[i + 1] - fromBase[i + 1]) / h;
                auto bz = ((double)toBase[i + 2] - fromBase[i + 2]) / h;
                _speed[i] = (float)(bx + (_speed[i] - bx) * (1 - _grip));
                _speed[i + 1] = (float)(by + (_speed[i + 1] - by) * (1 - _grip));
                _speed[i + 2] = (float)(bz + (_speed[i + 2] - bz) * (1 - _grip));
            }
        }
    }

    // Each handle's turn from where the bones carry it: the rotation that best takes its neighbours there to where they are.
    void TurnAll(const std::vector<float>& baseNow)
    {
        auto& at = At;
        auto& turn = Turn;
        for (auto n = 0; n < _count; n++)
        {
            auto q = n * 4;
            if (_held[n] != 0)
            {
                turn[q] = 0;
                turn[q + 1] = 0;
                turn[q + 2] = 0;
                turn[q + 3] = 1;
                continue;
            }
            double a00 = 0, a01 = 0, a02 = 0, a10 = 0, a11 = 0, a12 = 0, a20 = 0, a21 = 0, a22 = 0;
            auto i = n * 3;
            for (auto k = _neighbourStart[n]; k < _neighbourStart[n + 1]; k++)
            {
                auto j = _neighbourList[k] * 3;
                auto cx = (double)at[j] - at[i];
                auto cy = (double)at[j + 1] - at[i + 1];
                auto cz = (double)at[j + 2] - at[i + 2];
                auto bx = (double)baseNow[j] - baseNow[i];
                auto by = (double)baseNow[j + 1] - baseNow[i + 1];
                auto bz = (double)baseNow[j + 2] - baseNow[i + 2];
                a00 += cx * bx;
                a01 += cx * by;
                a02 += cx * bz;
                a10 += cy * bx;
                a11 += cy * by;
                a12 += cy * bz;
                a20 += cz * bx;
                a21 += cz * by;
                a22 += cz * bz;
            }
            double x = turn[q], y = turn[q + 1], z = turn[q + 2], w = turn[q + 3];
            for (auto pass = 0; pass < TurnPasses; pass++)
            {
                auto r00 = 1 - 2 * (y * y + z * z);
                auto r10 = 2 * (x * y + w * z);
                auto r20 = 2 * (x * z - w * y);
                auto r01 = 2 * (x * y - w * z);
                auto r11 = 1 - 2 * (x * x + z * z);
                auto r21 = 2 * (y * z + w * x);
                auto r02 = 2 * (x * z + w * y);
                auto r12 = 2 * (y * z - w * x);
                auto r22 = 1 - 2 * (x * x + y * y);
                auto ox = r10 * a20 - r20 * a10 + (r11 * a21 - r21 * a11) + (r12 * a22 - r22 * a12);
                auto oy = r20 * a00 - r00 * a20 + (r21 * a01 - r01 * a21) + (r22 * a02 - r02 * a22);
                auto oz = r00 * a10 - r10 * a00 + (r01 * a11 - r11 * a01) + (r02 * a12 - r12 * a02);
                auto dot = Abs(r00 * a00 + r10 * a10 + r20 * a20 + r01 * a01 + r11 * a11 + r21 * a21 + r02 * a02 + r12 * a12 + r22 * a22);
                auto wx = ox / (dot + 1e-20);
                auto wy = oy / (dot + 1e-20);
                auto wz = oz / (dot + 1e-20);
                auto angle = Sqrt(wx * wx + wy * wy + wz * wz);
                if (angle < 1e-7) break;
                auto half = Min(angle, Pi / 2) / 2;
                auto s = Sin(half) / angle;
                auto dx = wx * s;
                auto dy = wy * s;
                auto dz = wz * s;
                auto dw = Cos(half);
                auto nx = dw * x + dx * w + dy * z - dz * y;
                auto ny = dw * y + dy * w + dz * x - dx * z;
                auto nz = dw * z + dz * w + dx * y - dy * x;
                auto nw = dw * w - dx * x - dy * y - dz * z;
                auto size = Sqrt(nx * nx + ny * ny + nz * nz + nw * nw);
                if (size == 0) size = 1;
                x = nx / size;
                y = ny / size;
                z = nz / size;
                w = nw / size;
            }
            turn[q] = (float)x;
            turn[q + 1] = (float)y;
            turn[q + 2] = (float)z;
            turn[q + 3] = (float)w;
        }
    }

public:
    // Puts the cloth on the body, hanging and still. `ground`: -Infinity for none; `armsNow`: as `Advance`.
    void Reset(const std::vector<float>& baseNow, const std::vector<float>& solids, double ground, const std::vector<float>* armsNow = nullptr)
    {
        _scale = ScaleNow(baseNow);
        std::copy_n((baseNow).begin(), _count * 3, At.begin());
        std::copy_n((baseNow).begin(), _count * 3, _prev.begin());
        std::fill(_speed.begin(), _speed.end(), 0);
        std::copy_n((baseNow).begin(), _count * 3, _baseBefore.begin());
        std::copy_n((solids).begin(), _solidCount * 16, _solidsBefore.begin());
        for (auto n = 0; n < _count; n++)
        {
            Turn[n * 4] = 0;
            Turn[n * 4 + 1] = 0;
            Turn[n * 4 + 2] = 0;
            Turn[n * 4 + 3] = 1;
        }
        auto withArms = armsNow != nullptr && _probes > 0;
        if (withArms)
        {
            std::copy_n(armsNow->begin(), Size(_armsBefore), _armsBefore.begin());
            std::copy_n(armsNow->begin(), Size(_armsStep), _armsStep.begin());
            KeepUnderArms(Infinity);
        }
        PushOutOfSolids(solids, nullptr, ground, true);
        if (withArms)
        {
            KeepUnderArms(ArmGive * _metre);
            // Where it is put is where it starts: no speed from being put there.
            std::copy_n((At).begin(), _count * 3, _prev.begin());
        }
        _started = true;
    }

    // Advances the cloth `dt` seconds to a new pose. `baseNow`: where the bones carry each
    // handle now; `solids`: each solid's own-space-to-scene matrix now (16 numbers each, column-major);
    // `ground`: how high the ground is (-Infinity for none); `armsNow`: the arms' probes now
    // (`ClothArms::Read`), nullptr where the cloth was made without them.
    void Advance(double dt, const std::vector<float>& baseNow, const std::vector<float>& solids, double ground, const std::vector<float>* armsNow = nullptr)
    {
        if (!_started)
        {
            Reset(baseNow, solids, ground, armsNow);
            return;
        }
        if (!(dt > 0)) return;
        double jumped = 0;
        for (auto i = 0; i < _count * 3; i += 3)
            jumped = Max(jumped, Sq((double)baseNow[i] - _baseBefore[i]) + Sq((double)baseNow[i + 1] - _baseBefore[i + 1]) + Sq((double)baseNow[i + 2] - _baseBefore[i + 2]));
        if (Sqrt(jumped) > Jump * _metre)
        {
            Reset(baseNow, solids, ground, armsNow);
            return;
        }
        _scale = ScaleNow(baseNow);
        auto span = Min(dt, LongestFrame);
        auto steps = Min(StepsMost, Max(1, (int)Ceiling(span / Step - 1e-6)));
        auto h = span / steps;
        for (auto k = 1; k <= steps; k++)
        {
            auto t = (double)k / steps;
            std::copy_n((_baseNow).begin(), _count * 3, _baseStepBefore.begin());
            for (auto i = 0; i < _count * 3; i++) _baseNow[i] = (float)(_baseBefore[i] + (baseNow[i] - (double)_baseBefore[i]) * t);
            if (k == 1) std::copy_n((_baseBefore).begin(), _count * 3, _baseStepBefore.begin());
            std::copy_n((k == 1 ? _solidsBefore : _solidsStep).begin(), _solidCount * 16, _solidsStepBefore.begin());
            for (auto i = 0; i < _solidCount * 16; i++) _solidsStep[i] = (float)(_solidsBefore[i] + (solids[i] - (double)_solidsBefore[i]) * t);
            if (armsNow != nullptr)
                for (auto i = 0; i < Size(_armsStep); i++) _armsStep[i] = (float)(_armsBefore[i] + ((*armsNow)[i] - (double)_armsBefore[i]) * t);
            Substep(h, _baseStepBefore, _baseNow, _solidsStepBefore, _solidsStep, ground);
        }
        std::copy_n((baseNow).begin(), _count * 3, _baseBefore.begin());
        std::copy_n((solids).begin(), _solidCount * 16, _solidsBefore.begin());
        if (armsNow != nullptr) std::copy_n(armsNow->begin(), Size(_armsBefore), _armsBefore.begin());
        TurnAll(baseNow);
    }

    // Tells the solver where each handle was FITTED against solid `solid`: the handles in its own space, as the garment was made.
    void Fit(int solid, const std::vector<float>& places)
    {
        if (solid < 0 || solid >= _solidCount) return;
        int ignored = 0;
        const auto& shape = _shapes[solid];
        for (auto n = 0; n < _count; n++) _madeOutside[solid * _count + n] = (float)OutsideOf(shape, places[n * 3], places[n * 3 + 1], places[n * 3 + 2], ignored);
        for (auto t = 0; t < _triCount; t++)
        {
            int i = _triangles[t * 3] * 3, j = _triangles[t * 3 + 1] * 3, k = _triangles[t * 3 + 2] * 3;
            _middleMadeOutside[solid * _triCount + t] = (float)OutsideOf(
                shape,
                ((double)places[i] + places[j] + places[k]) / 3,
                ((double)places[i + 1] + places[j + 1] + places[k + 1]) / 3,
                ((double)places[i + 2] + places[j + 2] + places[k + 2]) / 3,
                ignored);
        }
    }

private:
    static double Clamp01(double value) { return std::isnan(value) || std::isinf(value) ? 0 : Min(1, Max(0, value)); }



    static void ClampWithin(std::vector<float>& at, int i, double x, double y, double z, double most)
    {
        auto dx = at[i] - x;
        auto dy = at[i + 1] - y;
        auto dz = at[i + 2] - z;
        auto length = Sqrt(dx * dx + dy * dy + dz * dz);
        if (length <= most || length < 1e-12) return;
        auto k = most / length;
        at[i] = (float)(x + dx * k);
        at[i + 1] = (float)(y + dy * k);
        at[i + 2] = (float)(z + dz * k);
    }
};
}
