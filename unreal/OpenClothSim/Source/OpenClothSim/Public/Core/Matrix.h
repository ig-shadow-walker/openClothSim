#pragma once

#include "Common.h"

namespace OpenCloth
{
// 4x4 matrices as sixteen numbers, column-major. Every matrix here is affine: its last row is 0 0 0 1.
struct Matrix
{
    // a * b, written into `to` at `o`, which must not be a or b.
    static void Multiply(const std::vector<float>& a, int ao, const std::vector<double>& b, int bo, std::vector<float>& to, int o)
    {
        for (auto col = 0; col < 4; col++)
        {
            double x = b[bo + col * 4], y = b[bo + col * 4 + 1], z = b[bo + col * 4 + 2], w = col == 3 ? 1 : 0;
            for (auto row = 0; row < 3; row++) to[o + col * 4 + row] = (float)(a[ao + row] * x + a[ao + 4 + row] * y + a[ao + 8 + row] * z + a[ao + 12 + row] * w);
            to[o + col * 4 + 3] = (float)w;
        }
    }

    static void Multiply(const std::vector<double>& a, int ao, const std::vector<double>& b, int bo, std::vector<double>& to, int o)
    {
        for (auto col = 0; col < 4; col++)
        {
            double x = b[bo + col * 4], y = b[bo + col * 4 + 1], z = b[bo + col * 4 + 2], w = col == 3 ? 1 : 0;
            for (auto row = 0; row < 3; row++) to[o + col * 4 + row] = a[ao + row] * x + a[ao + 4 + row] * y + a[ao + 8 + row] * z + a[ao + 12 + row] * w;
            to[o + col * 4 + 3] = w;
        }
    }

    // The inverse of the matrix at `m`; the identity when it has none.
    static std::vector<double> Invert(const std::vector<double>& e, int m = 0)
    {
        std::vector<double> o(16);
        o[15] = 1;
        double a = e[m], b = e[m + 1], c = e[m + 2], d = e[m + 4], f = e[m + 5], g = e[m + 6], h = e[m + 8], i = e[m + 9], j = e[m + 10];
        auto det = a * (f * j - g * i) - d * (b * j - c * i) + h * (b * g - c * f);
        if (Abs(det) < 1e-300)
        {
            o[0] = o[5] = o[10] = 1;
            return o;
        }
        auto k = 1 / det;
        o[0] = (f * j - g * i) * k;
        o[1] = (c * i - b * j) * k;
        o[2] = (b * g - c * f) * k;
        o[4] = (g * h - d * j) * k;
        o[5] = (a * j - c * h) * k;
        o[6] = (c * d - a * g) * k;
        o[8] = (d * i - f * h) * k;
        o[9] = (b * h - a * i) * k;
        o[10] = (a * f - b * d) * k;
        double x = e[m + 12], y = e[m + 13], z = e[m + 14];
        o[12] = -(o[0] * x + o[4] * y + o[8] * z);
        o[13] = -(o[1] * x + o[5] * y + o[9] * z);
        o[14] = -(o[2] * x + o[6] * y + o[10] * z);
        return o;
    }

    // The size a matrix scales by: the cube root of its volume.
    static double ScaleOf(const std::vector<float>& e, int m)
    {
        return
        std::cbrt(
            Abs(
                e[m] * ((double)e[m + 5] * e[m + 10] - (double)e[m + 6] * e[m + 9]) -
                e[m + 4] * ((double)e[m + 1] * e[m + 10] - (double)e[m + 2] * e[m + 9]) +
                e[m + 8] * ((double)e[m + 1] * e[m + 6] - (double)e[m + 2] * e[m + 5])));
    }

    // The rotation of a matrix that is a rotation and one scale, as a quaternion (x, y, z, w) into `to` at `at`. Returns the scale.
    static double RotationOf(const std::vector<float>& e, int m, std::vector<float>& to, int at)
    {
        auto scale = ScaleOf(e, m);
        auto s = scale > 1e-20 ? 1 / scale : 0;
        double m11 = e[m] * s, m21 = e[m + 1] * s, m31 = e[m + 2] * s;
        double m12 = e[m + 4] * s, m22 = e[m + 5] * s, m32 = e[m + 6] * s;
        double m13 = e[m + 8] * s, m23 = e[m + 9] * s, m33 = e[m + 10] * s;
        auto trace = m11 + m22 + m33;
        double x, y, z, w;
        if (trace > 0)
        {
            auto k = 0.5 / Sqrt(trace + 1);
            w = 0.25 / k;
            x = (m32 - m23) * k;
            y = (m13 - m31) * k;
            z = (m21 - m12) * k;
        }
        else if (m11 > m22 && m11 > m33)
        {
            auto k = 2 * Sqrt(1 + m11 - m22 - m33);
            w = (m32 - m23) / k;
            x = 0.25 * k;
            y = (m12 + m21) / k;
            z = (m13 + m31) / k;
        }
        else if (m22 > m33)
        {
            auto k = 2 * Sqrt(1 + m22 - m11 - m33);
            w = (m13 - m31) / k;
            x = (m12 + m21) / k;
            y = 0.25 * k;
            z = (m23 + m32) / k;
        }
        else
        {
            auto k = 2 * Sqrt(1 + m33 - m11 - m22);
            w = (m21 - m12) / k;
            x = (m13 + m31) / k;
            y = (m23 + m32) / k;
            z = 0.25 * k;
        }
        auto size = Sqrt(x * x + y * y + z * z + w * w);
        if (size == 0) size = 1;
        to[at] = (float)(x / size);
        to[at + 1] = (float)(y / size);
        to[at + 2] = (float)(z / size);
        to[at + 3] = (float)(w / size);
        return scale;
    }
};
}
