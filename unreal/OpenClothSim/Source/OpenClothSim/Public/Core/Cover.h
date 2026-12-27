#pragma once

#include "ClothRig.h"
#include "Faces.h"
#include "Surface.h"

namespace OpenCloth
{
// How much a `Cover` looks at: patches and edges at most, worked out in one frame of so many.
struct CoverLimits
{
    int Patches, Edges, Every;

    static CoverLimits Full() { return { 5000, 6000, 1 }; }
    // On a phone: every second frame, and what was lifted stays lifted in between.
    static CoverLimits Light() { return { 1800, 1500, 2 }; }
};

// THE LAST PASS, OVER WHAT IS DRAWN. The same code as `threejs/src/core/cover.ts`; keep the two the same.
// The solver keeps a garment's HANDLES out of the skin, and they are centimetres apart: between them a knee would still
// come through. So each point about to be drawn is looked at against the real skin (`Surface`), and one that is
// under it is lifted to just above it. One that has come through a belt or a cape is put back under that. Between the
// points too: the long edges are looked at along their length. How near the skin a point may come grows with how far from
// it it was made, and the two faces of thick cloth (`Faces`) are lifted by the same, whichever of them had to be, so a lining
// stays inside its cloth; points at one place are one point here, so a seam stays shut; a lift comes at once and goes gently.
class Cover
{
    // A patch is this wide (metres) or wider, for no more than so many of them; an edge is looked at once for each such length.
    static constexpr double PatchWide = 0.01;
    static constexpr double EdgeLong = 0.025;
    // How far off the skin a drawn point is kept (metres): made right on it, and made well off it.
    static constexpr double OnSkin = 0.0018;
    static constexpr double OffSkin = 0.007;
    // A point this deep (metres) is lifted whole; twice as deep, not at all. What the solver leaves is about a centimetre: a
    // point deeper than that is asked about the wrong fold, and lifting it would crumple cloth that lies well.
    static constexpr double Deepest = 0.012;
    // Past the skin's edge is not over it: this many spacings aside still is, and from there to the second less and less.
    static constexpr double Aside = 1.3;
    static constexpr double Beside = 3;
    // The same for what lies over the garment: cloth beside a belt stands out past it, as it should.
    static constexpr double AsideOver = 0.6;
    static constexpr double BesideOver = 1.4;
    // Spacings off the skin past which a patch is not under it anywhere.
    static constexpr double ClearOf = 2.5;
    // Passes in which a point's neighbours come up with it, so what is lifted is a swell and not a spike.
    static constexpr int Swell = 2;
    // Seconds a lift takes to come, and to go again.
    static constexpr double Comes = 0.012;
    static constexpr double Goes = 0.08;

    static constexpr int Each = SurfaceTies::Each;
    static constexpr int Plane = Surface::Plane;

    // The garment over one surface: `Each` numbers for each patch, point or place along an edge, one for each limb.
    struct Layer
    {
        std::shared_ptr<SurfaceTies> Ties;
        // The patches, and the places along edges, with some of this surface under them.
        std::vector<int> PatchesOver[Each], EdgesOver[Each];
        // How near the surface each point may come, and each place along an edge.
        std::vector<float> Least, LeastBetween;
        // The surface under each patch, how much the patch is over it (0 to 1), and how high (scene units).
        std::vector<float> Planes, Now, High;
        // The surface point each patch was last over.
        std::vector<int> Last;
        // 1 where it was looked for in the frame before: it is only carried along in this one. And where it was then.
        std::vector<uint8_t> Known;
        std::vector<float> Stood;
        // The same for each place along an edge: which way it was lifted, and how far.
        std::vector<uint8_t> Felt;
        std::vector<float> Found;
    };

    int _drawn, _total;
    // Which place each drawn point is at, the first point at each place, and the handle each place is drawn by.
    std::vector<int> _ids, _first, _own;
    // The patches: the point each is asked by, and all of its points.
    std::vector<int> _leaders, _patch, _patchStart, _patchPoint;
    // The places looked at along the long edges: the edge's two ends, and how far along.
    std::vector<int> _ends;
    std::vector<float> _along;
    std::vector<Layer> _layers;
    // What each point is joined to.
    std::vector<int> _joinStart, _joinedTo;
    // The two faces of thick cloth (`Faces`): the points with the other face behind them, the three corners there, and how much of each.
    std::vector<int> _backed, _behind;
    std::vector<float> _share;
    const std::vector<uint8_t>& _pressed;
    double _metre;
    int _every;

