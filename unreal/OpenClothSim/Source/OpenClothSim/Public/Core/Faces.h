#pragma once

#include "CellTable.h"

namespace OpenCloth
{
// THE TWO FACES OF THICK CLOTH. The same code as `threejs/src/core/faces.ts`; keep the two the same.
// A garment made as a shell has a lining some millimetres inside it, with points of its own. Moved each by itself, the
// lining would come out through the cloth, so the last pass moves the two together (`Cover`), and here is which goes with
// which: for each point, the triangle of the other face straight behind it. Cloth that is one sheet has none.
class Faces
{
    // Two faces no further apart than this (metres) are the two sides of one cloth, and how nearly they must face away from each other.
    static constexpr double Thick = 0.025;
    static constexpr double Facing = 0.3;
    // So much past a triangle's side is still in it (shares): a lining is often made point behind point, and no line may pass between two.
    static constexpr double Loose = 1e-4;

    const std::vector<float>& _points;
    double _thick, _cell;
    // Each triangle's corners and which way it faces, and which way each point does.
    std::vector<int> _tri;
    std::vector<double> _facing, _normal;
    // The triangles by the cells they reach into.
    std::vector<int> _head, _next, _held;
    // What `Look` found: the shares of the triangle's second and third corner.
    double _second = 0, _third = 0;

public:
    // The points with the cloth's other face behind them, the three corners of the triangle there, and how much of each.
    std::vector<int> Backed, Behind;
    std::vector<float> Share;

    // `points`: one for each place; it must last as long as this does. `ids`: which of them each corner of the mesh is. `metre`: their units in a metre.
    Faces(const std::vector<float>& points, const std::vector<int>& ids, const std::vector<int>& index, double metre) : _points(points)
    {
        _thick = Thick * metre;
        auto total = Size(points) / 3;
        auto count = (!index.empty() ? Size(index) : Size(ids)) / 3;
        _tri.assign(count * 3, 0);
        _facing.assign(count * 3, 0);
        _normal.assign(total * 3, 0);
        for (auto f = 0; f < count; f++)
        {
            for (auto k = 0; k < 3; k++) _tri[f * 3 + k] = ids[!index.empty() ? index[f * 3 + k] : f * 3 + k];
            auto a = _tri[f * 3] * 3;
            auto b = _tri[f * 3 + 1] * 3;
            auto c = _tri[f * 3 + 2] * 3;
            auto ux = (double)points[b] - points[a];
            auto uy = (double)points[b + 1] - points[a + 1];
            auto uz = (double)points[b + 2] - points[a + 2];
            auto vx = (double)points[c] - points[a];
            auto vy = (double)points[c + 1] - points[a + 1];
            auto vz = (double)points[c + 2] - points[a + 2];
            auto nx = uy * vz - uz * vy;
            auto ny = uz * vx - ux * vz;
            auto nz = ux * vy - uy * vx;
            _facing[f * 3] = nx;
            _facing[f * 3 + 1] = ny;
            _facing[f * 3 + 2] = nz;
            for (auto k = 0; k < 3; k++)
            {
                auto w = _tri[f * 3 + k] * 3;
                _normal[w] += nx;
                _normal[w + 1] += ny;
                _normal[w + 2] += nz;
            }
        }

        /* THE TRIANGLES BY THE CELLS THEY REACH INTO, a cell as wide as most of them. */
        auto widths = 0.0;
        for (auto f = 0; f < count; f++) widths += Max(High(f, 0) - Low(f, 0), Max(High(f, 1) - Low(f, 1), High(f, 2) - Low(f, 2)));
        _cell = Max(_thick, widths / Max(1, count));
        auto size = 64;
        while (size < count * 2) size *= 2;
        _head.assign(size, -1);
        for (auto f = 0; f < count; f++)
        {
            int x1 = CellOf(High(f, 0)), y1 = CellOf(High(f, 1)), z1 = CellOf(High(f, 2));
            for (auto x = CellOf(Low(f, 0)); x <= x1; x++)
            for (auto y = CellOf(Low(f, 1)); y <= y1; y++)
            for (auto z = CellOf(Low(f, 2)); z <= z1; z++)
            {
                auto slot = CellTable::Hash(x, y, z) & (size - 1);
                _next.push_back(_head[slot]);
                _head[slot] = Size(_held);
                _held.push_back(f);
            }
        }

        // Which way in is, by where a few hundred of the points find one: a mesh may be wound either way.
        auto each = Max(1, total / 500);
        auto against = 0;
        for (auto i = 0; i < total; i += each) against += (Look(i, -1) >= 0 ? 1 : 0) - (Look(i, 1) >= 0 ? 1 : 0);
        auto way = against >= 0 ? -1 : 1;

        for (auto i = 0; i < total; i++)
        {
            auto f = Look(i, way);
            if (f < 0) continue;
            Backed.push_back(i);
            for (auto k = 0; k < 3; k++) Behind.push_back(_tri[f * 3 + k]);
            Share.push_back((float)(1 - _second - _third));
            Share.push_back((float)_second);
            Share.push_back((float)_third);
        }
    }

private:
    int CellOf(double v) const { return (int)Floor(v / _cell); }
    double Low(int f, int k) const { return Min(_points[_tri[f * 3] * 3 + k], Min(_points[_tri[f * 3 + 1] * 3 + k], _points[_tri[f * 3 + 2] * 3 + k])); }
    double High(int f, int k) const { return Max(_points[_tri[f * 3] * 3 + k], Max(_points[_tri[f * 3 + 1] * 3 + k], _points[_tri[f * 3 + 2] * 3 + k])); }

