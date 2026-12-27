#pragma once

#include "ClothRig.h"
#include "Surface.h"

namespace OpenCloth
{
// DRAWING A GARMENT FROM ITS HANDLES. Each point is tied to the TRIANGLES of handles under it (where in the triangle it lies
// and how far off it) and put back there each frame. Skinned to its nearest handles instead, cloth creases wherever two
// neighbours' guessed turns differ, and the handles show as dents. A point takes up to three triangles, blended by how near;
// one with no triangle near follows its handles' own turns. The same code as `threejs/src/core/draw.ts`; keep the two
// the same.
class SmoothDraw
{
public:
    static constexpr int Triangles = 3;
    // A triangle with a corner sharper than this (degrees) is not used: it turns too much.
    static constexpr double Sharpest = 18;
    // A triangle is near a point within this many spacings of its edge.
    static constexpr double NearWithin = 0.75;

    // The drawn points and normals in the scene, written by `Update`.
    std::shared_ptr<DrawnCloth> Scene = std::make_shared<DrawnCloth>();

private:
    const ClothRig& _rig;
    const std::vector<float>& _points;
    const std::vector<float>& _normals;
    std::vector<int> _triangles;
    int _triCount;
    std::vector<double> _restFrame;
    std::vector<int> _slots;
    std::vector<float> _across, _shares;
    std::vector<double> _corner, _sides, _lift, _turn;
    double _frame[10] = {};