    std::vector<float> _at, _before, _wanted, _swell;
    std::vector<uint8_t> _met;
    std::vector<int> _meets;
    std::vector<float> _plane = std::vector<float>(Plane);
    // What each point was lifted by the last time, in the scene; and whether that still holds.
    std::vector<float> _lift;
    bool _settled = false;
    // Seconds, and frames, since it was last worked out.
    double _waited = 0;
    int _since = 0;
    // Which half of the patches and edges goes by what was found in the last frame.
    int _turn = 0;

    struct LongEdge
    {
        int A, B;
        double Size;
    };

public:

    // `made`: the garment's points as bound, and its triangles (`index`).
    // `surfaces`: what its handles are tied to, the one with the last word last. `metre`:
    // bind space units in a metre. `pressed`: 1 for each handle a hand presses now: what is under a hand is
    // not lifted through it.
    Cover(const ClothRig& rig, const std::vector<float>& made, const std::vector<int>& index, const std::vector<std::shared_ptr<SurfaceTies>>& surfaces, double metre, const std::vector<uint8_t>& pressed, CoverLimits limits)
        : _pressed(pressed)
    {
        _drawn = Size(made) / 3;
        _metre = metre;
        _every = limits.Every;

        /* ONE POINT FOR EACH PLACE. */
        _ids = CellTable::Weld(made, 1e-5 * metre, _total);
        auto total = _total;
        _own.assign(total, 0);
        _first.assign(total, 0);
        for (auto w = 0; w < total; w++) _first[w] = -1;
        std::vector<float> points(total * 3);
        for (auto i = 0; i < _drawn; i++)
        {
            auto w = _ids[i];
            if (_first[w] >= 0) continue;
            _first[w] = i;
            _own[w] = rig.Own[i];
            for (auto k = 0; k < 3; k++) points[w * 3 + k] = made[i * 3 + k];
        }

        /* THE PATCHES: points close together that are drawn by the same handle. */
        auto low = Surface::Lowest(points);
        std::vector<int> leaders;
        _patch.assign(total, 0);
        for (auto size = PatchWide * metre;; size *= 1.35)
        {
            std::unordered_map<int64_t, int> cells;
            leaders.clear();
            for (auto i = 0; i < total; i++)
            {
                auto cx = (int64_t)Floor((points[i * 3] - low[0]) / size);
                auto cy = (int64_t)Floor((points[i * 3 + 1] - low[1]) / size);
                auto cz = (int64_t)Floor((points[i * 3 + 2] - low[2]) / size);
                auto key = ((cx * 8192 + cy) * 8192 + cz) * rig.Count + _own[i];
                const auto known = cells.find(key);
                auto cell = known != cells.end() ? known->second : Size(leaders);
                if (known == cells.end())
                {
                    cells.emplace(key, cell);
                    leaders.push_back(i);
                }
                _patch[i] = cell;
            }
            if (Size(leaders) <= Max(limits.Patches, rig.Count)) break;
        }
        auto count = Size(leaders);
        _leaders = leaders;
        _patchStart.assign(count + 1, 0);
        for (auto i = 0; i < total; i++) _patchStart[_patch[i] + 1]++;
        for (auto l = 0; l < count; l++) _patchStart[l + 1] += _patchStart[l];
        _patchPoint.assign(total, 0);
        auto filled = _patchStart;
        for (auto i = 0; i < total; i++) _patchPoint[filled[_patch[i]]++] = i;

        /* THE EDGES, each once. */
        std::vector<int> edges;
        std::unordered_set<int64_t> seen;
        auto corners = !index.empty() ? Size(index) : _drawn;
        for (auto f = 0; f + 2 < corners; f += 3)
        for (auto k = 0; k < 3; k++)
        {
            auto p = _ids[!index.empty() ? index[f + k] : f + k];
            auto q = _ids[!index.empty() ? index[f + (k + 1) % 3] : f + (k + 1) % 3];
            if (p == q) continue;
            auto a = Min(p, q);
            auto b = Max(p, q);
            if (!seen.insert((int64_t)a * total + b).second) continue;
            edges.push_back(a);
            edges.push_back(b);
        }
        _joinStart.assign(total + 1, 0);
        for (auto e = 0; e < Size(edges); e++) _joinStart[edges[e] + 1]++;
        for (auto i = 0; i < total; i++) _joinStart[i + 1] += _joinStart[i];
        _joinedTo.assign(Size(edges), 0);
        auto joined = _joinStart;
        for (auto e = 0; e < Size(edges); e += 2)
        {
            _joinedTo[joined[edges[e]]++] = edges[e + 1];
            _joinedTo[joined[edges[e + 1]]++] = edges[e];
        }

        Faces faces(points, _ids, index, metre);
        _backed = faces.Backed;
        _behind = faces.Behind;
        _share = faces.Share;

        /* THE PLACES ALONG THE LONG ONES, the longest first. */
        std::vector<LongEdge> longest;
        for (auto e = 0; e < Size(edges); e += 2)
        {
            auto size = Surface::SideOf(points, edges[e], edges[e + 1]);
            if (size >= EdgeLong * metre) longest.push_back({ edges[e], edges[e + 1], size });
        }
        std::sort(longest.begin(), longest.end(), [](const LongEdge& p, const LongEdge& q) { return p.Size != q.Size ? p.Size > q.Size : p.A != q.A ? p.A < q.A : p.B < q.B; });
        std::vector<int> ends;
        std::vector<float> along;
        for (const auto& edge : longest)
        {
            auto times = Min(3, Max(1, (int)Floor(edge.Size / (EdgeLong * metre) + 0.5) - 1));
            if (Size(along) + times > limits.Edges) break;
            for (auto k = 1; k <= times; k++)
            {
                ends.push_back(edge.A);
                ends.push_back(edge.B);
                along.push_back((float)((double)k / (times + 1)));
            }
        }
        _ends = ends;
        _along = along;

        for (const auto& ties : surfaces) _layers.push_back(LayerOf(rig, points, ties));
        _at.assign(total * 3, 0);
        _before.assign(total * 3, 0);
        _wanted.assign(total * 3, 0);
        _swell.assign(total * 3, 0);
        _met.assign(total, 0);
        _meets.assign(total, 0);
        _lift.assign(total * 3, 0);
    }

private:
    // How far from a surface each point was made, as the handle it is drawn by knows it.
    Layer LayerOf(const ClothRig& rig, const std::vector<float>& points, const std::shared_ptr<SurfaceTies>& over)
    {
        const auto& ties = *over;
        auto& surface = *ties.Surface;
        auto& rest = surface.Rest;
        auto& restNormal = surface.RestNormal;
        auto count = Size(_leaders);
        auto edges = Size(_along);
        std::vector<uint8_t> isOver(count * Each);
        Layer layer;
        layer.Ties = over;
        layer.Least.assign(_total * Each, 0);
        layer.LeastBetween.assign(edges * Each, 0);
        layer.Planes.assign(count * Each * Plane, 0);
        layer.Now.assign(count * Each, 0);
        layer.High.assign(count * Each, 0);
        layer.Last.assign(count * Each, 0);
        layer.Known.assign(count * Each, 0);
        layer.Stood.assign(count * Each * 6, 0);
        layer.Felt.assign(edges * Each, 0);
        layer.Found.assign(edges * Each * 4, 0);
        for (auto k = 0; k < count * Each; k++)
        {
            layer.High[k] = (float)Infinity;
            layer.Last[k] = -1;
        }
        for (auto slot = 0; slot < Each; slot++)
        {
            std::vector<int> mine;
            for (auto l = 0; l < count; l++)
            {
                auto i = _leaders[l];
                auto o = _own[i] * Each + slot;
                // What the bones hold moves with the skin nearest it, and is asked about that alone.
                if (ties.Made[o] < 0 || (slot > 0 && rig.Held[_own[i]] != 0)) continue;
                auto k = l * Each + slot;
                layer.Last[k] = surface.UnderNow(rest, restNormal, ties.Made[o], ties.Limb[o], 0, 1, points[i * 3], points[i * 3 + 1], points[i * 3 + 2], 12, layer.Planes, k * Plane);
                isOver[k] = 1;
                mine.push_back(l);
            }
            layer.PatchesOver[slot] = mine;
            for (auto i = 0; i < _total; i++)
            {
                auto k = _patch[i] * Each + slot;
                if (isOver[k] == 0) continue;
                auto p = k * Plane;
                layer.Least[i * Each + slot] = (float)Nearest(Surface::HeightOver(layer.Planes, p, points[i * 3], points[i * 3 + 1], points[i * 3 + 2]), layer.Planes[p + 12], _metre);
            }
            std::vector<int> places;
            for (auto e = 0; e < edges; e++)
            {
                auto a = _ends[e * 2];
                auto b = _ends[e * 2 + 1];
                auto k = _patch[a] * Each + slot;
                if (isOver[k] != 0 || isOver[_patch[b] * Each + slot] != 0) places.push_back(e);
                if (isOver[k] == 0) continue;
                double t = _along[e];
                auto x = points[a * 3] + ((double)points[b * 3] - points[a * 3]) * t;
                auto y = points[a * 3 + 1] + ((double)points[b * 3 + 1] - points[a * 3 + 1]) * t;
                auto z = points[a * 3 + 2] + ((double)points[b * 3 + 2] - points[a * 3 + 2]) * t;
                surface.UnderNow(rest, restNormal, layer.Last[k], ties.Limb[_own[a] * Each + slot], 0, 1, x, y, z, 8, _plane, 0);
                layer.LeastBetween[e * Each + slot] = (float)Nearest(Surface::HeightOver(_plane, 0, x, y, z), _plane[12], _metre);
            }
            layer.EdgesOver[slot] = places;
        }
        return layer;
    }

public:
    // The cloth starts again: what each patch was over no longer holds.
    void Forget()
    {
        _settled = false;
        for (auto& layer : _layers)
        {
            for (auto k = 0; k < Size(layer.Last); k++) layer.Last[k] = -1;
            std::fill(layer.Known.begin(), layer.Known.end(), 0);
            std::fill(layer.Felt.begin(), layer.Felt.end(), 0);
        }
    }

