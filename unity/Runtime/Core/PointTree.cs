using System;
using System.Collections.Generic;

namespace OpenClothSim.Core
{
    /// <summary>A k-d tree over points (three numbers each), for the few nearest to a place.</summary>
    public sealed class PointTree
    {
        const int Leaf = 8;
        readonly float[] _points;
        readonly int[] _order;
        readonly List<int> _from = new List<int>(), _to = new List<int>(), _left = new List<int>(), _right = new List<int>();
        readonly List<double> _box = new List<double>();
        readonly Stack<int> _stack = new Stack<int>();

        /// <param name="use">The points that may be found.</param>
        public PointTree(float[] points, IReadOnlyCollection<int> use)
        {
            _points = points;
            _order = new int[use.Count];
            var n = 0;
            foreach (var i in use) _order[n++] = i;
            if (_order.Length > 0) Make(0, _order.Length);
        }

        int Make(int from, int to)
        {
            var node = _from.Count;
            double[] box = { double.PositiveInfinity, double.PositiveInfinity, double.PositiveInfinity, double.NegativeInfinity, double.NegativeInfinity, double.NegativeInfinity };
            for (var at = from; at < to; at++)
            for (var axis = 0; axis < 3; axis++)
            {
                double v = _points[_order[at] * 3 + axis];
                if (v < box[axis]) box[axis] = v;
                if (v > box[axis + 3]) box[axis + 3] = v;
            }
            _from.Add(from);
            _to.Add(to);
            _left.Add(-1);
            _right.Add(-1);
            _box.AddRange(box);
            if (to - from > Leaf)
            {
                double ex = box[3] - box[0], ey = box[4] - box[1], ez = box[5] - box[2];
                var axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
                var mid = (from + to) >> 1;
                Split(axis, from, to - 1, mid);
                var left = Make(from, mid);
                var right = Make(mid, to);
                _left[node] = left;
                _right[node] = right;
            }
            return node;
        }

        /// <summary>Reorders <c>order[l..r]</c> so that <c>order[nth]</c> holds the point that sorts there along <paramref name="axis"/>.</summary>
        void Split(int axis, int l, int r, int nth)
        {
            while (r > l)
            {
                var pivot = _points[_order[(l + r) >> 1] * 3 + axis];
                int i = l, j = r;
                while (i <= j)
                {
                    while (_points[_order[i] * 3 + axis] < pivot) i++;
                    while (_points[_order[j] * 3 + axis] > pivot) j--;
                    if (i > j) continue;
                    var t = _order[i];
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
            var b = node * 6;
            var dx = Math.Max(Math.Max(_box[b] - x, 0), x - _box[b + 3]);
            var dy = Math.Max(Math.Max(_box[b + 1] - y, 0), y - _box[b + 4]);
            var dz = Math.Max(Math.Max(_box[b + 2] - z, 0), z - _box[b + 5]);
            return dx * dx + dy * dy + dz * dz;
        }

        /// <summary>The <paramref name="k"/> points nearest (x, y, z), nearest first, with their squared distances. Returns how many.</summary>
        public int Nearest(double x, double y, double z, int k, int[] to, double[] toSq)
        {
            if (_from.Count == 0) return 0;
            var found = 0;
            _stack.Clear();
            _stack.Push(0);
            while (_stack.Count > 0)
            {
                var node = _stack.Pop();
                if (found == k && Away(node, x, y, z) > toSq[k - 1]) continue;
                var a = _left[node];
                if (a >= 0)
                {
                    var b = _right[node];
                    // The nearer child last, so it is searched first.
                    var aFirst = Away(a, x, y, z) <= Away(b, x, y, z);
                    _stack.Push(aFirst ? b : a);
                    _stack.Push(aFirst ? a : b);
                    continue;
                }
                for (var at = _from[node]; at < _to[node]; at++)
                {
                    var i = _order[at];
                    double dx = _points[i * 3] - x, dy = _points[i * 3 + 1] - y, dz = _points[i * 3 + 2] - z;
                    var d = dx * dx + dy * dy + dz * dz;
                    if (found == k && d >= toSq[k - 1]) continue;
                    var slot = found < k ? found++ : k - 1;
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
    }
}