    struct Placed
    {
        int Triangle;
        double U, V, Off, Score;
    };

public:
    // `normals`: empty for none. Null when the net has no triangle (a strap, a cord).
    static std::unique_ptr<SmoothDraw> Create(const ClothRig& rig, const std::vector<float>& points, const std::vector<float>& normals)
    {
        auto triangles = NetTriangles(rig);
        return triangles.empty() ? nullptr : std::unique_ptr<SmoothDraw>(new SmoothDraw(rig, points, normals, std::move(triangles)));
    }

private:
    SmoothDraw(const ClothRig& rig, const std::vector<float>& points, const std::vector<float>& normals, std::vector<int> made)
        : _rig(rig), _points(points), _normals(normals), _triangles(std::move(made))
    {
        const auto& triangles = _triangles;
        _triCount = Size(triangles) / 3;
        auto total = Size(points) / 3;
        const auto& r = rig.Rest;

        /* EACH TRIANGLE AT REST: its frame and its size. */
        _restFrame.assign(_triCount * 9, 0);
        std::vector<double> restSize(_triCount);
        std::vector<std::vector<int>> byHandle(rig.Count);
        for (auto t = 0; t < _triCount; t++)
        {
            int a = triangles[t * 3], b = triangles[t * 3 + 1], c = triangles[t * 3 + 2];
            FrameOf(r[a * 3], r[a * 3 + 1], r[a * 3 + 2], r[b * 3], r[b * 3 + 1], r[b * 3 + 2], r[c * 3], r[c * 3 + 1], r[c * 3 + 2], _frame);
            for (auto k = 0; k < 9; k++) _restFrame[t * 9 + k] = _frame[k];
            restSize[t] = _frame[9];
            byHandle[a].push_back(t);
            byHandle[b].push_back(t);
            byHandle[c].push_back(t);
        }

        /* EACH POINT ON ITS TRIANGLES: where in each, how far off it, and its share. */
        _slots.assign(total * Triangles, 0);
        for (auto i = 0; i < Size(_slots); i++) _slots[i] = -1;
        _across.assign(total * Triangles * 3, 0);
        _shares.assign(total * Triangles, 0);
        auto near = NearWithin * rig.Spacing;
        // Scores this close are the same one, but for rounding.
        auto alike = 1e-6 * rig.Spacing;
        std::unordered_set<int> seen;
        std::vector<Placed> best;
        std::vector<int> handles;
        for (auto i = 0; i < total; i++)
        {
            seen.clear();
            best.clear();
            handles.clear();
            handles.push_back(rig.Own[i]);
            for (auto k = i * 4; k < i * 4 + 4; k++)
                if (rig.Weights[k] > 0) handles.push_back(rig.NearHandles[k]);
            for (const auto h : handles)
            for (const auto t : byHandle[h])
            {
                if (!seen.insert(t).second) continue;
                double u, v, off, outside;
                if (!PlaceOn(points[i * 3], points[i * 3 + 1], points[i * 3 + 2], r, triangles[t * 3], triangles[t * 3 + 1], triangles[t * 3 + 2], u, v, off, outside)) continue;
                if (outside > near) continue;
                auto score = outside + Abs(off) * 0.35;
                // Kept in order, best first; of two alike (a point that is a triangle's corner touches many), the one found first.
                auto at = Size(best);
                while (at > 0 && best[at - 1].Score > score + alike) at--;
                best.insert(best.begin() + at, { t, u, v, off, score });
            }
            if (Size(best) == 0) continue;
            double sum = 0;
            auto kept = Min(Triangles, Size(best));
            for (auto k = 0; k < kept; k++)
            {
                auto slot = i * Triangles + k;
                auto d = best[k].Score + 0.25 * rig.Spacing;
                auto share = 1 / (d * d);
                _slots[slot] = best[k].Triangle;
                _across[slot * 3] = (float)best[k].U;
                _across[slot * 3 + 1] = (float)best[k].V;
                _across[slot * 3 + 2] = (float)(best[k].Off / restSize[best[k].Triangle]);
                _shares[slot] = (float)share;
                sum += share;
            }
            for (auto k = 0; k < kept; k++) _shares[i * Triangles + k] = (float)(_shares[i * Triangles + k] / sum);
        }

        _corner.assign(_triCount * 3, 0);
        _sides.assign(_triCount * 6, 0);
        _lift.assign(_triCount * 3, 0);
        _turn.assign(_triCount * 9, 0);
        Scene->At.assign(total * 3, 0);
        if (!normals.empty()) Scene->Normal.assign(total * 3, 0);
    }

public:
    // Triangles of the net: three handles each joined to the other two, well shaped.
    static std::vector<int> NetTriangles(const ClothRig& rig)
    {
        std::vector<std::vector<int>> linked(rig.Count);
        std::unordered_set<int64_t> isLinked;
        for (auto e = 0; e < Size(rig.Edges); e += 2)
        {
            int a = rig.Edges[e], b = rig.Edges[e + 1];
            linked[a].push_back(b);
            linked[b].push_back(a);
            isLinked.insert((int64_t)a * rig.Count + b);
            isLinked.insert((int64_t)b * rig.Count + a);
        }
        const auto& r = rig.Rest;
        auto cosSharpest = Cos(Sharpest * Pi / 180);
        const auto Corner = [&](int a, int b, int c) -> double
        {
            double ux = (double)r[b * 3] - r[a * 3], uy = (double)r[b * 3 + 1] - r[a * 3 + 1], uz = (double)r[b * 3 + 2] - r[a * 3 + 2];
            double vx = (double)r[c * 3] - r[a * 3], vy = (double)r[c * 3 + 1] - r[a * 3 + 1], vz = (double)r[c * 3 + 2] - r[a * 3 + 2];
            auto lu = Sqrt(ux * ux + uy * uy + uz * uz);
            auto lv = Sqrt(vx * vx + vy * vy + vz * vz);
            return lu > 1e-12 && lv > 1e-12 ? (ux * vx + uy * vy + uz * vz) / (lu * lv) : 1;
        };
        std::vector<int> to;
        for (auto a = 0; a < rig.Count; a++)
        for (const auto b : linked[a])
        {
            if (b <= a) continue;
            for (const auto c : linked[b])
            {
                if (c <= b || !isLinked.count((int64_t)a * rig.Count + c)) continue;
                if (Corner(a, b, c) > cosSharpest || Corner(b, c, a) > cosSharpest || Corner(c, a, b) > cosSharpest) continue;
                to.push_back(a);
                to.push_back(b);
                to.push_back(c);
            }
        }
        return to;
    }

private:
public:
    // Writes every point of `Scene`. `at`: each handle now. `handles`: each handle's rest-to-scene matrix.
    void Update(const std::vector<float>& at, const std::vector<float>& handles)
    {
        auto* frame = _frame;
        for (auto t = 0; t < _triCount; t++)
        {
            int a = _triangles[t * 3] * 3, b = _triangles[t * 3 + 1] * 3, c = _triangles[t * 3 + 2] * 3;
            double ax = at[a], ay = at[a + 1], az = at[a + 2];
            double bx = at[b], by = at[b + 1], bz = at[b + 2];
            double cx = at[c], cy = at[c + 1], cz = at[c + 2];
            _corner[t * 3] = ax;
            _corner[t * 3 + 1] = ay;
            _corner[t * 3 + 2] = az;
            _sides[t * 6] = bx - ax;
            _sides[t * 6 + 1] = by - ay;
            _sides[t * 6 + 2] = bz - az;
            _sides[t * 6 + 3] = cx - ax;
            _sides[t * 6 + 4] = cy - ay;
            _sides[t * 6 + 5] = cz - az;
            FrameOf(ax, ay, az, bx, by, bz, cx, cy, cz, frame);
            _lift[t * 3] = frame[6] * frame[9];
            _lift[t * 3 + 1] = frame[7] * frame[9];
            _lift[t * 3 + 2] = frame[8] * frame[9];
            if (Scene->Normal.empty()) continue;
            auto q = t * 9;
            for (auto row = 0; row < 3; row++)
            for (auto col = 0; col < 3; col++)
                _turn[q + col * 3 + row] = frame[row] * _restFrame[q + col] + frame[3 + row] * _restFrame[q + 3 + col] + frame[6 + row] * _restFrame[q + 6 + col];
        }
        auto total = Size(_points) / 3;
        for (auto i = 0; i < total; i++)
        {
            double x = 0, y = 0, z = 0, nx = 0, ny = 0, nz = 0, rx = 0, ry = 0, rz = 0;
            if (!_normals.empty())
            {
                rx = _normals[i * 3];
                ry = _normals[i * 3 + 1];
                rz = _normals[i * 3 + 2];
            }
            if (_slots[i * Triangles] < 0)
            {
                double sx = _points[i * 3], sy = _points[i * 3 + 1], sz = _points[i * 3 + 2];
                for (auto k = i * 4; k < i * 4 + 4; k++)
                {
                    double w = _rig.Weights[k];
                    if (w <= 0) continue;
                    auto o = _rig.NearHandles[k] * 16;
                    x += w * (handles[o] * sx + handles[o + 4] * sy + handles[o + 8] * sz + handles[o + 12]);
                    y += w * (handles[o + 1] * sx + handles[o + 5] * sy + handles[o + 9] * sz + handles[o + 13]);
                    z += w * (handles[o + 2] * sx + handles[o + 6] * sy + handles[o + 10] * sz + handles[o + 14]);
                    nx += w * (handles[o] * rx + handles[o + 4] * ry + handles[o + 8] * rz);
                    ny += w * (handles[o + 1] * rx + handles[o + 5] * ry + handles[o + 9] * rz);
                    nz += w * (handles[o + 2] * rx + handles[o + 6] * ry + handles[o + 10] * rz);
                }
            }
            else
            {
                for (auto slot = i * Triangles; slot < i * Triangles + Triangles; slot++)
                {
                    auto t = _slots[slot];
                    if (t < 0) break;
                    double w = _shares[slot], u = _across[slot * 3], v = _across[slot * 3 + 1], off = _across[slot * 3 + 2];
                    x += w * (_corner[t * 3] + u * _sides[t * 6] + v * _sides[t * 6 + 3] + off * _lift[t * 3]);
                    y += w * (_corner[t * 3 + 1] + u * _sides[t * 6 + 1] + v * _sides[t * 6 + 4] + off * _lift[t * 3 + 1]);
                    z += w * (_corner[t * 3 + 2] + u * _sides[t * 6 + 2] + v * _sides[t * 6 + 5] + off * _lift[t * 3 + 2]);
                    if (Scene->Normal.empty()) continue;
                    auto q = t * 9;
                    nx += w * (_turn[q] * rx + _turn[q + 3] * ry + _turn[q + 6] * rz);
                    ny += w * (_turn[q + 1] * rx + _turn[q + 4] * ry + _turn[q + 7] * rz);
                    nz += w * (_turn[q + 2] * rx + _turn[q + 5] * ry + _turn[q + 8] * rz);
                }
            }
            Scene->At[i * 3] = (float)x;
            Scene->At[i * 3 + 1] = (float)y;
            Scene->At[i * 3 + 2] = (float)z;
            if (Scene->Normal.empty()) continue;
            Scene->Normal[i * 3] = (float)nx;
            Scene->Normal[i * 3 + 1] = (float)ny;
            Scene->Normal[i * 3 + 2] = (float)nz;
        }
    }