    // Moves the points of `scene` (every drawn point there) that are under the skin or through what lies over
    // them. `scale`: scene units in one of bind space. `dt`: seconds since the last time.
    void Settle(std::vector<float>& scene, double scale, double dt)
    {
        _waited += dt;
        _since++;
        if (_settled && _since < _every)
        {
            Raise(scene);
            return;
        }
        auto& at = _at;
        for (auto w = 0; w < _total; w++)
        {
            auto i = _first[w] * 3;
            at[w * 3] = scene[i];
            at[w * 3 + 1] = scene[i + 1];
            at[w * 3 + 2] = scene[i + 2];
        }
        _before = at;
        _turn = 1 - _turn;
        for (auto c = 0; c < Size(_layers); c++)
        for (auto slot = 0; slot < Each; slot++)
        {
            LookUnder(_layers[c], slot, c == Size(_layers) - 1, scale);
            LookBetween(_layers[c], slot, c == Size(_layers) - 1, scale);
        }
        Ease(_waited);
        _waited = 0;
        _since = 0;
        Raise(scene);
    }

private:
    void Raise(std::vector<float>& scene)
    {
        for (auto i = 0; i < _drawn; i++)
        {
            auto w = _ids[i] * 3;
            scene[i * 3] += _lift[w];
            scene[i * 3 + 1] += _lift[w + 1];
            scene[i * 3 + 2] += _lift[w + 2];
        }
    }