    // The nearest face behind point i, `way` along its normal: the triangle, or -1.
    int Look(int i, int way)
    {
        auto& points = _points;
        auto length = Sqrt(_normal[i * 3] * _normal[i * 3] + _normal[i * 3 + 1] * _normal[i * 3 + 1] + _normal[i * 3 + 2] * _normal[i * 3 + 2]);
        if (length == 0) return -1;
        auto dx = _normal[i * 3] / length * way;
        auto dy = _normal[i * 3 + 1] / length * way;
        auto dz = _normal[i * 3 + 2] / length * way;
        double x = points[i * 3], y = points[i * 3 + 1], z = points[i * 3 + 2];
        auto nearest = _thick;
        auto found = -1;
        auto x1 = CellOf(Max(x, x + dx * _thick));
        auto y1 = CellOf(Max(y, y + dy * _thick));
        auto z1 = CellOf(Max(z, z + dz * _thick));
        for (auto cx = CellOf(Min(x, x + dx * _thick)); cx <= x1; cx++)
        for (auto cy = CellOf(Min(y, y + dy * _thick)); cy <= y1; cy++)
        for (auto cz = CellOf(Min(z, z + dz * _thick)); cz <= z1; cz++)
        for (auto e = _head[CellTable::Hash(cx, cy, cz) & (Size(_head) - 1)]; e >= 0; e = _next[e])
        {
            auto f = _held[e];
            if (_tri[f * 3] == i || _tri[f * 3 + 1] == i || _tri[f * 3 + 2] == i) continue;
            auto nx = _facing[f * 3];
            auto ny = _facing[f * 3 + 1];
            auto nz = _facing[f * 3 + 2];
            auto whole = nx * nx + ny * ny + nz * nz;
            auto all = nx * dx + ny * dy + nz * dz;
            // Come out of, not into: it is the far side of the same cloth.
            if (all * -way <= Facing * Sqrt(whole)) continue;
            auto a = _tri[f * 3] * 3;
            auto b = _tri[f * 3 + 1] * 3;
            auto c = _tri[f * 3 + 2] * 3;
            auto ax = points[a] - x;
            auto ay = points[a + 1] - y;
            auto az = points[a + 2] - z;
            auto far = (ax * nx + ay * ny + az * nz) / all;
            if (far <= 0 || far > nearest || (far == nearest && f > found)) continue;
            // Where it goes through.
            auto px = dx * far - ax;
            auto py = dy * far - ay;
            auto pz = dz * far - az;
            auto ex = (double)points[b] - points[a];
            auto ey = (double)points[b + 1] - points[a + 1];
            auto ez = (double)points[b + 2] - points[a + 2];
            auto gx = (double)points[c] - points[a];
            auto gy = (double)points[c + 1] - points[a + 1];
            auto gz = (double)points[c + 2] - points[a + 2];
            auto second = ((py * gz - pz * gy) * nx + (pz * gx - px * gz) * ny + (px * gy - py * gx) * nz) / whole;
            auto third = ((ey * pz - ez * py) * nx + (ez * px - ex * pz) * ny + (ex * py - ey * px) * nz) / whole;
            if (second < -Loose || third < -Loose || second + third > 1 + Loose) continue;
            nearest = far;
            found = f;
            _second = second;
            _third = third;
        }
        return found;
    }
};
}
