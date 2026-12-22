using System;

namespace OpenClothSim.Core
{
    /// <summary>4x4 matrices as sixteen numbers, column-major. Every matrix here is affine: its last row is 0 0 0 1.</summary>
    public static class Matrix
    {
        /// <summary>a * b, written into <paramref name="to"/> at <paramref name="o"/>, which must not be a or b.</summary>
        public static void Multiply(float[] a, int ao, double[] b, int bo, float[] to, int o)
        {
            for (var col = 0; col < 4; col++)
            {
                double x = b[bo + col * 4], y = b[bo + col * 4 + 1], z = b[bo + col * 4 + 2], w = col == 3 ? 1 : 0;
                for (var row = 0; row < 3; row++) to[o + col * 4 + row] = (float)(a[ao + row] * x + a[ao + 4 + row] * y + a[ao + 8 + row] * z + a[ao + 12 + row] * w);
                to[o + col * 4 + 3] = (float)w;
            }
        }

        public static void Multiply(double[] a, int ao, double[] b, int bo, double[] to, int o)
        {
            for (var col = 0; col < 4; col++)
            {
                double x = b[bo + col * 4], y = b[bo + col * 4 + 1], z = b[bo + col * 4 + 2], w = col == 3 ? 1 : 0;
                for (var row = 0; row < 3; row++) to[o + col * 4 + row] = a[ao + row] * x + a[ao + 4 + row] * y + a[ao + 8 + row] * z + a[ao + 12 + row] * w;
                to[o + col * 4 + 3] = w;
            }
        }

        public static double[] ToDouble(float[] from)
        {
            var to = new double[from.Length];
            for (var i = 0; i < from.Length; i++) to[i] = from[i];
            return to;
        }

        /// <summary>The inverse of the matrix at <paramref name="m"/>; the identity when it has none.</summary>
        public static double[] Invert(double[] e, int m = 0)
        {
            var o = new double[16];
            o[15] = 1;
            double a = e[m], b = e[m + 1], c = e[m + 2], d = e[m + 4], f = e[m + 5], g = e[m + 6], h = e[m + 8], i = e[m + 9], j = e[m + 10];
            var det = a * (f * j - g * i) - d * (b * j - c * i) + h * (b * g - c * f);
            if (Math.Abs(det) < 1e-300)
            {
                o[0] = o[5] = o[10] = 1;
                return o;
            }
            var k = 1 / det;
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

        /// <summary>The size a matrix scales by: the cube root of its volume.</summary>
        public static double ScaleOf(float[] e, int m) =>
            Math.Cbrt(
                Math.Abs(
                    e[m] * ((double)e[m + 5] * e[m + 10] - (double)e[m + 6] * e[m + 9]) -
                    e[m + 4] * ((double)e[m + 1] * e[m + 10] - (double)e[m + 2] * e[m + 9]) +
                    e[m + 8] * ((double)e[m + 1] * e[m + 6] - (double)e[m + 2] * e[m + 5])));

        /// <summary>The rotation of a matrix that is a rotation and one scale, as a quaternion (x, y, z, w) into <paramref name="to"/> at <paramref name="at"/>. Returns the scale.</summary>
        public static double RotationOf(float[] e, int m, float[] to, int at)
        {
            var scale = ScaleOf(e, m);
            var s = scale > 1e-20 ? 1 / scale : 0;
            double m11 = e[m] * s, m21 = e[m + 1] * s, m31 = e[m + 2] * s;
            double m12 = e[m + 4] * s, m22 = e[m + 5] * s, m32 = e[m + 6] * s;
            double m13 = e[m + 8] * s, m23 = e[m + 9] * s, m33 = e[m + 10] * s;
            var trace = m11 + m22 + m33;
            double x, y, z, w;
            if (trace > 0)
            {
                var k = 0.5 / Math.Sqrt(trace + 1);
                w = 0.25 / k;
                x = (m32 - m23) * k;
                y = (m13 - m31) * k;
                z = (m21 - m12) * k;
            }
            else if (m11 > m22 && m11 > m33)
            {
                var k = 2 * Math.Sqrt(1 + m11 - m22 - m33);
                w = (m32 - m23) / k;
                x = 0.25 * k;
                y = (m12 + m21) / k;
                z = (m13 + m31) / k;
            }
            else if (m22 > m33)
            {
                var k = 2 * Math.Sqrt(1 + m22 - m11 - m33);
                w = (m13 - m31) / k;
                x = (m12 + m21) / k;
                y = 0.25 * k;
                z = (m23 + m32) / k;
            }
            else
            {
                var k = 2 * Math.Sqrt(1 + m33 - m11 - m22);
                w = (m21 - m12) / k;
                x = (m13 + m31) / k;
                y = (m23 + m32) / k;
                z = 0.25 * k;
            }
            var size = Math.Sqrt(x * x + y * y + z * z + w * w);
            if (size == 0) size = 1;
            to[at] = (float)(x / size);
            to[at + 1] = (float)(y / size);
            to[at + 2] = (float)(z / size);
            to[at + 3] = (float)(w / size);
            return scale;
        }
    }
}