    // Each patch: the skin under the point it is asked by, and each of its points off that.
    void LookUnder(Layer& layer, int slot, bool body, double scale)
    {
        auto& at = _at;
        const auto& ties = *layer.Ties;
        auto& planes = layer.Planes;
        auto& now = layer.Now;
        auto& high = layer.High;
        auto& known = layer.Known;
        auto& stood = layer.Stood;
        auto& least = layer.Least;
        auto& last = layer.Last;
        auto& surface = *ties.Surface;
        auto& skinAt = surface.At;
        auto& skinNormal = surface.Normal;
        auto deepest = Deepest * _metre * scale;
        auto wide = surface.Spacing * scale;
        auto& over = layer.PatchesOver[slot];
        for (auto n = 0; n < Size(over); n++)
        {
            auto l = over[n];
            auto k = l * Each + slot;
            now[k] = 0;
            high[k] = (float)Infinity;
            auto i = _leaders[l];
            if (_pressed[_own[i]] != 0) continue;
            auto o = _own[i] * Each + slot;
            double x = at[i * 3], y = at[i * 3 + 1], z = at[i * 3 + 2];
            // From where its handle is, or from where it was itself: whichever is nearer.
            auto from = ties.Now[o];
            if (last[k] >= 0 && last[k] != from && FarFrom(skinAt, last[k], x, y, z) < FarFrom(skinAt, from, x, y, z)) from = last[k];
            auto h = from * 3;
            auto off = (x - skinAt[h]) * skinNormal[h] + (y - skinAt[h + 1]) * skinNormal[h + 1] + (z - skinAt[h + 2]) * skinNormal[h + 2];
            if (off > ClearOf * wide)
            {
                last[k] = from;
                known[k] = 0;
                continue;
            }
            auto p = k * Plane;
            if (known[k] != 0 && (l & 1) == _turn && last[k] == from)
            {
                // Looked for in the last frame: what was found then has moved with the skin.
                for (auto c = 0; c < 3; c++)
                {
                    planes[p + c] = (float)(planes[p + c] + ((double)skinAt[h + c] - stood[k * 6 + c]));
                    planes[p + 3 + c] = (float)(planes[p + 3 + c] + ((double)skinNormal[h + c] - stood[k * 6 + 3 + c]));
                }
                known[k] = 0;
            }
            else
            {
                last[k] = surface.UnderNow(skinAt, skinNormal, from, ties.Limb[o], least[i * Each + slot] * scale, scale, x, y, z, 8, planes, p);
                known[k] = 1;
                auto to = last[k] * 3;
                for (auto c = 0; c < 3; c++)
                {
                    stood[k * 6 + c] = skinAt[to + c];
                    stood[k * 6 + 3 + c] = skinNormal[to + c];
                }
            }
            auto dx = x - planes[p];
            auto dy = y - planes[p + 1];
            auto dz = z - planes[p + 2];
            auto outward = dx * planes[p + 3] + dy * planes[p + 4] + dz * planes[p + 5];
            auto whole = dx * dx + dy * dy + dz * dz;
            high[k] = (float)Max(outward - planes[p + 12], 0);
            now[k] = outward - planes[p + 12] < 2 * wide ? (float)OverOf(whole - outward * outward, wide, body) : 0;
            if (now[k] == 0)
            {
                high[k] = (float)Sqrt(whole);
                continue;
            }
            for (auto q = _patchStart[l]; q < _patchStart[l + 1]; q++)
            {
                auto w = _patchPoint[q];
                auto v = w * 3;
                auto need = least[w * Each + slot] * scale - Surface::HeightOver(planes, p, at[v], at[v + 1], at[v + 2]);
                if (need <= 0) continue;
                auto up = now[k] * LiftFor(need, deepest);
                at[v] = (float)(at[v] + planes[p + 3] * up);
                at[v + 1] = (float)(at[v + 1] + planes[p + 4] * up);
                at[v + 2] = (float)(at[v + 2] + planes[p + 5] * up);
            }
        }
    }

