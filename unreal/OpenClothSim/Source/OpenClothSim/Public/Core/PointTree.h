#pragma once

#include "Common.h"

namespace OpenCloth
{
// A k-d tree over points (three numbers each), for the few nearest to a place.
class PointTree
{
    static constexpr int Leaf = 8;
    const std::vector<float>& _points;
    std::vector<int> _order;
    std::vector<int> _from, _to, _left, _right;
    std::vector<double> _box;
    std::vector<int> _stack;

public:
    // `use`: the points that may be found.
    PointTree(const std::vector<float>& points, const std::vector<int>& use) : _points(points), _order(use)
    {
        if (!_order.empty()) Make(0, Size(_order));
    }

private:
    int Make(int from, int to)
    {
        auto node = Size(_from);
        double box[] = { Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity };
        for (auto at = from; at < to; at++)
        for (auto axis = 0; axis < 3; axis++)
        {
            double v = _points[_order[at] * 3 + axis];
            if (v < box[axis]) box[axis] = v;
            if (v > box[axis + 3]) box[axis + 3] = v;
        }
        _from.push_back(from);
        _to.push_back(to);
        _left.push_back(-1);
        _right.push_back(-1);
        _box.insert(_box.end(), box, box + 6);
        if (to - from > Leaf)
        {
            double ex = box[3] - box[0], ey = box[4] - box[1], ez = box[5] - box[2];
            auto axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
            auto mid = (from + to) >> 1;
            Split(axis, from, to - 1, mid);
            auto left = Make(from, mid);
            auto right = Make(mid, to);
            _left[node] = left;
            _right[node] = right;
        }
        return node;
    }

    // Reorders `order[l..r]` so that `order[nth]` holds the point that sorts there along `axis`.
    void Split(int axis, int l, int r, int nth)
    {
        while (r > l)
        {
            auto pivot = _points[_order[(l + r) >> 1] * 3 + axis];
            int i = l, j = r;
            while (i <= j)
            {
                while (_points[_order[i] * 3 + axis] < pivot) i++;
                while (_points[_order[j] * 3 + axis] > pivot) j--;
                if (i > j) continue;
                auto t = _order[i];
                _order[i] = _order[j];
                _order[j] = t;
                i++;
                j--;
            }
            if (nth <= j) r = j;
            else if (nth >= i) l = i;
            else return;
        }
    }

    double Away(int node, double x, double y, double z)
    {
        auto b = node * 6;
        auto dx = Max(Max(_box[b] - x, 0), x - _box[b + 3]);
        auto dy = Max(Max(_box[b + 1] - y, 0), y - _box[b + 4]);
        auto dz = Max(Max(_box[b + 2] - z, 0), z - _box[b + 5]);
        return dx * dx + dy * dy + dz * dz;
    }

public:
    // The `k` points nearest (x, y, z), nearest first, with their squared distances. Returns how many.
    int Nearest(double x, double y, double z, int k, std::vector<int>& to, std::vector<double>& toSq)
    {
        if (Size(_from) == 0) return 0;
        auto found = 0;
        _stack.clear();
        _stack.push_back(0);
        while (Size(_stack) > 0)
        {
            const auto node = _stack.back();
            _stack.pop_back();
            if (found == k && Away(node, x, y, z) > toSq[k - 1]) continue;
            auto a = _left[node];
            if (a >= 0)
            {
                auto b = _right[node];
                // The nearer child last, so it is searched first.
                auto aFirst = Away(a, x, y, z) <= Away(b, x, y, z);
                _stack.push_back(aFirst ? b : a);
                _stack.push_back(aFirst ? a : b);
                continue;
            }
            for (auto at = _from[node]; at < _to[node]; at++)
            {
                auto i = _order[at];
                double dx = _points[i * 3] - x, dy = _points[i * 3 + 1] - y, dz = _points[i * 3 + 2] - z;
                auto d = dx * dx + dy * dy + dz * dz;
                if (found == k && d >= toSq[k - 1]) continue;
                auto slot = found < k ? found++ : k - 1;
                while (slot > 0 && toSq[slot - 1] > d)
                {
                    to[slot] = to[slot - 1];
                    toSq[slot] = toSq[slot - 1];
                    slot--;
                }
                to[slot] = i;
                toSq[slot] = d;
            }
        }
        return found;
    }
};
}
