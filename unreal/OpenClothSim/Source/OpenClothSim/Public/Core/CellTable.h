#pragma once

#include "Common.h"

namespace OpenCloth
{
// Points in a table by the cell they are in, for finding the ones round a place. The same code as `threejs/src/core/cell-table.ts`; keep the two the same.
class CellTable
{
public:
    // What `Round` found: the points, and how far off each is (squared).
    std::vector<int> Found;
    std::vector<double> Apart;

private:
    const std::vector<float>* _points = nullptr;
    int _count = 0;
    double _cell = 1;
    std::vector<int> _head, _next;
    int _mask = 0;
    double _wide = 1;

public:
    CellTable() = default;

    // `points`: three numbers each; kept, not copied. `cell`: how wide a cell is, the furthest `Round` can look.
    CellTable(const std::vector<float>& points, int count, double cell)
    {
        auto size = 64;
        while (size < count * 2) size *= 2;
        _points = &points;
        _count = count;
        _cell = cell;
        _head.assign(size, 0);
        _next.assign(count, 0);
        _mask = size - 1;
        Found.assign(count, 0);
        Apart.assign(count, 0);
        Fill(1);
    }

    // Reads the points again, where they are now. `scale`: how much larger the cells are than they were made.
    void Fill(double scale)
    {
        const auto& p = *_points;
        auto wide = _cell * scale;
        _wide = wide;
        for (auto s = 0; s < Size(_head); s++) _head[s] = -1;
        for (auto i = 0; i < _count; i++)
        {
            auto s = Hash((int)Floor(p[i * 3] / wide), (int)Floor(p[i * 3 + 1] / wide), (int)Floor(p[i * 3 + 2] / wide)) & _mask;
            _next[i] = _head[s];
            _head[s] = i;
        }
    }

    // Finds every point within `within` (a cell at most) of a place. Returns how many.
    int Round(double x, double y, double z, double within)
    {
        const auto& p = *_points;
        auto wide = _wide;
        auto most = within * within;
        auto x1 = (int)Floor((x + within) / wide);
        auto y1 = (int)Floor((y + within) / wide);
        auto z1 = (int)Floor((z + within) / wide);
        auto count = 0;
        for (auto cx = (int)Floor((x - within) / wide); cx <= x1; cx++)
        for (auto cy = (int)Floor((y - within) / wide); cy <= y1; cy++)
        for (auto cz = (int)Floor((z - within) / wide); cz <= z1; cz++)
        for (auto i = _head[Hash(cx, cy, cz) & _mask]; i >= 0; i = _next[i])
        {
            double px = p[i * 3], py = p[i * 3 + 1], pz = p[i * 3 + 2];
            // Two cells may share a slot: a point is answered for its own.
            if ((int)Floor(px / wide) != cx || (int)Floor(py / wide) != cy || (int)Floor(pz / wide) != cz) continue;
            auto dx = px - x;
            auto dy = py - y;
            auto dz = pz - z;
            auto far = dx * dx + dy * dy + dz * dz;
            if (far > most) continue;
            Found[count] = i;
            Apart[count] = far;
            count++;
        }
        return count;
    }

    // A number for a cell, to find it in a table by.
    static int Hash(int x, int y, int z) { return (int)(((uint32_t)x * 73856093u) ^ ((uint32_t)y * 19349663u) ^ ((uint32_t)z * 83492791u)); }

    // Which points of a mesh are one point: a UV seam splits a corner into several. Returns each point's place, numbered in
    // the order they are first met; `count` is how many places. `within`: how near counts as the same.
    static std::vector<int> Weld(const std::vector<float>& points, double within, int& count)
    {
        auto total = Size(points) / 3;
        std::vector<int> ids(total);
        auto size = 16;
        while (size < total * 2) size *= 2;
        std::vector<int> table(size);
        for (auto s = 0; s < size; s++) table[s] = -1;
        count = 0;
        for (auto i = 0; i < total; i++)
        {
            auto x = (int)Floor(points[i * 3] / within + 0.5);
            auto y = (int)Floor(points[i * 3 + 1] / within + 0.5);
            auto z = (int)Floor(points[i * 3 + 2] / within + 0.5);
            auto slot = Hash(x, y, z) & (size - 1);
            while (true)
            {
                auto first = table[slot];
                if (first < 0)
                {
                    table[slot] = i;
                    ids[i] = count;
                    count++;
                    break;
                }
                if ((int)Floor(points[first * 3] / within + 0.5) == x && (int)Floor(points[first * 3 + 1] / within + 0.5) == y && (int)Floor(points[first * 3 + 2] / within + 0.5) == z)
                {
                    ids[i] = ids[first];
                    break;
                }
                slot = (slot + 1) & (size - 1);
            }
        }
        return ids;
    }
};
}