    // Between the points: each place along a int64_t edge, both ends lifted by what is missing there.
    void LookBetween(Layer& layer, int slot, bool body, double scale)
    {
        auto& at = _at;
        auto& plane = _plane;
        const auto& ties = *layer.Ties;
        auto& planes = layer.Planes;
        auto& high = layer.High;
        auto& felt = layer.Felt;
        auto& found = layer.Found;
        auto& surface = *ties.Surface;
        auto deepest = Deepest * _metre * scale;
        auto wide = surface.Spacing * scale;
        auto& over = layer.EdgesOver[slot];
        for (auto n = 0; n < Size(over); n++)
        {
            auto e = over[n];
            auto a = _ends[e * 2];
            auto b = _ends[e * 2 + 1];
            auto m = e * Each + slot;
            double t = _along[e];
            if (felt[m] != 0 && (e & 1) == _turn)
            {
                // Looked at in the last frame: the same again, and looked at anew in the next.
                felt[m] = 0;
                double again = found[m * 4 + 3];
                if (again == 0) continue;
                for (auto c = 0; c < 3; c++)
                {
                    at[a * 3 + c] = (float)(at[a * 3 + c] + found[m * 4 + c] * again * (1 - t));
                    at[b * 3 + c] = (float)(at[b * 3 + c] + found[m * 4 + c] * again * t);
                }
                continue;
            }
            felt[m] = 1;
            found[m * 4 + 3] = 0;
            auto ka = _patch[a] * Each + slot;
            auto kb = _patch[b] * Each + slot;
            auto k = high[ka] <= high[kb] ? ka : kb;
            if (std::isinf(high[k])) continue;
            auto va = a * 3;
            auto vb = b * 3;
            auto ex = (double)at[vb] - at[va];
            auto ey = (double)at[vb + 1] - at[va + 1];
            auto ez = (double)at[vb + 2] - at[va + 2];
            // The nearer end is further off than half its length: no skin reaches the middle.
            if ((double)high[k] * high[k] > 0.25 * (ex * ex + ey * ey + ez * ez)) continue;
            auto x = at[va] + ex * t;
            auto y = at[va + 1] + ey * t;
            auto z = at[va + 2] + ez * t;
            auto need = layer.LeastBetween[m] * scale;
            // Well off the plane its nearer end is over, and a limb only falls away from that.
            if (Surface::HeightOver(planes, k * Plane, x, y, z) > need + 0.5 * wide) continue;
            surface.UnderNow(surface.At, surface.Normal, layer.Last[k], ties.Limb[_own[k == ka ? a : b] * Each + slot], need, scale, x, y, z, 4, plane, 0);
            auto outward = Surface::HeightOver(plane, 0, x, y, z);
            if (outward >= need) continue;
            auto dx = x - plane[0];
            auto dy = y - plane[1];
            auto dz = z - plane[2];
            auto up = outward + plane[12];
            auto more = OverOf(dx * dx + dy * dy + dz * dz - up * up, wide, body) * LiftFor(need - outward, deepest) / ((1 - t) * (1 - t) + t * t);
            if (more == 0) continue;
            found[m * 4] = plane[3];
            found[m * 4 + 1] = plane[4];
            found[m * 4 + 2] = plane[5];
            found[m * 4 + 3] = (float)more;
            for (auto c = 0; c < 3; c++)
            {
                at[va + c] = (float)(at[va + c] + plane[3 + c] * more * (1 - t));
                at[vb + c] = (float)(at[vb + c] + plane[3 + c] * more * t);
            }
        }
    }