    // Points and normals taken from the scene into another space: `e` is the matrix there.
    static void CarryInto(const std::vector<double>& e, const DrawnCloth& scene, std::vector<float>& position, std::vector<float>& normal)
    {
        for (auto i = 0; i < Size(position); i += 3)
        {
            double x = scene.At[i], y = scene.At[i + 1], z = scene.At[i + 2];
            position[i] = (float)(e[0] * x + e[4] * y + e[8] * z + e[12]);
            position[i + 1] = (float)(e[1] * x + e[5] * y + e[9] * z + e[13]);
            position[i + 2] = (float)(e[2] * x + e[6] * y + e[10] * z + e[14]);
            if (normal.empty()) continue;
            double nx = scene.Normal[i], ny = scene.Normal[i + 1], nz = scene.Normal[i + 2];
            auto ox = e[0] * nx + e[4] * ny + e[8] * nz;
            auto oy = e[1] * nx + e[5] * ny + e[9] * nz;
            auto oz = e[2] * nx + e[6] * ny + e[10] * nz;
            auto size = Sqrt(ox * ox + oy * oy + oz * oz);
            if (size == 0) size = 1;
            normal[i] = (float)(ox / size);
            normal[i + 1] = (float)(oy / size);
            normal[i + 2] = (float)(oz / size);
        }
    }

private:
    // A triangle's frame (first side, across, normal: three columns), and as a tenth number its size, the root of twice its area.
    static void FrameOf(double ax, double ay, double az, double bx, double by, double bz, double cx, double cy, double cz, double* to)
    {
        double ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
        auto nx = uy * vz - uz * vy;
        auto ny = uz * vx - ux * vz;
        auto nz = ux * vy - uy * vx;
        auto twice = Sqrt(nx * nx + ny * ny + nz * nz);
        if (twice < 1e-20)
        {
            for (auto k = 0; k < 10; k++) to[k] = 0;
            to[0] = to[4] = to[8] = 1;
            return;
        }
        nx /= twice;
        ny /= twice;
        nz /= twice;
        auto lu = Sqrt(ux * ux + uy * uy + uz * uz);
        double tx = ux / lu, ty = uy / lu, tz = uz / lu;
        to[0] = tx;
        to[1] = ty;
        to[2] = tz;
        to[3] = ny * tz - nz * ty;
        to[4] = nz * tx - nx * tz;
        to[5] = nx * ty - ny * tx;
        to[6] = nx;
        to[7] = ny;
        to[8] = nz;
        to[9] = Sqrt(twice);
    }