    // The two faces of thick cloth by the same: each point at least as the face behind it, and the corners there at least as the point.
    void Together()
    {
        auto& wanted = _wanted;
        auto& backed = _backed;
        auto& behind = _behind;
        auto& share = _share;
        auto round = 0;
        for (auto q = 0; q < Size(backed); q++)
        {
            auto i = backed[q];
            double x = wanted[i * 3], y = wanted[i * 3 + 1], z = wanted[i * 3 + 2];
            auto a = behind[q * 3] * 3;
            auto b = behind[q * 3 + 1] * 3;
            auto c = behind[q * 3 + 2] * 3;
            double u = share[q * 3], v = share[q * 3 + 1], w = share[q * 3 + 2];
            auto bx = wanted[a] * u + wanted[b] * v + wanted[c] * w;
            auto by = wanted[a + 1] * u + wanted[b + 1] * v + wanted[c + 1] * w;
            auto bz = wanted[a + 2] * u + wanted[b + 2] * v + wanted[c + 2] * w;
            if (bx != 0 || by != 0 || bz != 0) round = AtLeast(i, bx, by, bz, round);
            if (x == 0 && y == 0 && z == 0) continue;
            for (auto k = 0; k < 3; k++)
            {
                auto of = Min(1, 3.0 * share[q * 3 + k]);
                if (of > 0) round = AtLeast(behind[q * 3 + k], x * of, y * of, z * of, round);
            }
        }
        for (auto k = 0; k < round; k++)
        {
            auto i = _meets[k];
            _met[i] = 0;
            for (auto w = i * 3; w < i * 3 + 3; w++)
            {
                wanted[w] = _swell[w];
                _swell[w] = 0;
            }
        }
    }

    // Point i is to be lifted by so much, if that is more than it was to be. Returns how many points have been asked, `round` before.
    int AtLeast(int i, double x, double y, double z, int round)
    {
        auto w = i * 3;
        if (_met[i] == 0)
        {
            _met[i] = 1;
            _meets[round] = i;
            round++;
            _swell[w] = _wanted[w];
            _swell[w + 1] = _wanted[w + 1];
            _swell[w + 2] = _wanted[w + 2];
        }
        if (x * x + y * y + z * z <= Squared(_swell, w)) return round;
        _swell[w] = (float)x;
        _swell[w + 1] = (float)y;
        _swell[w + 2] = (float)z;
        return round;
    }

    // What was lifted as a swell, and over time.
    void Ease(double dt)
    {
        auto& wanted = _wanted;
        auto& swell = _swell;
        auto& lift = _lift;
        auto comes = _settled ? 1 - Exp(-dt / Comes) : 1;
        auto goes = _settled ? 1 - Exp(-dt / Goes) : 1;
        _settled = true;
        for (auto i = 0; i < _total * 3; i++) wanted[i] = _at[i] - _before[i];
        for (auto pass = 0; pass < Swell; pass++)
        {
            // Only round what is lifted: most of a garment is not.
            auto round = 0;
            for (auto i = 0; i < _total; i++)
            {
                auto x = wanted[i * 3];
                auto y = wanted[i * 3 + 1];
                auto z = wanted[i * 3 + 2];
                if (x == 0 && y == 0 && z == 0) continue;
                for (auto k = _joinStart[i]; k < _joinStart[i + 1]; k++)
                {
                    auto j = _joinedTo[k];
                    if (_met[j] == 0)
                    {
                        _met[j] = 1;
                        _meets[round] = j;
                        round++;
                    }
                    swell[j * 3] += x;
                    swell[j * 3 + 1] += y;
                    swell[j * 3 + 2] += z;
                }
            }
            for (auto k = 0; k < round; k++)
            {
                auto i = _meets[k];
                auto w = i * 3;
                double of = _joinStart[i + 1] - _joinStart[i];
                auto x = swell[w] / of;
                auto y = swell[w + 1] / of;
                auto z = swell[w + 2] / of;
                _met[i] = 0;
                swell[w] = 0;
                swell[w + 1] = 0;
                swell[w + 2] = 0;
                if (x * x + y * y + z * z <= Squared(wanted, w)) continue;
                wanted[w] = (float)x;
                wanted[w + 1] = (float)y;
                wanted[w + 2] = (float)z;
            }
        }
        Together();
        for (auto w = 0; w < _total * 3; w += 3)
        {
            double x = wanted[w], y = wanted[w + 1], z = wanted[w + 2];
            auto share = x * x + y * y + z * z >= Squared(lift, w) ? comes : goes;
            lift[w] = (float)(lift[w] + (x - lift[w]) * share);
            lift[w + 1] = (float)(lift[w + 1] + (y - lift[w + 1]) * share);
            lift[w + 2] = (float)(lift[w + 2] + (z - lift[w + 2]) * share);
        }
    }

    static double Squared(const std::vector<float>& at, int w) { return (double)at[w] * at[w] + (double)at[w + 1] * at[w + 1] + (double)at[w + 2] * at[w + 2]; }

    // How near the skin a point may come, by how far off it was made. `rise`: how much of that is only what stands out round there.
    static double Nearest(double off, double rise, double metre)
    {
        if (off <= 0) return Max(off, -rise) + OnSkin * metre;
        return OnSkin * metre + OffSkin * metre * (1 - Exp(-off / (OffSkin * metre)));
    }

    // How far a surface point is from a place, squared.
    static double FarFrom(const std::vector<float>& at, int j, double x, double y, double z)
    {
        auto dx = x - at[j * 3];
        auto dy = y - at[j * 3 + 1];
        auto dz = z - at[j * 3 + 2];
        return dx * dx + dy * dy + dz * dz;
    }

    // How much of what is missing is made up.
    static double LiftFor(double need, double deepest)
    {
        if (need <= 0 || need >= 2 * deepest) return 0;
        return need <= deepest ? need : need * (2 - need / deepest);
    }

    // How much a place so far aside of the skin's nearest (squared) is over it, 0 to 1.
    static double OverOf(double aside, double wide, bool body)
    {
        auto all = body ? Aside : AsideOver;
        auto none = body ? Beside : BesideOver;
        return Min(1, Max(0, (none - Sqrt(Max(0, aside)) / wide) / (none - all)));
    }
};
}