    // Where a point lies on triangle a b c: two coordinates along its sides from a, how far off its face, how far outside its edge. False for a triangle with no area.
    static bool PlaceOn(double x, double y, double z, const std::vector<float>& rest, int a, int b, int c, double& u, double& v, double& off, double& outside)
    {
        u = v = off = outside = 0;
        double ax = rest[a * 3], ay = rest[a * 3 + 1], az = rest[a * 3 + 2];
        double ux = rest[b * 3] - ax, uy = rest[b * 3 + 1] - ay, uz = rest[b * 3 + 2] - az;
        double vx = rest[c * 3] - ax, vy = rest[c * 3 + 1] - ay, vz = rest[c * 3 + 2] - az;
        auto nx = uy * vz - uz * vy;
        auto ny = uz * vx - ux * vz;
        auto nz = ux * vy - uy * vx;
        auto twice = Sqrt(nx * nx + ny * ny + nz * nz);
        if (twice < 1e-20) return false;
        nx /= twice;
        ny /= twice;
        nz /= twice;
        double px = x - ax, py = y - ay, pz = z - az;
        off = px * nx + py * ny + pz * nz;
        double qx = px - off * nx, qy = py - off * ny, qz = pz - off * nz;
        auto uu = ux * ux + uy * uy + uz * uz;
        auto uv = ux * vx + uy * vy + uz * vz;
        auto vv = vx * vx + vy * vy + vz * vz;
        auto qu = qx * ux + qy * uy + qz * uz;
        auto qv = qx * vx + qy * vy + qz * vz;
        auto det = uu * vv - uv * uv;
        if (Abs(det) < 1e-30) return false;
        u = (vv * qu - uv * qv) / det;
        v = (uu * qv - uv * qu) / det;
        auto w = 1 - u - v;
        outside = Max(Max(0, -u), Max(-v, -w)) * Sqrt(twice);
        return true;
    }
};
}
